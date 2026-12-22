// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build !windows

package main

import (
	"context"
	"errors"
)

// The process tree's sampling is Windows-only (loadsample_windows.go); elsewhere a report
// carries the page's own figures and the requests, without samples.

func sampleTree() (procTotals, error) {
	return procTotals{}, errors.New("process sampling is Windows-only")
}

func startGPU(context.Context) gpuReader {
	return func() (gpuReading, bool) { return gpuReading{}, false }
}
