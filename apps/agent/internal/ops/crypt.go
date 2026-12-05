package ops

import (
	"bufio"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
)

// Format de fichier chiffré « RELAISENC1 » : AES-256-GCM par blocs (algorithme standard, aucune cryptographie
// maison).
//
//	"RELAISENC1\n" | taille de bloc u32 | préfixe de nonce (4 octets aléatoires)
//	puis, pour chaque bloc : longueur u32 du chiffré (étiquette GCM de 16 octets comprise) | chiffré
//
// Le nonce d'un bloc est « préfixe | compteur u64 » ; les données authentifiées valent 1 pour le DERNIER bloc et 0
// sinon : une troncature ou un réordonnancement est détecté au déchiffrement.
const (
	encMagic     = "RELAISENC1\n"
	encChunk     = 64 * 1024
	gcmTagSize   = 16
	encHeaderLen = len(encMagic) + 4 + 4
)

// KeySize est la taille de clé attendue (AES-256).
const KeySize = 32

// ErrDecrypt : clé incorrecte, format inconnu ou données altérées (volontairement indistincts).
var ErrDecrypt = errors.New("déchiffrement impossible : clé incorrecte, format inconnu ou données altérées")

func newGCM(key []byte) (cipher.AEAD, error) {
	if len(key) != KeySize {
		return nil, errors.New("la clé doit faire 32 octets")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func nonceOf(prefix []byte, counter uint64) []byte {
	n := make([]byte, 12)
	copy(n, prefix)
	binary.BigEndian.PutUint64(n[4:], counter)
	return n
}

func readChunk(r *bufio.Reader, buf []byte) ([]byte, error) {
	n, err := io.ReadFull(r, buf)
	if err == io.EOF || err == io.ErrUnexpectedEOF {
		return buf[:n], nil
	}
	return buf[:n], err
}

// Encrypt chiffre `r` vers `w`.
func Encrypt(w io.Writer, r io.Reader, key []byte) error {
	gcm, err := newGCM(key)
	if err != nil {
		return err
	}
	prefix := make([]byte, 4)
	if _, err := rand.Read(prefix); err != nil {
		return err
	}
	head := make([]byte, 0, encHeaderLen)
	head = append(head, encMagic...)
	head = binary.BigEndian.AppendUint32(head, encChunk)
	head = append(head, prefix...)
	if _, err := w.Write(head); err != nil {
		return err
	}
	br := bufio.NewReaderSize(r, 2*encChunk)
	cur := make([]byte, encChunk)
	next := make([]byte, encChunk)
	cur, err = readChunk(br, cur)
	if err != nil {
		return err
	}
	for counter := uint64(0); ; counter++ {
		// Lecture en avance : un bloc est « dernier » si rien ne le suit (flux vide = un seul bloc final vide).
		nxt, err := readChunk(br, next)
		if err != nil {
			return err
		}
		final := len(nxt) == 0
		aad := []byte{0}
		if final {
			aad[0] = 1
		}
		ct := gcm.Seal(nil, nonceOf(prefix, counter), cur, aad)
		if _, err := w.Write(binary.BigEndian.AppendUint32(nil, uint32(len(ct)))); err != nil {
			return err
		}
		if _, err := w.Write(ct); err != nil {
			return err
		}
		if final {
			return nil
		}
		cur, next = nxt, cur[:cap(cur)]
	}
}

// Decrypt déchiffre `r` vers `w`.
func Decrypt(w io.Writer, r io.Reader, key []byte) error {
	gcm, err := newGCM(key)
	if err != nil {
		return err
	}
	br := bufio.NewReader(r)
	head := make([]byte, encHeaderLen)
	if _, err := io.ReadFull(br, head); err != nil || string(head[:len(encMagic)]) != encMagic {
		return ErrDecrypt
	}
	if binary.BigEndian.Uint32(head[len(encMagic):]) != encChunk {
		return ErrDecrypt
	}
	prefix := head[len(encMagic)+4:]
	for counter := uint64(0); ; counter++ {
		var lenBuf [4]byte
		if _, err := io.ReadFull(br, lenBuf[:]); err != nil {
			return ErrDecrypt
		}
		n := binary.BigEndian.Uint32(lenBuf[:])
		if n < gcmTagSize || n > encChunk+gcmTagSize {
			return ErrDecrypt
		}
		ct := make([]byte, n)
		if _, err := io.ReadFull(br, ct); err != nil {
			return ErrDecrypt
		}
		_, perr := br.Peek(1)
		final := perr != nil
		aad := []byte{0}
		if final {
			aad[0] = 1
		}
		pt, err := gcm.Open(nil, nonceOf(prefix, counter), ct, aad)
		if err != nil {
			return ErrDecrypt
		}
		if _, err := w.Write(pt); err != nil {
			return err
		}
		if final {
			return nil
		}
	}
}
