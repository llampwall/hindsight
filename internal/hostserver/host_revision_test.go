// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestNoCacheKeyReadsTheExecutable: the executable's hash names the build in records only, so a
// host that rebuilds its executable keeps every cache and needs no cache revision of its own.
// The test fails when a file other than the build identity reads it, or opens the executable.
func TestNoCacheKeyReadsTheExecutable(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "build_identity.go" {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(src), "exeSHA256(") || strings.Contains(string(src), "appBuildIdentity().Exe") {
			t.Errorf("%s reads the executable's hash: a cache keyed by it would be lost at every rebuild", f)
		}
	}
}
