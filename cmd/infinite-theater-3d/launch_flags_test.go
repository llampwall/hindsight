// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import "testing"

// TestParseServeFlagsDevToolsPort checks --devtools-port parses and rejects a non-port value.
func TestParseServeFlagsDevToolsPort(t *testing.T) {
	f, err := parseServeFlags([]string{"--devtools-port", "9333"})
	if err != nil || f.devtoolsPort != "9333" {
		t.Fatalf("devtoolsPort = %q, err = %v", f.devtoolsPort, err)
	}
	if _, err := parseServeFlags([]string{"--devtools-port", "not-a-port"}); err == nil {
		t.Fatal("a non-numeric --devtools-port was accepted")
	}
	if _, err := parseServeFlags([]string{"--devtools-port", "0"}); err == nil {
		t.Fatal("--devtools-port 0 was accepted")
	}
	if _, err := parseServeFlags([]string{"--devtools-port", "70000"}); err == nil {
		t.Fatal("--devtools-port 70000 (out of range) was accepted")
	}
}

// TestApplyDevToolsPortFlagWinsOverEnv checks --devtools-port overrides an already-set
// IT3D_DEVTOOLS_PORT variable (the flag must win over the environment).
func TestApplyDevToolsPortFlagWinsOverEnv(t *testing.T) {
	t.Setenv(devToolsPortEnv, "1111")
	applyDevToolsPortFlag("2222")
	if got := variantEnv(devToolsPortEnv); got != "2222" {
		t.Fatalf("variantEnv(%s) = %q, want the flag's value 2222", devToolsPortEnv, got)
	}
}

// TestApplyDevToolsPortFlagEmptyLeavesEnv checks an empty flag value never touches the
// environment variable (unchanged behavior with neither flag nor variable, or with the
// variable alone).
func TestApplyDevToolsPortFlagEmptyLeavesEnv(t *testing.T) {
	t.Setenv(devToolsPortEnv, "3333")
	applyDevToolsPortFlag("")
	if got := variantEnv(devToolsPortEnv); got != "3333" {
		t.Fatalf("variantEnv(%s) = %q, want the variable untouched (3333)", devToolsPortEnv, got)
	}
}

// TestParseServeFlagsPriority checks --priority accepts its four values and rejects anything
// else with a usage error.
func TestParseServeFlagsPriority(t *testing.T) {
	for _, level := range []string{"idle", "below", "normal", "above", ""} {
		f, err := parseServeFlags([]string{"--priority", level})
		if level == "" {
			// flag.Parse treats an empty string value fine; test it via the default case too.
			continue
		}
		if err != nil || f.priority != level {
			t.Fatalf("priority %q: got %q, err = %v", level, f.priority, err)
		}
	}
	f, err := parseServeFlags(nil)
	if err != nil || f.priority != "" {
		t.Fatalf("default priority: got %q, err = %v", f.priority, err)
	}
	if _, err := parseServeFlags([]string{"--priority", "realtime"}); err == nil {
		t.Fatal("an unknown --priority value was accepted")
	}
}

// TestValidatePriorityLevel checks the standalone validator directly (serveCore's own call,
// SetPriorityClass, is not exercised here: this repo's tests never open a real window or
// change the test process's own priority).
func TestValidatePriorityLevel(t *testing.T) {
	for _, level := range []string{"", "idle", "below", "normal", "above"} {
		if err := validatePriorityLevel(level); err != nil {
			t.Fatalf("validatePriorityLevel(%q) = %v, want nil", level, err)
		}
	}
	if err := validatePriorityLevel("urgent"); err == nil {
		t.Fatal("validatePriorityLevel accepted an unknown value")
	}
}
