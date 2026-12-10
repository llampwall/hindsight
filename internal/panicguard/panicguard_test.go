// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package panicguard

import (
	"strings"
	"testing"
)

func TestCatchTurnsPanicIntoError(t *testing.T) {
	run := func(f func()) (err error) {
		defer Catch("job", &err)
		f()
		return nil
	}
	err := run(func() { var s []int; _ = s[3] })
	if err == nil || !strings.Contains(err.Error(), "job: panic:") {
		t.Fatalf("panic not turned into an error: %v", err)
	}
	if err := run(func() {}); err != nil {
		t.Fatalf("no panic, got error %v", err)
	}
}
