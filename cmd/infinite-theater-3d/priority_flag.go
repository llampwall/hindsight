// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// priority_flag.go — the --priority flag: the process sets its OWN priority class at startup,
// before it creates the WebView2 window or starts any child, so a rig panel that passes a
// literal argument list (and cannot pass environment variables or set a process priority after
// launch, unlike tools/theater.mjs install's --priority which applies it from outside after
// launch, priorityLib.mjs) can still launch at a known priority. A Windows child inherits its
// parent's priority class when that class is idle or below normal, so the WebView2 browser and
// GPU processes follow; "above" is NOT inherited and is for the host process only (see
// priority_flag_windows.go). Outside Windows the call is a no-op (priority_flag_other.go): the
// flag still parses and validates, it just has nothing to set.

import "fmt"

// priorityLevels are --priority's accepted values.
var priorityLevels = map[string]bool{"idle": true, "below": true, "normal": true, "above": true}

// validatePriorityLevel checks --priority's value before anything in runServe depends on it.
// An empty level is valid (unchanged behavior: no call is made).
func validatePriorityLevel(level string) error {
	if level == "" || priorityLevels[level] {
		return nil
	}
	return fmt.Errorf("unknown --priority value %q (idle, below, normal or above)", level)
}

// applyStartupPriority sets the process's own priority class for a non-empty, already-validated
// level. An empty level makes no call.
func applyStartupPriority(level string) error {
	if level == "" {
		return nil
	}
	return setProcessPriorityClass(level)
}
