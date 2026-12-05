package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestRun(t *testing.T) {
	cas := []struct {
		args []string
		code int
		out  string
		err  string
	}{
		{[]string{"version"}, 0, "0.0.0-dev", ""},
		{[]string{"healthcheck"}, 0, "ok", ""},
		{nil, 2, "", "usage"},
		{[]string{"exec", "ls"}, 2, "", "usage"},
	}
	for _, c := range cas {
		var out, errOut bytes.Buffer
		if code := run(c.args, &out, &errOut); code != c.code {
			t.Errorf("%v : code %d, attendu %d", c.args, code, c.code)
		}
		if !strings.Contains(out.String(), c.out) || !strings.Contains(errOut.String(), c.err) {
			t.Errorf("%v : sortie inattendue %q / %q", c.args, out.String(), errOut.String())
		}
	}
}
