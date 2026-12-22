// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_sounds.go — the replay sound route.
//
// The viewer addresses /static/sounds/halo_infinite/<stem>.ogg, and the announcer
// extraction's manifest /static/sounds/halo_infinite/announcer.json and takes
// (announcer_<line>_<nn>.ogg, data directory only). The app ships NO sound files
// of its own: every .ogg the route serves came from the user's own game install,
// extracted into the data directory. A request for a stem that was never
// extracted, or a name that would escape the folder, is a quiet 404.

import (
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/ambience"
	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/audiomix"
	"github.com/llampwall/infinite-theater-3d/internal/endmatchvoice"
	"github.com/llampwall/infinite-theater-3d/internal/eventsounds"
	"github.com/llampwall/infinite-theater-3d/internal/footstepsounds"
	"github.com/llampwall/infinite-theater-3d/internal/librev"
	"github.com/llampwall/infinite-theater-3d/internal/reloadsounds"
	"github.com/llampwall/infinite-theater-3d/internal/uisounds"
	"github.com/llampwall/infinite-theater-3d/internal/vehiclesounds"
)

// soundsRoot is the replay sound folder below the data directory: each revision of the extracted set
// in its own folder, the user's own files in importedSoundsDir, and, from before the revisions, a
// set in soundsRoot itself.
func soundsRoot(dataDir string) string {
	return filepath.Join(dataDir, "assets", "sounds", "halo_infinite")
}

// soundManifests are the extractions that make up the sound set, one manifest each. The set is one
// library, because one job extracts all of it into one folder.
var soundManifests = []struct {
	name    string
	version int
}{
	{announcer.ManifestName, announcer.ManifestVersion},
	{reloadsounds.ManifestName, reloadsounds.ManifestVersion},
	{footstepsounds.ManifestName, footstepsounds.ManifestVersion},
	{uisounds.ManifestName, uisounds.ManifestVersion},
	{ambience.ManifestName, ambience.ManifestVersion},
	{eventsounds.ManifestName, eventsounds.ManifestVersion},
	{endmatchvoice.ManifestName, endmatchvoice.ManifestVersion},
	{vehiclesounds.ManifestName, vehiclesounds.ManifestVersion},
	{audiomix.ManifestName, audiomix.ManifestVersion},
}

// soundsRevision names the set this build extracts: every extraction's version, in order.
func soundsRevision() string {
	parts := make([]string, len(soundManifests))
	for i, m := range soundManifests {
		parts[i] = strconv.Itoa(m.version)
	}
	return "r" + strings.Join(parts, "-")
}

// soundsBuildDir is the folder this build extracts the sound set into: the only one it writes.
func soundsBuildDir(dataDir string) string {
	return filepath.Join(soundsRoot(dataDir), soundsRevision())
}

// soundsDir is the folder this build reads the sound set from: its own once complete, else the old
// folder (soundsRoot) when every manifest there has this build's version exactly, else its own.
func soundsDir(dataDir string) string {
	own, old := soundsBuildDir(dataDir), soundsRoot(dataDir)
	if !soundSetComplete(own) && soundSetComplete(old) {
		return old
	}
	return own
}

func soundSetComplete(dir string) bool {
	for _, m := range soundManifests {
		if n, ok := librev.Number(filepath.Join(dir, m.name), "version"); !ok || n != m.version {
			return false
		}
	}
	return true
}

// importedSoundsDir holds the files a user put in place of extracted ones (import-sounds). They
// belong to no revision, so they lie outside all of them and survive a new extraction.
func importedSoundsDir(dataDir string) string {
	return filepath.Join(soundsRoot(dataDir), "imported")
}

// soundPath is the file the sound route serves for name: the user's own .ogg first, then the set's.
func soundPath(dataDir, name string) (string, bool) {
	if !soundManifest(name) {
		if full, ok := joinInside(importedSoundsDir(dataDir), name); ok {
			if info, err := os.Stat(full); err == nil && !info.IsDir() {
				return full, true
			}
		}
	}
	return joinInside(soundsDir(dataDir), name)
}

// soundFile is a file name the sound route may serve: an .ogg file (the sound
// set, an announcer, reload or ambience take), or the announcer.json, reloads.json
// and ambience.json manifests of the extractions (written by build-sounds or the announcer job into
// the data directory only). A name that passes this check but is in neither the
// data directory nor the built-in set still gets a 404, and a name that would
// escape the folder is refused by joinInside.
func soundFile(name string) bool {
	return strings.HasSuffix(name, ".ogg") || soundManifest(name)
}

// soundManifest says whether name is one of the extractions' manifests.
func soundManifest(name string) bool {
	return name == announcer.ManifestName || name == reloadsounds.ManifestName || name == footstepsounds.ManifestName || name == ambience.ManifestName || name == eventsounds.ManifestName || name == endmatchvoice.ManifestName || name == vehiclesounds.ManifestName || name == audiomix.ManifestName
}

// soundContentType is the media type of a sound route file.
func soundContentType(name string) string {
	if soundManifest(name) {
		return "application/json"
	}
	return "audio/ogg"
}

// handleSoundFile answers GET /static/sounds/halo_infinite/{file} with the
// sound, range-capable via http.ServeContent: the file in the data directory
// when it exists (extracted from the user's own game install). A name not in
// the data directory, a name that is not an .ogg, or a name that would escape
// the set's folder is a 404. Nothing is imported or enqueued here.
func (h serverHandlers) handleSoundFile(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	if !soundFile(name) {
		http.NotFound(w, r)
		return
	}
	full, ok := soundPath(h.root.Dir(), name)
	if !ok {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(full)
	if err != nil {
		if !os.IsNotExist(err) {
			slog.Error("open sound", "err", err, "file", name)
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", soundContentType(name))
	http.ServeContent(w, r, name, time.Time{}, f)
}
