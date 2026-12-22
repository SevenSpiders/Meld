package vmangos

import (
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestEachOutputLine(t *testing.T) {
	long := strings.Repeat("x", 300<<10)
	var got []string
	eachOutputLine(strings.NewReader("one\r\n\n  two  \nMap 0: 1%\rMap 0: 50%\rMap 0: 100%\r\n"+long+"end\nlast"), func(s string) { got = append(got, s) })
	if len(got) != 5 || got[0] != "one" || got[1] != "two" || got[2] != "Map 0: 100%" || !strings.HasSuffix(got[3], "xend") || got[4] != "last" {
		for i, s := range got {
			t.Logf("%d: %d characters, %.40q", i, len(s), s)
		}
		t.Fatal("not the lines the program wrote")
	}
}

// A program that writes more on one line than the reader keeps still runs to its end.
func TestRunReadsALongLine(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs sh")
	}
	done := make(chan error, 1)
	var last string
	go func() {
		done <- OSRunner{}.Run(t.TempDir(), "sh", []string{"-c", "head -c 1000000 /dev/zero | tr '\\0' x; echo; echo done"}, func(s string) { last = s })
	}()
	select {
	case err := <-done:
		if err != nil || last != "done" {
			t.Fatalf("ended with %v after %.40q", err, last)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the program stands still on its output")
	}
}
