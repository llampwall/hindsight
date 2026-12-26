// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build !windows

package main

import "context"

// startAwaySpeed is Windows-only (away_speed.go).
func startAwaySpeed(context.Context) {}
