// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"errors"
	"os"
	"strings"
	"testing"
)

// fakeAdapters is a lister over a fixed list (no hardware is enumerated in tests).
type fakeAdapters struct {
	list []gpuAdapter
	err  error
}

func (f fakeAdapters) adapters() ([]gpuAdapter, error) { return f.list, f.err }

// A two-card rig: the 5090 and the 3090, and an integrated AMD card driving the monitor.
var rigAdapters = []gpuAdapter{
	{Description: "NVIDIA GeForce RTX 5090", VendorID: 0x10DE, DeviceID: 0x2B85, LUIDHigh: 0, LUIDLow: 0x14D64},
	{Description: "NVIDIA GeForce RTX 3090", VendorID: 0x10DE, DeviceID: 0x2204, LUIDHigh: 0, LUIDLow: 0x15FBC},
	{Description: "AMD Radeon(TM) Graphics", VendorID: 0x1002, DeviceID: 0x164E, LUIDHigh: 1, LUIDLow: 0xFFFFFFF0},
}

// TestMatchGPUAdapter — a PCI id or a part of the description names exactly one adapter; none or
// several is an error that lists the adapters.
func TestMatchGPUAdapter(t *testing.T) {
	for _, tc := range []struct{ value, want string }{
		{"3090", "NVIDIA GeForce RTX 3090"},
		{"rtx 3090", "NVIDIA GeForce RTX 3090"},
		{" 5090 ", "NVIDIA GeForce RTX 5090"},
		{"10DE:2204", "NVIDIA GeForce RTX 3090"},
		{"10de:2b85", "NVIDIA GeForce RTX 5090"},
		{"radeon", "AMD Radeon(TM) Graphics"},
	} {
		a, err := matchGPUAdapter(tc.value, rigAdapters)
		if err != nil || a.Description != tc.want {
			t.Errorf("matchGPUAdapter(%q) = %q, %v; want %q", tc.value, a.Description, err, tc.want)
		}
	}
	for _, tc := range []struct{ value, wantErr string }{
		{"4090", "matches no adapter"},
		{"10DE:2684", "matches no adapter"},
		{"nvidia", "matches 2 adapters"},
		{"", "empty value"},
	} {
		_, err := matchGPUAdapter(tc.value, rigAdapters)
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("matchGPUAdapter(%q) error = %v; want it to say %q", tc.value, err, tc.wantErr)
		}
	}
	// Two identical cards share a PCI id: the id is ambiguous, never the first one silently.
	twins := []gpuAdapter{rigAdapters[1], {Description: "NVIDIA GeForce RTX 3090", VendorID: 0x10DE, DeviceID: 0x2204, LUIDLow: 0x20000}}
	if _, err := matchGPUAdapter("10DE:2204", twins); err == nil || !strings.Contains(err.Error(), "matches 2 adapters") {
		t.Errorf("two identical cards: error = %v; want ambiguous", err)
	}
	// An error lists what is there, so the log says what to write instead.
	if _, err := matchGPUAdapter("4090", rigAdapters); err == nil || !strings.Contains(err.Error(), "NVIDIA GeForce RTX 3090 (10DE:2204, luid 0,90044)") {
		t.Errorf("no-match error does not list the adapters: %v", err)
	}
}

// TestChromiumLUID — the value of --use-adapter-luid is "<high>,<low>" in decimal, the high part
// signed (ui/gl/gl_display.cc parses it with base::StringToInt and base::StringToUint).
func TestChromiumLUID(t *testing.T) {
	for _, tc := range []struct {
		a    gpuAdapter
		want string
	}{
		{gpuAdapter{LUIDHigh: 0, LUIDLow: 0x15FBC}, "0,90044"},
		{gpuAdapter{LUIDHigh: 1, LUIDLow: 0xFFFFFFF0}, "1,4294967280"},
		{gpuAdapter{LUIDHigh: -2, LUIDLow: 7}, "-2,7"},
	} {
		if got := tc.a.chromiumLUID(); got != tc.want {
			t.Errorf("chromiumLUID(%+v) = %q, want %q", tc.a, got, tc.want)
		}
	}
}

// TestResolveGPUAdapter — no value is no choice (today's behavior); a resolved value gives the
// argument; a failed listing or match gives no argument and says why.
func TestResolveGPUAdapter(t *testing.T) {
	lister := fakeAdapters{list: rigAdapters}
	if c := resolveGPUAdapter("", lister); c.Adapter != nil || c.summary() != "" || useAdapterLuidArg(c) != "" {
		t.Errorf("unset: %+v", c)
	}
	c := resolveGPUAdapter("3090", lister)
	if c.Adapter == nil || useAdapterLuidArg(c) != "--use-adapter-luid=0,90044" {
		t.Fatalf("3090: %+v arg %q", c, useAdapterLuidArg(c))
	}
	if c.summary() != "NVIDIA GeForce RTX 3090 (10DE:2204, luid 0,90044)" {
		t.Errorf("summary = %q", c.summary())
	}
	for _, bad := range []gpuAdapterChoice{
		resolveGPUAdapter("nvidia", lister),
		resolveGPUAdapter("3090", fakeAdapters{err: errors.New("no dxgi")}),
	} {
		if bad.Adapter != nil || useAdapterLuidArg(bad) != "" || !strings.HasPrefix(bad.summary(), "unresolved (") {
			t.Errorf("unresolved choice gives %+v, arg %q, summary %q", bad, useAdapterLuidArg(bad), bad.summary())
		}
	}
}

// TestApplyGPUAdapterFlag — the flag wins over the variable; an empty flag leaves it alone.
func TestApplyGPUAdapterFlag(t *testing.T) {
	t.Setenv(gpuAdapterEnv, "5090")
	applyGPUAdapterFlag("")
	if got := os.Getenv(gpuAdapterEnv); got != "5090" {
		t.Errorf("an empty flag changed %s to %q", gpuAdapterEnv, got)
	}
	applyGPUAdapterFlag("10DE:2204")
	if got := os.Getenv(gpuAdapterEnv); got != "10DE:2204" {
		t.Errorf("%s = %q, want the flag's value", gpuAdapterEnv, got)
	}
}

// TestParseServeFlagsGPUAdapter — --gpu-adapter is taken as written (resolution happens at start).
func TestParseServeFlagsGPUAdapter(t *testing.T) {
	f, err := parseServeFlags([]string{"--gpu-adapter", "3090"})
	if err != nil || f.gpuAdapter != "3090" {
		t.Fatalf("parseServeFlags: %+v, %v", f, err)
	}
}
