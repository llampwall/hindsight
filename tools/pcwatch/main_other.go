// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build !windows

package main

import "log"

func main() { log.Fatal("pcwatch runs on Windows only") }
