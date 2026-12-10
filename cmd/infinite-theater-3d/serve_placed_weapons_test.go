// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import "testing"

// The Forge weapon definitions are read from the game folder the host chose: a folder with no
// game in it is an error, not the install the machine happens to have.
func TestOpenForgeWeaponsUsesTheChosenGameFolder(t *testing.T) {
	idx, err := openForgeWeapons(t.TempDir())
	if err == nil {
		_ = idx.Close()
		t.Fatal("openForgeWeapons opened a game in an empty folder")
	}
}
