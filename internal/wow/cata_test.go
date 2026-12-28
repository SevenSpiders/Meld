package wow

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"Meld/internal/clientbuild"
	"Meld/internal/mpq"
	"Meld/internal/testclient"
)

// The 4.3.4 client's models and buildings read: a sample of all it lists, with the textures and the
// particles of each where the readers expect them.
//
//	WOW434_DIR=/path/to/a/4.3.4/client go test ./internal/wow/ -run Cata -v
func TestCataClientModels(t *testing.T) {
	c := NewClient()
	if err := c.Open(testclient.CataDir(t)); err != nil {
		t.Fatal(err)
	}
	if st := c.Status(); st.Build != int(clientbuild.Cata) || st.Version != "4.3.4" {
		t.Fatalf("build %d, version %q", st.Build, st.Version)
	}
	for _, kind := range []string{"m2", "wmo"} {
		list := c.List(kind)
		if len(list) == 0 {
			t.Fatalf("the client lists no %s", kind)
		}
		step := max(1, len(list)/map[string]int{"m2": 1500, "wmo": 150}[kind])
		n, fails, nothing, absent, emitters, wild, wet := 0, 0, 0, 0, 0, 0, 0
		versions, why := map[int]int{}, map[string]int{}
		textures, lost := map[string]bool{}, map[string]bool{}
		for i := 0; i < len(list); i += step {
			n++
			var m *Mesh
			var err error
			if kind == "m2" {
				if raw, err := c.read(list[i]); err == nil {
					versions[M2Version(raw)]++
				}
				m, err = c.m2Mesh(list[i], nil)
			} else {
				m, err = c.wmoMesh(list[i], -1)
			}
			if errors.Is(err, ErrNothingToDraw) {
				nothing++
				continue
			}
			// A part of it was never downloaded (mpq's holes.go): a model's view, or a building's groups.
			if kind == "wmo" && err != nil && !c.set.Has(strings.TrimSuffix(list[i], filepath.Ext(list[i]))+"_000.wmo") || errors.Is(err, mpq.ErrNotFound) {
				absent++
				continue
			}
			if err != nil {
				fails++
				msg := err.Error()
				why[msg[strings.LastIndex(msg, ": ")+1:]]++
				if fails <= 8 {
					t.Logf("  FAIL %s: %v", list[i], err)
				}
				continue
			}
			for _, g := range m.Groups {
				if g.Texture != "" {
					textures[strings.ToLower(g.Texture)] = true
				}
			}
			for _, e := range m.Emitters {
				emitters++
				// A record read at the wrong stride has blends and sheets no emitter has.
				if e.Blend > 7 || e.Rows > 64 || e.Cols > 64 {
					wild++
				}
				if e.Texture != "" {
					textures[strings.ToLower(e.Texture)] = true
				}
			}
			if m.Liquid != nil && len(m.Liquid.Index) > 0 {
				wet++
			}
		}
		for name := range textures {
			if _, err := c.Texture(name); errors.Is(err, mpq.ErrNotFound) {
				absent++
			} else if err != nil {
				lost[name] = true
				if len(lost) <= 5 {
					t.Logf("  texture %s: %v", name, err)
				}
			}
		}
		t.Logf("%s: %d listed, %d read, %d failed %v, %d with nothing to draw, %d files not there, versions %v, %d emitters (%d wild), %d with a liquid, %d textures of which %d don't read", kind, len(list), n, fails, why, nothing, absent, versions, emitters, wild, wet, len(textures), len(lost))
		if absent > 0 && c.Status().BuildWarning == "" {
			t.Errorf("%d files the %s sample names are not in the client", absent, kind)
		}
		if fails*50 > n || wild*100 > emitters || len(lost)*20 > len(textures) {
			t.Errorf("too much of the %s sample fails", kind)
		}
	}
}
