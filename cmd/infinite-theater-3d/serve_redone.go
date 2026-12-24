// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_redone.go — WORK REDONE: every time the app rebuilds, re-decodes or refetches something
// it already had, with the reason. A load report lists what was redone since the previous report
// (`workRedone`), so a repeat open of a match on an unchanged build must print an empty list, and
// the soak (tools/soak.ps1) fails a repeat open whose list is not empty.
//
// Two sources:
//   - noteRedone, called where a cache misses: a build the runner queues because its output is
//     absent or outdated (meshjobs Runner.SetOnQueue: re-codes, map meshes, variant layers,
//     libraries), a stored document patched at request instead of stored, a re-code that could
//     not run.
//   - repeatedFetches, from the load's own request record: a large answer the page fetched more
//     than once in one load (its own in-page cache missed).

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"
)

// redoKept bounds the in-memory record (a report reads what happened since the previous one).
const redoKept = 512

// redoLine is one piece of work redone, as a load report lists it (t: seconds from the load's
// start, negative for work before it, such as a startup rebuild).
type redoLine struct {
	T      float64 `json:"t"`
	What   string  `json:"what"`
	Key    string  `json:"key,omitempty"`
	Reason string  `json:"reason"`
}

type redoEvent struct {
	at                time.Time
	what, key, reason string
}

type redoLog struct {
	mu     sync.Mutex
	events []redoEvent
	now    func() time.Time
}

// workRedone: the process's record.
var workRedone = &redoLog{now: time.Now}

// noteRedone records one piece of work redone.
func noteRedone(what, key, reason string) { workRedone.note(what, key, reason) }

func (l *redoLog) note(what, key, reason string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.events = append(l.events, redoEvent{at: l.now(), what: what, key: key, reason: reason})
	if n := len(l.events); n > redoKept {
		l.events = append([]redoEvent(nil), l.events[n-redoKept:]...)
	}
}

// since lists the events at or after from, timed from origin.
func (l *redoLog) since(origin, from time.Time) []redoLine {
	if l == nil {
		return []redoLine{}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	out := []redoLine{}
	for _, e := range l.events {
		if e.at.Before(from) {
			continue
		}
		out = append(out, redoLine{T: e.at.Sub(origin).Seconds(), What: e.what, Key: e.key, Reason: e.reason})
	}
	return out
}

// repeatFetchMinBytes: answers smaller than this are polls (the build banner, the setup state)
// or tiny files whose refetch costs nothing worth listing.
const repeatFetchMinBytes = 64 << 10

// repeatedFetches lists every path the load answered more than once with a large body to a GET.
// Other methods are not fetches of the same thing again: /api/bundle is a POST whose body names
// another batch of files each time (meshFetchBatcher.ts).
func repeatedFetches(requests []loadRequest) []redoLine {
	type agg struct {
		n     int
		bytes int64
		first float64
	}
	seen := map[string]*agg{}
	for _, r := range requests {
		if r.Status != 200 || r.Bytes < repeatFetchMinBytes || r.Method != "" {
			continue
		}
		a := seen[r.Path]
		if a == nil {
			a = &agg{first: r.T}
			seen[r.Path] = a
		}
		a.n++
		a.bytes += r.Bytes
	}
	out := []redoLine{}
	for path, a := range seen {
		if a.n < 2 {
			continue
		}
		out = append(out, redoLine{T: a.first, What: "fetched again", Key: path,
			Reason: fmt.Sprintf("%d times in one load, %.1f MB in all", a.n, float64(a.bytes)/(1<<20))})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].T < out[j].T })
	return out
}

// noteQueuedBuild is the runner's on-queue hook: a build queued because its output is absent or
// outdated is work redone, with the reason read from the file it would replace.
func noteQueuedBuild(root *store.Root) func(module string) {
	return func(module string) {
		what, reason := queuedBuildReason(root, module, jobModuleOutdated(root, module))
		noteRedone(what, module, reason)
	}
}

// queuedBuildReason names a queued build and why its output did not serve.
func queuedBuildReason(root *store.Root, module string, outdated bool) (string, string) {
	bare, quality := meshjobs.SplitQuality(module)
	if id, ok := recodeJobID(bare); ok {
		if sv, ok := storedReplaySchemaVersion(root, id); ok {
			return "match document re-decoded", fmt.Sprintf("stored schemaVersion %d, the decoder writes %d", sv, replay.SchemaVersion)
		}
		return "match document re-decoded", "stored document has no readable top-level schemaVersion"
	}
	if id, ok := variantJobID(bare); ok {
		glb, _ := variantLayerFiles(root, id, quality)
		return "variant layer built", glbStaleReason(glb, outdated)
	}
	if root != nil {
		if p := meshJobDest(root)(module); strings.EqualFold(filepath.Ext(p), ".glb") {
			return "build " + bare, glbStaleReason(p, outdated)
		}
	}
	if outdated {
		return "build " + bare, "output in an older format"
	}
	if root != nil {
		if p := libraryBuildReason(root.Dir(), bare); p != "" {
			return "build " + bare, p
		}
	}
	return "build " + bare, "output absent"
}

// glbStaleReason says why the GLB at path did not serve: absent, or which version stamp differs.
func glbStaleReason(path string, outdated bool) string {
	if _, err := os.Stat(path); err != nil {
		return "absent"
	}
	extras, err := texcompress.AssetExtras(path)
	if err != nil {
		return "unreadable: " + err.Error()
	}
	if v, ok := extras[mapmesh.BuildFormatKey]; ok && fmt.Sprint(v) != fmt.Sprint(mapmesh.BuildFormat) {
		return fmt.Sprintf("BuildFormat %v, this build writes %d", v, mapmesh.BuildFormat)
	}
	if v, ok := extras[mapmesh.VariantRevisionKey]; ok && fmt.Sprint(v) != fmt.Sprint(mapmesh.VariantRevision) {
		return fmt.Sprintf("variant revision %v, this build writes %v", v, mapmesh.VariantRevision)
	}
	if outdated {
		return "outdated (a stamp this reader does not name)"
	}
	return "present but not judged current"
}
