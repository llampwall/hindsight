// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

// LOCAL-CHANGE (infinite-theater-3d, fix/own-sbsp): ported from The Library's himap copy
// (sbsp_digest_gamefiles_test.go), with this copy's census scope and its physics probe in place of
// the collision readers this copy does not carry.
//
// sbsp_digest_gamefiles_test.go — what the sbsp reader produces for every structure of the
// installation, as one digest per tag: the world bounds and the offset they were read at, the
// decoded instanced geometry instances, the decoded physics instances (physique_sonde), the data
// blocks the reader resolves by name, and the root tag-block inventory. The digests prove that a
// change of how the reader finds its fields reads every tag the same way: record them before the
// change (SBSP_DIGEST_OUT=<file>), then run the changed reader against that file
// (SBSP_DIGEST_BASE=<file>), and every digest must be identical. Without a file it checks a few
// pinned digests, and for every tag that its own container tables (root block size, tag-block
// field offsets) agree with the own sbsp table (sbsp_layout.go). Scope as the census
// (census_scope_gamefiles_test.go): each sbsp once by GlobalID, its first copy.
package himap

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-files-reader/himodule"
)

// sbspDigestNames are the root tag-block fields the reader resolves by name; the inventory's name
// column is digested for these only.
var sbspDigestNames = map[string]bool{
	instancesBlockName: true,
	physiqueBlockName:  true,
}

func digestOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:12])
}

// sbspReaderDigest digests everything the sbsp reader produces for one tag.
func sbspReaderDigest(tag []byte) map[string]string {
	d := map[string]string{}
	b, off, err := boundsFromTag(tag)
	d["bounds"] = fmt.Sprintf("%+v off=%d err=%v", b, off, err)
	bi, err := instancesFromTag(tag)
	d["instances"] = fmt.Sprintf("%d %s", len(bi.Instances), digestOf(fmt.Sprintf("%+v err=%v", bi, err)))
	ph, guids, pb, err := physiqueEtGuidsDuTag(tag, 0)
	d["physics"] = fmt.Sprintf("%d %s", len(ph), digestOf(fmt.Sprintf("%+v %v %+v err=%v", ph, guids, pb, err)))
	d["resolve"] = "no candidate"
	for _, ti := range tagCandidates(tag) {
		if _, _, err := boundsFromTagInfo(ti); err != nil {
			continue
		}
		gi, gerr := ti.sbspBlockByName(instancesBlockName)
		pi, perr := ti.sbspBlockByName(physiqueBlockName)
		d["resolve"] = fmt.Sprintf("geometry=%d/%v physics=%d/%v", gi, gerr, pi, perr)
		rb, err := ti.describeRootBlocks()
		var sb strings.Builder
		for _, r := range rb {
			name := r.Name
			if !sbspDigestNames[name] {
				name = ""
			}
			fmt.Fprintf(&sb, "%d %d %d %d %d %q;", r.Rank, r.FieldOffset, r.Target, r.BlockSize, r.Count, name)
		}
		d["roots"] = fmt.Sprintf("%d %s", len(rb), digestOf(sb.String()+fmt.Sprint(err)))
		break
	}
	return d
}

// eachScopeTag hands fn every tag of group g once, by GlobalID: the tags whose first copy is in
// the base modules in GlobalID order, then the others module by module, each read from its first
// copy. err is the extraction's.
func eachScopeTag(t *testing.T, s *censusScope, g string, fn func(id uint32, tag []byte, err error)) {
	t.Helper()
	var baseIDs []uint32
	byModule := map[int]map[uint32]bool{}
	for id, e := range s.tags {
		if e.groups[0] != g {
			continue
		}
		if e.module < s.nBase {
			baseIDs = append(baseIDs, id)
			continue
		}
		if byModule[e.module] == nil {
			byModule[e.module] = map[uint32]bool{}
		}
		byModule[e.module][id] = true
	}
	sort.Slice(baseIDs, func(i, j int) bool { return baseIDs[i] < baseIDs[j] })
	for _, id := range baseIDs {
		tag, err := s.base.Extract(id)
		fn(id, tag, err)
	}
	for i := s.nBase; i < len(s.modules); i++ {
		want := byModule[i]
		if len(want) == 0 {
			continue
		}
		s.withModule(t, i, func(m *himodule.Module) {
			for _, f := range m.Files(g) {
				if want[f.GlobalID] {
					delete(want, f.GlobalID)
					tag, err := m.Extract(f)
					fn(f.GlobalID, tag, err)
				}
			}
		})
	}
}

// sbspPinnedDigests pins the digests of a few structures of the installed build, so the test
// checks the reader without a recorded file. A game update that changes these tags changes them:
// re-record them from the reader that was proven against the previous build.
var sbspPinnedDigests = map[string]map[string]string{
	// a small structure
	"0183a942": {
		"bounds":    "{Min:[27.834409713745117 23.46705436706543 -9.330649375915527] Max:[62.20210647583008 53.671722412109375 12.403960227966309]} off=256 err=<nil>",
		"instances": "1348 2efb599f2fc923551dfc7f2d",
		"physics":   "564 52bf9c10054d787644b72df4",
		"resolve":   "geometry=166/<nil> physics=2863/<nil>",
		"roots":     "40 5dee0571f24753c080531878",
	},
	// no geometry instance (a null block)
	"cc763295": {
		"bounds":    "{Min:[-250.4935760498047 -250.14170837402344 -2.826220750808716] Max:[250.18760681152344 249.5848846435547 250.3612823486328]} off=256 err=<nil>",
		"instances": "0 7c05a232ef51a3547476618e",
		"physics":   "1 5705787721767bb0e318b7da",
		"resolve":   "geometry=-1/<nil> physics=17/<nil>",
		"roots":     "40 e60e09916bf4278b085f64e0",
	},
	// no physics instance (a null block)
	"dfff0ed4": {
		"bounds":    "{Min:[-651.3663940429688 -703.38818359375 -205.6748504638672] Max:[651.3663940429688 599.3446655273438 492.0152282714844]} off=256 err=<nil>",
		"instances": "13 1e0f27c84e7aa024e6f35f9d",
		"physics":   "0 bd5057b61cf3d402f6d5e242",
		"resolve":   "geometry=20/<nil> physics=-1/<nil>",
		"roots":     "40 b96abcea477969f31e4d9cb7",
	},
	// the most instances
	"eb4f7c49": {
		"bounds":    "{Min:[-1929.5576171875 -1838.3001708984375 -946.2150268554688] Max:[1937.2298583984375 1823.78515625 1717.298828125]} off=256 err=<nil>",
		"instances": "27622 ffb98a4462bc6975f4823b8f",
		"physics":   "7530 5cba925cfc42c527738620e9",
		"resolve":   "geometry=72/<nil> physics=55317/<nil>",
		"roots":     "40 de3c712acfd37d5f3657e1e7",
	},
}

// sbspContainerMismatch compares one tag's own container tables with the own sbsp table
// (sbsp_layout.go): the root block's size and its tag-block field offsets. "" when they agree.
func sbspContainerMismatch(tag []byte) string {
	last := "no header candidate"
	for _, ti := range tagCandidates(tag) {
		rb, err := rootBlockIndex(ti)
		if err != nil {
			last = err.Error()
			continue
		}
		_, size := ti.blockAbs(rb)
		offs := rootTagBlockOffsets(ti, rb)
		if size != sbspRootSize {
			last = fmt.Sprintf("root block %d bytes, table %d", size, sbspRootSize)
			continue
		}
		if len(offs) != len(sbspRootBlocks) {
			last = fmt.Sprintf("%d root tag-block fields, table %d", len(offs), len(sbspRootBlocks))
			continue
		}
		for i, f := range sbspRootBlocks {
			if offs[i] != f.off {
				return fmt.Sprintf("rank %d at %#x, table %#x", i, offs[i], f.off)
			}
		}
		return ""
	}
	return last
}

// TestSbspReaderDigests digests every sbsp of the installation (see the header).
func TestSbspReaderDigests(t *testing.T) {
	s := openWholeScope(t)
	got := map[string]map[string]string{}
	agree := 0
	eachScopeTag(t, s, "sbsp", func(id uint32, tag []byte, err error) {
		key := fmt.Sprintf("%08x", id)
		if err != nil {
			got[key] = map[string]string{"extract": err.Error()}
			return
		}
		got[key] = sbspReaderDigest(tag)
		if why := sbspContainerMismatch(tag); why != "" {
			t.Errorf("sbsp %s: its container tables disagree with the own sbsp table: %s", key, why)
		} else {
			agree++
		}
	})
	t.Logf("%d of %d sbsp tags: container tables agree with the own sbsp table", agree, len(got))
	keys := make([]string, 0, len(got))
	for k := range got {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		t.Logf("%s %v", k, got[k])
	}
	t.Logf("%d sbsp tags digested", len(got))
	if p := os.Getenv("SBSP_DIGEST_OUT"); p != "" {
		b, err := json.MarshalIndent(got, "", " ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("digests written to %s", p)
	}
	compare := func(label string, want map[string]map[string]string) {
		same, differ, missing := 0, 0, 0
		for k, w := range want {
			g, ok := got[k]
			if !ok {
				missing++
				t.Errorf("%s: sbsp %s not digested", label, k)
				continue
			}
			ok = len(g) == len(w)
			for c, v := range w {
				if g[c] != v {
					ok = false
					t.Errorf("%s: sbsp %s %s: got %q, want %q", label, k, c, g[c], v)
				}
			}
			if ok {
				same++
			} else {
				differ++
			}
		}
		t.Logf("%s: %d tags compared, %d identical, %d differ, %d missing", label, len(want), same, differ, missing)
	}
	if p := os.Getenv("SBSP_DIGEST_BASE"); p != "" {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		var want map[string]map[string]string
		if err := json.Unmarshal(b, &want); err != nil {
			t.Fatal(err)
		}
		compare("recorded "+p, want)
		if len(want) != len(got) {
			t.Errorf("recorded %d tags, digested %d", len(want), len(got))
		}
	}
	if len(sbspPinnedDigests) > 0 {
		compare("pinned", sbspPinnedDigests)
	}
}
