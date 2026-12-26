// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package awayspeed

import (
	"os"
	"testing"
)

// The request reaches Windows and can be read back and undone, on this very process.
func TestTheRequestReachesWindows(t *testing.T) {
	here, self := &windowsPC{}, uint32(os.Getpid())
	was, err := here.read(self)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = here.write(self, was) }()
	if err := here.write(self, qos{control: was.control | speed, state: was.state &^ speed}); err != nil {
		t.Fatal(err)
	}
	if now, err := here.read(self); err != nil || now.control&speed == 0 || now.state&speed != 0 {
		t.Fatalf("after asking: %+v, %v", now, err)
	}
	if err := here.write(self, was); err != nil {
		t.Fatal(err)
	}
	if now, err := here.read(self); err != nil || now != was {
		t.Fatalf("after giving back: %+v, %v, want %+v", now, err, was)
	}
	if _, ok := here.idle(); !ok {
		t.Error("the time of the last input was not read")
	}
}

// Windows' list holds this process, started by its parent before it.
func TestTheListHoldsThisProcess(t *testing.T) {
	all, err := (&windowsPC{}).processes()
	if err != nil {
		t.Fatal(err)
	}
	mine := tree(all, []uint32{uint32(os.Getppid())})
	for _, p := range mine {
		if p.pid == uint32(os.Getpid()) {
			return
		}
	}
	t.Fatalf("%d processes, %d under this one's parent, and this one is not among them", len(all), len(mine))
}
