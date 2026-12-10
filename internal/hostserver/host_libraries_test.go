// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

// A game root that is not a folder cannot build the libraries: LibrariesStatus says so, with an
// error that names the missing game, instead of reading as a preparation not started yet.
func TestLibrariesStatusGameNotFound(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "no-game-here")
	x := openWith(t, Options{DataDir: t.TempDir(), Game: missing})
	if st := x.LibrariesStatus(); st.State != StateAbsent {
		t.Fatalf("before PrepareLibraries: %+v, want absent", st)
	}
	x.PrepareLibraries()
	st := x.LibrariesStatus()
	if st.State != StateFailed || !strings.Contains(st.Error, "game") || !strings.Contains(st.Error, missing) {
		t.Fatalf("after PrepareLibraries on a missing game: %+v, want failed naming the game", st)
	}
	if !errors.Is(st.Err, ErrGameNotFound) {
		t.Errorf("Err = %v, want ErrGameNotFound", st.Err)
	}
}
