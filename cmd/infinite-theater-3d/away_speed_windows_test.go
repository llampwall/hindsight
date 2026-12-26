// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"os"
	"testing"
)

// The request reaches Windows and can be read back and undone, on this very process.
func TestProcessQosRoundTrip(t *testing.T) {
	self := uint32(os.Getpid())
	was, err := readQos(self)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = writeQos(self, was) }()
	if err := writeQos(self, qos{control: was.control | qosSpeed, state: was.state &^ qosSpeed}); err != nil {
		t.Fatal(err)
	}
	if now, err := readQos(self); err != nil || now.control&qosSpeed == 0 || now.state&qosSpeed != 0 {
		t.Fatalf("after asking: %+v, %v", now, err)
	}
	if err := writeQos(self, was); err != nil {
		t.Fatal(err)
	}
	if now, err := readQos(self); err != nil || now != was {
		t.Fatalf("after giving back: %+v, %v, want %+v", now, err, was)
	}
	if _, ok := inputIdle(); !ok {
		t.Fatal("the time of the last input was not read")
	}
}
