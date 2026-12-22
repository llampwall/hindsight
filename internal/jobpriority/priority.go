// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package jobpriority

import (
	"log/slog"
	"runtime"
	"sync"
)

// ChildCores is the CPU limit for a build child: HalfCores, or this process's own limit when lower.
func ChildCores() int { return min(HalfCores(), runtime.GOMAXPROCS(0)) }

type controller struct {
	mu          sync.Mutex
	active      int
	previous    int
	setPriority func(bool) error
}

// HalfCores returns the CPU limit used by build processes.
func HalfCores() int {
	n := runtime.NumCPU() / 2
	if n < 2 {
		return 2
	}
	return n
}

func (c *controller) begin() func() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.active == 0 {
		// Lowers the limit, never raises it: a build child started with a lower
		// limit keeps it.
		c.previous = runtime.GOMAXPROCS(0)
		if half := HalfCores(); half < c.previous {
			runtime.GOMAXPROCS(half)
		}
		if err := c.setPriority(true); err != nil {
			slog.Warn("lower build process priority", "error", err)
		}
		slog.Info("build process priority lowered", "gomaxprocs_before", c.previous, "gomaxprocs_after", runtime.GOMAXPROCS(0))
	}
	c.active++
	var once sync.Once
	return func() { once.Do(c.end) }
}

func (c *controller) end() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.active--
	if c.active == 0 {
		before := runtime.GOMAXPROCS(c.previous)
		if err := c.setPriority(false); err != nil {
			slog.Warn("restore build process priority", "error", err)
		}
		slog.Info("build process priority restored", "gomaxprocs_before", before, "gomaxprocs_after", c.previous)
	}
}
