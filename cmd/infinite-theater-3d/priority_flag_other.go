// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build !windows

package main

// setProcessPriorityClass is a no-op outside Windows (SetPriorityClass is a Windows API); the
// level was already validated by validatePriorityLevel.
func setProcessPriorityClass(string) error { return nil }
