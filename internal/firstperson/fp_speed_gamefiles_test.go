// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package firstperson

// fp_speed_gamefiles_test.go — measurement of the first-person library build against the
// installed game: where the time goes (roster scan, per-weapon rig reads, serial vs
// parallel), how many distinct rigs the roster actually carries, and a manifest of the
// written files (path + SHA-256) so a before/after build can be compared byte for byte.
//
// It is a probe, not a regression test: it only t.Logs and (when FP_MANIFEST_OUT is set)
// writes the manifest. It runs under the gamefiles slot, like the other gamefiles tests.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// fpArsenal opens the arsenal on the first installed map (any installed map's index covers
// the game's weapons and globals).
func fpArsenal(t *testing.T) *himap.Arsenal {
	t.Helper()
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi")
	entries, err := os.ReadDir(module)
	if err != nil {
		t.Skip(err)
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		m := filepath.Join(module, e.Name(), e.Name()+"-rtx-new.module")
		if _, err := os.Stat(m); err == nil {
			a, err := himap.OuvreArsenal(root, m)
			if err != nil {
				t.Skip(err)
			}
			a.SurfaceCote(1024)
			t.Cleanup(func() { _ = a.Close() })
			return a
		}
	}
	t.Skip("no installed map found")
	return nil
}

// writeManifest writes a sorted "sha256  path" line per file under dir to out.
func writeManifest(t *testing.T, dir, out string) {
	t.Helper()
	var buf bytes.Buffer
	err := filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(raw)
		rel, _ := filepath.Rel(dir, p)
		fmt.Fprintf(&buf, "%s  %s\n", hex.EncodeToString(sum[:]), filepath.ToSlash(rel))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(out, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestFPBuildMeasurement runs the whole build into a temp dir, measures it, and writes the
// output manifest to FP_MANIFEST_OUT (when set) so a before/after build can be compared.
func TestFPBuildMeasurement(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	start := time.Now()
	res, err := Build(ctx, Options{GameRoot: "", DataDir: dir}, nil)
	if err != nil {
		t.Skip(err)
	}
	elapsed := time.Since(start)
	t.Logf("BUILD total=%s built=%d skipped=%d bytes=%d", elapsed, res.Built, res.Skipped, res.Bytes)
	if out := os.Getenv("FP_MANIFEST_OUT"); out != "" {
		writeManifest(t, dir, out)
		t.Logf("manifest written to %s", out)
	}
}

// TestFPComponentTiming measures where the build's time goes: the roster scan, the number
// of distinct rigs the roster carries, and the per-weapon rig reads serially vs on the
// worker pool.
func TestFPComponentTiming(t *testing.T) {
	ctx := context.Background()
	a := fpArsenal(t)

	// Roster scan.
	t0 := time.Now()
	weapons, withoutFP := a.ArmesPremierePersonne()
	roster := time.Since(t0)
	t.Logf("ROSTER weapons=%d without_first_person=%d time=%s", len(weapons), withoutFP, roster)

	// Distinct rigs: a weapon's rig is a function of (Graphe, Mode, resolved weapon model)
	// under the default armor. Log the count under the old (Mode, Graphe) key and under the
	// new key; when they differ, name the weapons that split (same old key, different new key).
	type oldID struct{ graphe, mode uint32 }
	oldCount := map[oldID][]string{}
	newCount := map[cleFull]int{}
	splitBy := map[oldID]map[cleModele][]string{}
	for _, s := range weapons {
		weap := fmt.Sprintf("%08x", s.Arme)
		oid := oldID{s.Graphe, s.Mode}
		oldCount[oid] = append(oldCount[oid], weap)
		modele, err := a.ModeleArmePremierePersonne(ctx, s)
		if err != nil {
			t.Logf("MODELE weapon=%s error: %v (counted under the old key only)", weap, err)
			continue
		}
		nid := cleFull{mode: s.Mode, graphe: s.Graphe, modele: cleModeleDuModele(modele)}
		newCount[nid]++
		if splitBy[oid] == nil {
			splitBy[oid] = map[cleModele][]string{}
		}
		cm := cleModeleDuModele(modele)
		splitBy[oid][cm] = append(splitBy[oid][cm], weap)
	}
	t.Logf("DISTINCT_RIGS old=(Mode,Graphe) distinct=%d weapons=%d", len(oldCount), len(weapons))
	t.Logf("DISTINCT_RIGS new=(Mode,Graphe,Modele) distinct=%d weapons=%d (each distinct rig is read and built once per variant)", len(newCount), len(weapons))
	for oid, byModel := range splitBy {
		if len(byModel) > 1 {
			for mid, weap := range byModel {
				t.Logf("SPLIT old=%08x/%08x modele=%08x weapons=%v", oid.mode, oid.graphe, mid.id, weap)
			}
		}
	}

	// Serial rig builds (read once per distinct rig through the memo, encode per weapon).
	dir := t.TempDir()
	dep := &depot{dir: dir, seen: map[string]bool{}}
	memo := &rigMemo{entry: map[cleFull]*rigInFlight{}}
	t0 = time.Now()
	var serialOK int
	for _, s := range weapons {
		key := fmt.Sprintf("%08x", s.Arme)
		if _, _, err := buildRig(ctx, a, s, key, dir, dep, nil, memo); err != nil {
			continue
		}
		serialOK++
	}
	serial := time.Since(t0)
	t.Logf("RIG_BUILD serial ok=%d time=%s (%.0f ms/weapon)", serialOK, serial, float64(serial)/float64(len(weapons)))

	// Parallel rig builds on the worker pool.
	parDir := t.TempDir()
	dep2 := &depot{dir: parDir, seen: map[string]bool{}}
	memo2 := &rigMemo{entry: map[cleFull]*rigInFlight{}}
	order := parallel.Sequence(len(weapons))
	t0 = time.Now()
	var muOK int
	parallel.Run(ctx, order, rigPoolSize(ctx), nil, func(ctx context.Context, i int) error {
		key := fmt.Sprintf("%08x", weapons[i].Arme)
		if _, _, err := buildRig(ctx, a, weapons[i], key, parDir, dep2, nil, memo2); err == nil {
			muOK++
		}
		return nil
	})
	parOK := muOK
	par := time.Since(t0)
	t.Logf("RIG_BUILD parallel ok=%d time=%s speedup=%.1fx", parOK, par, float64(serial)/float64(par))
}

// TestFPSingleRigStages times one weapon's pipeline stage by stage: the rig read (read,
// assemble, clips), the GLB encode, the KTX2 compression, and the externalize.
func TestFPSingleRigStages(t *testing.T) {
	ctx := context.Background()
	a := fpArsenal(t)
	weapons, _ := a.ArmesPremierePersonne()
	if len(weapons) == 0 {
		t.Skip("no weapons")
	}
	s := weapons[0]
	key := fmt.Sprintf("%08x", s.Arme)

	t0 := time.Now()
	r, err := a.RigPremierePersonne(ctx, s.Arme, nil)
	if err != nil {
		t.Skip(err)
	}
	read := time.Since(t0)

	var buf bytes.Buffer
	t0 = time.Now()
	extras := map[string]any{"model": "first-person-rig", "weapon": key}
	if err := himap.EcritGLBPeauAnime(&buf, r.Modele, r.Clips, generatorLibrary, extras); err != nil {
		t.Fatal(err)
	}
	encode := time.Since(t0)

	t0 = time.Now()
	if _, _, err := texcompress.CompressGLB(ctx, buf.Bytes(), texcompress.Options{Workers: 1}); err != nil {
		t.Skipf("ktx2: %v", err)
	}
	ktx2 := time.Since(t0)

	t.Logf("STAGE weapon=%08x read=%s encode=%s ktx2=%s (triangles=%d clips=%d)",
		s.Arme, read, encode, ktx2, r.Modele.Maillage.Structure.Triangles(), len(r.Clips))
}
