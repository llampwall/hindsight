// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package panicguard turns a panic in a background goroutine into an error. A panic that
// reaches the top of a goroutine ends the whole process, and the readers of the game's files
// can panic on a truncated or hostile input; the server must report that build as failed and
// keep running.
package panicguard

import (
	"fmt"
	"log/slog"
	"runtime/debug"
)

// Catch recovers a panic and stores it in *errp as an error, after logging it with its stack.
// It must be the deferred call itself: `defer panicguard.Catch("what", &err)`. When nothing
// panicked it leaves *errp alone.
func Catch(what string, errp *error) {
	r := recover()
	if r == nil {
		return
	}
	slog.Error("panic recovered", "where", what, "panic", fmt.Sprint(r), "stack", string(debug.Stack()))
	*errp = fmt.Errorf("%s: panic: %v", what, r)
}
