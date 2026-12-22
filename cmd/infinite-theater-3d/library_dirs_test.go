// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// library_dirs_test.go — a library kept under its builder's revision (internal/librev) beside the
// old folder another build of the app may still use: which one is read, and that the old one is
// never written, moved or locked. Synthetic temp folders only.

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/buildlock"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// revisionLibraries are the libraries kept under a revision, with their old folder.
var revisionLibraries = []struct{ module, full, old string }{
	{meshjobs.JobWeapons, meshjobs.JobWeaponsFull, weapons.LibraryName},
	{meshjobs.JobFirstPerson, meshjobs.JobFirstPersonFull, firstperson.LibraryName},
	{meshjobs.JobSpartanPieces, meshjobs.JobSpartanPieces, spartanpieces.LibraryName},
}

// oldLibrary writes a complete index at schema into the old folder.
func oldLibrary(t *testing.T, dataDir, folder, stamp string, schema int) string {
	t.Helper()
	dir := filepath.Join(dataDir, folder)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"ekur_stamp":"` + stamp + `","schema":` + itoa(schema) + `,"reticle_ranges":{},"banners":{},"idle_effects":{},"equipment":{},"equipment_rule":` + itoa(weapons.EquipmentRuleCurrent) + `}`
	if err := os.WriteFile(filepath.Join(dir, "index.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// TestOldLibraryServesOnlyAtTheEqualRevision — the old folder is this build's library at exactly its
// number; an older or a newer one is absent (built once under this revision), not outdated.
func TestOldLibraryServesOnlyAtTheEqualRevision(t *testing.T) {
	for _, l := range revisionLibraries {
		root := libraryRoot(t)
		cur := coatingLibrarySchema(l.module)
		for _, c := range []struct {
			schema int
			ready  bool
		}{{cur, true}, {cur - 1, false}, {cur + 2, false}} {
			oldLibrary(t, root.Dir(), l.old, "", c.schema)
			for _, module := range []string{l.module, l.full} {
				if got := jobModuleReady(root, module); got != c.ready {
					t.Errorf("%s, old folder at %d (this build's %d): ready %v", module, c.schema, cur, got)
				}
			}
			if jobModuleOutdated(root, l.module) {
				t.Errorf("%s, old folder at %d: outdated, want absent", l.module, c.schema)
			}
		}
		// The build goes under the revision and is read from there; the other number's folder stays.
		libraryIndex(t, root.Dir(), l.module, itoa(cur), true)
		if !jobModuleReady(root, l.module) {
			t.Errorf("%s built under its revision beside a newer old folder: not ready", l.module)
		}
		if _, err := os.Stat(filepath.Join(root.Dir(), l.old, "index.json")); err != nil {
			t.Errorf("%s: old folder's index gone: %v", l.module, err)
		}
		if dest := meshJobDest(root)(l.module); dest == filepath.Join(root.Dir(), l.old) {
			t.Errorf("%s builds into the old folder", l.module)
		}
	}
}

// TestStaleOldLibraryIsNotMoved — an old folder this build reads whose Ekur stamp is out of date is
// rebuilt under the revision and left where it is.
func TestStaleOldLibraryIsNotMoved(t *testing.T) {
	t.Setenv(spartanpieces.EkurEnv, "")
	for _, l := range revisionLibraries {
		data := t.TempDir()
		ekurFixtureCmd(t, filepath.Join(data, "ekur"))
		dir := oldLibrary(t, data, l.old, "00000000", coatingLibrarySchema(l.module))
		moveCoatingLibraryAsideIfStale(data, l.module)
		if _, err := os.Stat(filepath.Join(dir, "index.json")); err != nil {
			t.Errorf("%s: old folder moved: %v", l.module, err)
		}
		if _, err := os.Stat(dir + staleSuffix); err == nil {
			t.Errorf("%s: old folder set aside", l.module)
		}
		if coatingLibraryReady(data, l.module) {
			t.Errorf("%s: stale library ready", l.module)
		}
	}
}

// TestStaleWeaponsTakeTheWeaponModelsAside — the weapon models carry the same coatings, so they go
// aside with a stale weapon library though they lie beside its revision folder.
func TestStaleWeaponsTakeTheWeaponModelsAside(t *testing.T) {
	data := t.TempDir()
	writeCoatingLibraryIndex(t, data, meshjobs.JobWeapons, "00000000")
	models := weapons.WeaponModelDir(data)
	if err := os.MkdirAll(models, 0o755); err != nil {
		t.Fatal(err)
	}
	moveStaleCoatingLibrary(data, meshjobs.JobWeapons)
	if _, err := os.Stat(models); err == nil {
		t.Fatal("weapon models still in place")
	}
	restoreStaleCoatingLibrary(data, meshjobs.JobWeapons)
	if _, err := os.Stat(models); err != nil {
		t.Fatalf("weapon models not restored: %v", err)
	}
}

// TestRigNotesOfTheOldFolder — a first-person rig note names no revision: in the old folder only one
// written after a library index of this build's number is believed, so a user who updates keeps the
// rigs already built and never gets an older revision's.
func TestRigNotesOfTheOldFolder(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const key, rig = "2b1824d5@model-18a893e1", "rig-0123456789abcdef.glb"
	old := oldLibrary(t, root.Dir(), firstperson.LibraryName, "", firstperson.SchemaFirstPerson)
	own := firstperson.LibraryBuildDir(root.Dir())
	write := func(dir, name, body string) {
		t.Helper()
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(old, rig, "old")
	write(old, key+".rig", rig)
	const none = "0a1992bc@model-18a893e1"
	write(old, none+".nomodel", "")
	index := time.Now().Add(-time.Hour)
	if err := os.Chtimes(filepath.Join(old, "index.json"), index, index); err != nil {
		t.Fatal(err)
	}
	dated := func(at time.Time) {
		t.Helper()
		for _, name := range []string{key + ".rig", none + ".nomodel"} {
			if err := os.Chtimes(filepath.Join(old, name), at, at); err != nil {
				t.Fatal(err)
			}
		}
	}
	read := func() (rigRead, noneRead bool) {
		_, rigRead, _ = firstperson.WeaponModelRigFile(root.Dir(), key)
		_, noneRead, _ = firstperson.WeaponModelRigFile(root.Dir(), none)
		return
	}
	dated(index.Add(-time.Minute))
	if a, b := read(); a || b {
		t.Fatalf("notes older than the library index read: rig %v, no-model %v", a, b)
	}
	dated(index.Add(time.Minute))
	if a, b := read(); !a || !b {
		t.Fatalf("notes written after the library index not read: rig %v, no-model %v", a, b)
	}
	h := newTestHandlers(root, nil)
	if rec := get(t, h, "/api/first-person/"+key+".glb", nil); rec.Code != http.StatusOK || rec.Body.String() != "old" {
		t.Fatalf("rig from the old folder: %d %q", rec.Code, rec.Body.String())
	}
	oldLibrary(t, root.Dir(), firstperson.LibraryName, "", firstperson.SchemaFirstPerson+1)
	dated(time.Now().Add(time.Hour))
	if a, b := read(); a || b {
		t.Fatalf("notes beside another revision's library read: rig %v, no-model %v", a, b)
	}
	oldLibrary(t, root.Dir(), firstperson.LibraryName, "", firstperson.SchemaFirstPerson)
	if rec := get(t, h, "/api/first-person/"+rig, nil); rec.Code != http.StatusOK || rec.Body.String() != "old" {
		t.Fatalf("library rig from the old folder: %d %q", rec.Code, rec.Body.String())
	}
	const built = "rig-aaaaaaaaaaaaaaaa.glb"
	write(own, built, "new")
	write(own, key+".rig", built)
	if rec := get(t, h, "/api/first-person/"+key+".glb", nil); rec.Code != http.StatusOK || rec.Body.String() != "new" {
		t.Fatalf("rig built under the revision: %d %q", rec.Code, rec.Body.String())
	}
}

// TestBuildLockKeyCarriesTheRevision — the setup and the full build of a library take one lock, and
// another revision's build of it does not wait for them.
func TestBuildLockKeyCarriesTheRevision(t *testing.T) {
	for _, l := range revisionLibraries {
		key := buildLockKey(l.module)
		if want := l.old + "-r" + itoa(coatingLibrarySchema(l.module)); key != want {
			t.Errorf("%s locks %q, want %q", l.module, key, want)
		}
		if full := buildLockKey(l.full); full != key {
			t.Errorf("%s locks %q, its setup build %q", l.full, full, key)
		}
		dir := t.TempDir()
		release, _, err := buildlock.Acquire(context.Background(), dir, l.old+"-r1")
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		own, waited, err := buildlock.Acquire(ctx, dir, key)
		cancel()
		if err != nil || waited {
			t.Fatalf("%s waited for another revision's build (%v)", l.module, err)
		}
		own()
		release()
	}
	if got := buildLockKey(meshjobs.JobAnnouncer); got != "sounds-"+soundsRevision() {
		t.Errorf("the sound set locks %q", got)
	}
	if got := buildLockKey("sgh_interlock@high"); got != "sgh_interlock@high" {
		t.Errorf("a map's lock key changed: %q", got)
	}
}

// writeSoundSet writes every sound manifest into dir at this build's version, the first off by
// `off`, and one take.
func writeSoundSet(t *testing.T, dir, take string, off int) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for i, m := range soundManifests {
		version := m.version
		if i == 0 {
			version += off
		}
		if err := os.WriteFile(filepath.Join(dir, m.name), []byte(`{"version":`+itoa(version)+`}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "take_01.ogg"), []byte(take), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestSoundSetReadsOnlyItsOwnRevision — the old sound folder serves while every manifest in it has
// this build's version exactly; one that differs, either way, makes the set absent. A set under the
// revision is read once all its manifests are there.
func TestSoundSetReadsOnlyItsOwnRevision(t *testing.T) {
	data := t.TempDir()
	old, own := soundsRoot(data), soundsBuildDir(data)
	if own == old || soundsDir(data) != own {
		t.Fatalf("nothing extracted: reads %s, builds into %s", soundsDir(data), own)
	}
	for _, off := range []int{-1, 1} {
		writeSoundSet(t, old, "old", off)
		if announcerReady(data) || soundsDir(data) != own {
			t.Errorf("a manifest off by %d: ready %v, reads %s", off, announcerReady(data), soundsDir(data))
		}
	}
	writeSoundSet(t, old, "old", 0)
	if !announcerReady(data) || soundsDir(data) != old {
		t.Fatalf("old set at this revision: ready %v, reads %s", announcerReady(data), soundsDir(data))
	}
	if err := os.MkdirAll(own, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(own, soundManifests[0].name), []byte(`{"version":`+itoa(soundManifests[0].version)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if soundsDir(data) != old {
		t.Fatal("a half extracted set is read")
	}
	writeSoundSet(t, own, "own", 0)
	if !announcerReady(data) || soundsDir(data) != own {
		t.Fatalf("own set: ready %v, reads %s", announcerReady(data), soundsDir(data))
	}
}

// TestImportedSoundWins — a user's own file is served over the extracted one of the same name.
func TestImportedSoundWins(t *testing.T) {
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	writeSoundSet(t, soundsBuildDir(root.Dir()), "extracted", 0)
	if rec := get(t, h, soundRoute+"take_01.ogg", nil); rec.Body.String() != "extracted" {
		t.Fatalf("extracted take: %d %q", rec.Code, rec.Body.String())
	}
	if err := os.MkdirAll(importedSoundsDir(root.Dir()), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(importedSoundsDir(root.Dir()), "take_01.ogg"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	if rec := get(t, h, soundRoute+"take_01.ogg", nil); rec.Body.String() != "mine" {
		t.Fatalf("imported take: %d %q", rec.Code, rec.Body.String())
	}
}

// TestLibraryBuildReason — the work-redone list names the real reason: never built at this revision,
// the coatings export changed (set aside, or the old folder's), or only the ranked weapons built.
func TestLibraryBuildReason(t *testing.T) {
	t.Setenv(spartanpieces.EkurEnv, "")
	for _, l := range revisionLibraries {
		key, cur := buildLockKey(l.module), coatingLibrarySchema(l.module)
		absent, coatings, ranked := "no complete "+key+" in this data folder", key+" was built from another coatings export", key+" holds the ranked weapons only"
		check := func(root *store.Root, module, want string) {
			t.Helper()
			if _, got := queuedBuildReason(root, module, false); got != want {
				t.Errorf("%s: %q, want %q", module, got, want)
			}
		}
		root := libraryRoot(t)
		check(root, l.module, absent)
		oldLibrary(t, root.Dir(), l.old, "", cur+2)
		check(root, l.module, absent)
		check(root, l.full, absent)
		if l.full != l.module {
			libraryIndex(t, root.Dir(), l.module, itoa(cur), true)
			check(root, l.full, ranked)
		}

		root = libraryRoot(t)
		ekurFixtureCmd(t, filepath.Join(root.Dir(), "ekur"))
		writeCoatingLibraryIndex(t, root.Dir(), l.module, "00000000")
		check(root, l.module, coatings)
		moveCoatingLibraryAsideIfStale(root.Dir(), l.module)
		check(root, l.module, coatings)

		root = libraryRoot(t)
		ekurFixtureCmd(t, filepath.Join(root.Dir(), "ekur"))
		oldLibrary(t, root.Dir(), l.old, "00000000", cur)
		check(root, l.module, coatings)
	}
}

// TestAbsentRevisionLeavesTheWeaponModels — a build whose revision was never built, beside another
// build's library, takes no weapon models aside: only a changed coatings export does.
func TestAbsentRevisionLeavesTheWeaponModels(t *testing.T) {
	t.Setenv(spartanpieces.EkurEnv, "")
	data := t.TempDir()
	ekurFixtureCmd(t, filepath.Join(data, "ekur"))
	models := weapons.WeaponModelDir(data)
	if err := os.MkdirAll(models, 0o755); err != nil {
		t.Fatal(err)
	}
	moveCoatingLibraryAsideIfStale(data, meshjobs.JobWeapons)
	oldLibrary(t, data, weapons.LibraryName, "00000000", weapons.SchemaCurrent+2)
	moveCoatingLibraryAsideIfStale(data, meshjobs.JobWeapons)
	if _, err := os.Stat(models); err != nil {
		t.Fatalf("weapon models moved: %v", err)
	}
}
