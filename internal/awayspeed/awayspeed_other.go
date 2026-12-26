// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build !windows

package awayspeed

// thisPC: there is nothing to ask off Windows.
func thisPC() pc { return nil }
