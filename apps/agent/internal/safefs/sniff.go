package safefs

import (
	"bytes"
	"unicode/utf8"
)

// Signatures des formats binaires courants ; les types sans signature (audio, vidéo) ne sont pas contrôlés ici.
var knownExt = map[string]func(h []byte) bool{
	"pdf":  func(h []byte) bool { return bytes.HasPrefix(h, []byte("%PDF-")) },
	"png":  func(h []byte) bool { return bytes.HasPrefix(h, []byte{0x89, 0x50, 0x4e, 0x47}) },
	"jpg":  isJPEG,
	"jpeg": isJPEG,
	"gif":  func(h []byte) bool { return bytes.HasPrefix(h, []byte("GIF8")) },
	"webp": func(h []byte) bool {
		return len(h) >= 12 && bytes.HasPrefix(h, []byte("RIFF")) && bytes.Equal(h[8:12], []byte("WEBP"))
	},
	"txt":  isText,
	"md":   isText,
	"mp3":  func([]byte) bool { return true },
	"ogg":  func([]byte) bool { return true },
	"wav":  func([]byte) bool { return true },
	"mp4":  func([]byte) bool { return true },
	"webm": func([]byte) bool { return true },
}

func isJPEG(h []byte) bool { return bytes.HasPrefix(h, []byte{0xff, 0xd8, 0xff}) }

// isText accepte un texte UTF-8 sans octet nul (la coupure en fin de tampon ne doit pas invalider un caractère).
func isText(h []byte) bool {
	if bytes.IndexByte(h, 0) >= 0 {
		return false
	}
	for cut := 0; cut <= 3 && cut <= len(h); cut++ {
		if utf8.Valid(h[:len(h)-cut]) {
			return true
		}
	}
	return false
}

// SniffRelevant indique si le type (déduit de l'extension) est prévisualisable : seuls ceux-là sont vérifiés.
func SniffRelevant(name string) bool {
	_, ok := knownExt[ext(name)]
	return ok
}

// SniffOK vérifie que le contenu correspond à l'extension annoncée. Extension inconnue : faux.
func SniffOK(name string, head []byte) bool {
	check, ok := knownExt[ext(name)]
	return ok && check(head)
}
