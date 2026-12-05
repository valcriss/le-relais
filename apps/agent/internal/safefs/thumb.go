package safefs

import (
	"bytes"
	"image"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
)

// Bornes de la production de miniatures : le décodage d'images non fiables est limité en octets et en pixels.
const (
	MaxThumbSourceBytes = 25 << 20
	MaxThumbPixels      = 24_000_000
	ThumbSide           = 320
)

// ThumbExtensions sont les seuls formats décodés (bibliothèque standard, sans dépendance).
var ThumbExtensions = map[string]bool{"jpg": true, "jpeg": true, "png": true, "gif": true}

// Thumbnail produit une miniature JPEG (côté le plus long : ThumbSide) d'une image ordinaire.
func (f *File) Thumbnail() ([]byte, error) {
	if !ThumbExtensions[ext(f.Name)] || !SniffOK(f.Name, f.Head()) {
		return nil, guard.Fail(guard.CodeNotRegular)
	}
	raw, err := f.ReadAll(MaxThumbSourceBytes)
	if err != nil {
		return nil, err
	}
	return Thumbnail(raw)
}

// Thumbnail décode (dimensions vérifiées AVANT le décodage complet) puis réduit l'image.
func Thumbnail(raw []byte) ([]byte, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > MaxThumbPixels {
		return nil, guard.Fail(guard.CodeTooLarge)
	}
	img, err := decode(raw)
	if err != nil {
		return nil, guard.Fail(guard.CodeNotRegular)
	}
	small := scale(img, ThumbSide)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, small, &jpeg.Options{Quality: 80}); err != nil {
		return nil, guard.Fail(guard.CodeInternal)
	}
	return out.Bytes(), nil
}

func decode(raw []byte) (image.Image, error) {
	r := io.Reader(bytes.NewReader(raw))
	switch {
	case bytes.HasPrefix(raw, []byte{0xff, 0xd8, 0xff}):
		return jpeg.Decode(r)
	case bytes.HasPrefix(raw, []byte{0x89, 0x50, 0x4e, 0x47}):
		return png.Decode(r)
	default:
		return gif.Decode(r)
	}
}

// scale réduit par moyenne de blocs (jamais d'agrandissement) sur fond blanc (transparence aplatie).
func scale(src image.Image, side int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	nw, nh := w, h
	if w > side || h > side {
		if w >= h {
			nw, nh = side, max(1, h*side/w)
		} else {
			nw, nh = max(1, w*side/h), side
		}
	}
	flat := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(flat, flat.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), src, b.Min, draw.Over)
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		y0, y1 := y*h/nh, max((y+1)*h/nh, y*h/nh+1)
		for x := 0; x < nw; x++ {
			x0, x1 := x*w/nw, max((x+1)*w/nw, x*w/nw+1)
			var r, g, bl, n uint32
			for yy := y0; yy < y1; yy++ {
				for xx := x0; xx < x1; xx++ {
					i := flat.PixOffset(xx, yy)
					r += uint32(flat.Pix[i])
					g += uint32(flat.Pix[i+1])
					bl += uint32(flat.Pix[i+2])
					n++
				}
			}
			o := dst.PixOffset(x, y)
			dst.Pix[o], dst.Pix[o+1], dst.Pix[o+2], dst.Pix[o+3] = uint8(r/n), uint8(g/n), uint8(bl/n), 255
		}
	}
	return dst
}
