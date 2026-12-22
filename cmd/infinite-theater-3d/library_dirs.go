// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// library_dirs.go — where each coating library is read and written, and the lock its builds share
// (the sound set's folders are serve_sounds.go's).
// A library lives under its own builder's revision (internal/librev), so two builds of the app on one
// data folder keep theirs side by side.

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// coatingLibraryDir is the folder this build reads a coating library from, and whether the module
// key is one.
func coatingLibraryDir(dataDir, module string) (string, bool) {
	switch module {
	case meshjobs.JobWeapons:
		return weapons.LibraryDir(dataDir), true
	case meshjobs.JobFirstPerson:
		return firstperson.LibraryDir(dataDir), true
	case meshjobs.JobSpartanPieces:
		return spartanpieces.LibraryDir(dataDir), true
	}
	return "", false
}

// coatingLibraryBuildDir is the folder this build writes a coating library into.
func coatingLibraryBuildDir(dataDir, module string) (string, bool) {
	switch module {
	case meshjobs.JobWeapons:
		return weapons.LibraryBuildDir(dataDir), true
	case meshjobs.JobFirstPerson:
		return firstperson.LibraryBuildDir(dataDir), true
	case meshjobs.JobSpartanPieces:
		return spartanpieces.LibraryBuildDir(dataDir), true
	}
	return "", false
}

// coatingLibraryPainted are the folders whose files carry a library's coatings, so they go stale
// with its Ekur export: the folder it is built into, and for the weapons the weapon models too.
// Never the old folder a library may still be read from: that one is not written.
func coatingLibraryPainted(dataDir, module string) []string {
	dir, ok := coatingLibraryBuildDir(dataDir, module)
	if !ok {
		return nil
	}
	if module == meshjobs.JobWeapons {
		return []string{dir, weapons.WeaponModelsRoot(dataDir)}
	}
	return []string{dir}
}

// buildLockKey is the cross-process lock a job takes: its own key, or for a library built under a
// revision the library and that number, which the setup build and the full build share (they write
// the same folder) and another revision's build does not wait for.
func buildLockKey(key string) string {
	module, _ := meshjobs.SplitQuality(key)
	switch module {
	case meshjobs.JobWeapons, meshjobs.JobWeaponsFull:
		return fmt.Sprintf("%s-r%d", weapons.LibraryName, weapons.SchemaCurrent)
	case meshjobs.JobFirstPerson, meshjobs.JobFirstPersonFull:
		return fmt.Sprintf("%s-r%d", firstperson.LibraryName, firstperson.SchemaFirstPerson)
	case meshjobs.JobSpartanPieces:
		return fmt.Sprintf("%s-r%d", spartanpieces.LibraryName, spartanpieces.SchemaPieces)
	case meshjobs.JobAnnouncer:
		return "sounds-" + soundsRevision()
	}
	return key
}

// missingLibrary says why a library kept under a revision has to be built: which one this build
// reads. Empty for every other job.
func missingLibrary(module string) string {
	switch module {
	case meshjobs.JobWeapons, meshjobs.JobWeaponsFull, meshjobs.JobFirstPerson, meshjobs.JobFirstPersonFull,
		meshjobs.JobSpartanPieces, meshjobs.JobAnnouncer:
		return "no complete " + buildLockKey(module) + " in this data folder"
	}
	return ""
}
