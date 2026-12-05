package runner

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
)

func minimalPNG(b *bytes.Buffer) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, 64, 48))
	for x := 0; x < 64; x++ {
		for y := 0; y < 48; y++ {
			img.Set(x, y, color.NRGBA{R: uint8(x * 4), G: uint8(y * 5), B: 100, A: 255})
		}
	}
	_ = png.Encode(b, img)
	return b.Bytes()
}
