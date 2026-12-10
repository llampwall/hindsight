// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package publishedcontract fails when the scene reads a channel, or a field of an adapted channel, that the
// published film decoder (the version go.mod requires) does not write into the replay document.
//
// The scene's side is two files: the `ReplayDocument` schema of `web/src/lib/api/generated.ts` (every top-level
// key the web is typed against) and `web/src/lib/replay/publishedReads.json` (the channels the reading boundary
// `publishedDocument.ts` adapts, with the fields it reads). The decoder's side is its own shape file,
// `replay/testdata/document_shape.golden`, which lists every type of the document with its JSON names.
// Nothing here needs the game or a film.
package publishedcontract

import (
	"bufio"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"
)

const decoderModule = "github.com/JGtm/halo-infinite-film-decoder"

// shape maps a type name to its JSON field names and, per JSON name, the element type it holds.
type shape map[string]map[string]string

var fieldLine = regexp.MustCompile(`^\s+\S+\s+json:"([^",]+)[^"]*"\s+(\S+)`)

func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("no caller path")
	}
	return filepath.Join(filepath.Dir(file), "..", "..", "..")
}

func readGolden(t *testing.T, root string) shape {
	t.Helper()
	cmd := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", decoderModule)
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GOWORK=off")
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("locating the published decoder: %v", err)
	}
	path := filepath.Join(strings.TrimSpace(string(out)), "replay", "testdata", "document_shape.golden")
	f, err := os.Open(path)
	if err != nil {
		t.Fatalf("the published decoder carries no shape file: %v", err)
	}
	defer f.Close()
	s := shape{}
	cur := ""
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "" || strings.HasPrefix(line, "#"):
		case !strings.HasPrefix(line, " "):
			if strings.ContainsRune(line, ' ') {
				continue // header lines such as "schema 152"
			}
			cur = line
			s[cur] = map[string]string{}
		default:
			if m := fieldLine.FindStringSubmatch(line); m != nil && cur != "" {
				s[cur][m[1]] = strings.TrimLeft(m[2], "[]*")
			}
		}
	}
	if err := sc.Err(); err != nil || len(s["ReplayDocument"]) == 0 {
		t.Fatalf("shape file unreadable (err %v, %d document keys)", err, len(s["ReplayDocument"]))
	}
	return s
}

type reads struct {
	Derived      []string            `json:"derived"`
	DocumentKeys []string            `json:"documentKeys"`
	Channels     map[string][]string `json:"channels"`
}

func readReads(t *testing.T, root string) reads {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, "web", "src", "lib", "replay", "publishedReads.json"))
	if err != nil {
		t.Fatal(err)
	}
	var r reads
	if err := json.Unmarshal(b, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

// typedKeys returns the top-level keys of the `ReplayDocument` schema the web is typed against.
func typedKeys(t *testing.T, root string) []string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, "web", "src", "lib", "api", "generated.ts"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(b), "\n")
	key := regexp.MustCompile(`^            ([A-Za-z0-9_]+)\??:`)
	var keys []string
	in := false
	for _, l := range lines {
		l = strings.TrimRight(l, "")
		if !in {
			in = l == "        ReplayDocument: {"
			continue
		}
		if strings.HasPrefix(l, "        ") && !strings.HasPrefix(l, "         ") {
			break
		}
		if m := key.FindStringSubmatch(l); m != nil {
			keys = append(keys, m[1])
		}
	}
	if len(keys) < 40 {
		t.Fatalf("the ReplayDocument schema was not found in generated.ts (%d keys)", len(keys))
	}
	return keys
}

func TestSceneReadsOnlyWhatTheDecoderPublishes(t *testing.T) {
	root := repoRoot(t)
	golden := readGolden(t, root)
	doc := golden["ReplayDocument"]
	rd := readReads(t, root)

	derived := map[string]bool{}
	for _, k := range rd.Derived {
		derived[k] = true
	}
	var missing []string
	for _, k := range typedKeys(t, root) {
		if _, ok := doc[k]; !ok && !derived[k] {
			missing = append(missing, "document key "+k+" (typed in generated.ts)")
		}
	}
	for _, k := range rd.DocumentKeys {
		if _, ok := doc[k]; !ok {
			missing = append(missing, "document key "+k+" (publishedReads.json)")
		}
	}
	for ch, fields := range rd.Channels {
		elem, ok := doc[ch]
		if !ok {
			missing = append(missing, "channel "+ch)
			continue
		}
		for _, f := range fields {
			if _, ok := golden[elem][f]; !ok {
				missing = append(missing, "field "+ch+"[]."+f+" (type "+elem+")")
			}
		}
	}
	sort.Strings(missing)
	for _, m := range missing {
		t.Errorf("the scene reads %s, which the published decoder does not write", m)
	}
}
