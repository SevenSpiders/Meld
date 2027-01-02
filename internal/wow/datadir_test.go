package wow

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A folder with the client still packed says so, and one with an unpacked client beside it opens.
func TestResolveDataDirPacked(t *testing.T) {
	dir := t.TempDir()
	touch := func(name string) {
		t.Helper()
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	touch("._Client 4.3.4.zip")
	if _, err := ResolveDataDir(dir); err == nil || strings.Contains(err.Error(), "packed") {
		t.Errorf("a folder with no client: %v", err)
	}
	touch("Client 4.3.4.zip")
	if _, err := ResolveDataDir(dir); err == nil || !strings.Contains(err.Error(), "packed in Client 4.3.4.zip") {
		t.Errorf("a folder with a packed client: %v", err)
	}
	touch("Data/art.MPQ")
	if got, err := ResolveDataDir(dir); err != nil || got != filepath.Join(dir, "Data") {
		t.Errorf("an unpacked client beside it: %q, %v", got, err)
	}
}
