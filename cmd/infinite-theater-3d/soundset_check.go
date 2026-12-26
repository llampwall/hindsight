// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// soundset_check.go — the sound set's own check of its result: every .ogg name any of its
// manifests lists must be a file in the set's folder. The manifests are walked as plain JSON, so a
// new field in any of them is covered without a change here. A take a build wrote and then
// deleted (the shield break and friendly hit, reloads.json versions 5 to 12) is named in the log
// the moment the build ends, instead of a 404 in the viewer.

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// soundSetCheck is one manifest's answer: absent (no file), unreadable (it does not parse), or
// the .ogg names it lists, how many, and those that are not files in the folder, sorted.
type soundSetCheck struct {
	Manifest   string
	Absent     bool
	Unreadable bool
	Checked    int
	Missing    []string
}

// checkSoundSet reads every manifest of soundManifests in dir and returns, per manifest in that
// order, the .ogg names it lists that are not regular files in dir. Each name is counted once.
func checkSoundSet(dir string) []soundSetCheck {
	out := make([]soundSetCheck, 0, len(soundManifests))
	for _, m := range soundManifests {
		c := soundSetCheck{Manifest: m.name}
		raw, err := os.ReadFile(filepath.Join(dir, m.name))
		if err != nil {
			c.Absent = true
			out = append(out, c)
			continue
		}
		var doc any
		if err := json.Unmarshal(raw, &doc); err != nil {
			c.Unreadable = true
			out = append(out, c)
			continue
		}
		names := map[string]bool{}
		oggNames(doc, names)
		c.Checked = len(names)
		for name := range names {
			if info, err := os.Stat(filepath.Join(dir, name)); err != nil || !info.Mode().IsRegular() {
				c.Missing = append(c.Missing, name)
			}
		}
		sort.Strings(c.Missing)
		out = append(out, c)
	}
	return out
}

// oggNames collects, at any depth of a decoded JSON value, every string whose last path segment
// ends in .ogg: that last segment.
func oggNames(v any, into map[string]bool) {
	switch x := v.(type) {
	case string:
		name := x[strings.LastIndexAny(x, `/\`)+1:]
		if strings.HasSuffix(name, ".ogg") {
			into[name] = true
		}
	case []any:
		for _, e := range x {
			oggNames(e, into)
		}
	case map[string]any:
		for _, e := range x {
			oggNames(e, into)
		}
	}
}

// soundSetCheckMaxNames is how many missing names the log line shows per manifest.
const soundSetCheckMaxNames = 10

// logSoundSetCheck logs the check of the set in dir as one line: an info line when every listed
// file is there, a warning naming each manifest with missing files (up to 10 names each), and the
// manifests that are absent or do not parse. It changes nothing and fails nothing.
func logSoundSetCheck(ctx context.Context, dir string) {
	checks := checkSoundSet(dir)
	checked, missing := 0, 0
	attrs := []any{"dir", dir}
	var absent, unreadable []string
	for _, c := range checks {
		switch {
		case c.Absent:
			absent = append(absent, c.Manifest)
		case c.Unreadable:
			unreadable = append(unreadable, c.Manifest)
		}
		checked += c.Checked
		missing += len(c.Missing)
		if len(c.Missing) > 0 {
			names := c.Missing
			if len(names) > soundSetCheckMaxNames {
				names = names[:soundSetCheckMaxNames]
			}
			attrs = append(attrs, c.Manifest, names)
		}
	}
	attrs = append([]any{"checked", checked, "missing", missing}, attrs...)
	if len(absent) > 0 {
		attrs = append(attrs, "absentManifests", absent)
	}
	if len(unreadable) > 0 {
		attrs = append(attrs, "unreadableManifests", unreadable)
	}
	if missing > 0 || len(absent) > 0 || len(unreadable) > 0 {
		slog.WarnContext(ctx, "sound set check: files missing or manifests unreadable", attrs...)
		return
	}
	slog.InfoContext(ctx, "sound set check: every file its manifests list is there", attrs...)
}
