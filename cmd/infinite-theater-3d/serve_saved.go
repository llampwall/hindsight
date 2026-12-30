// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// serve_saved.go — the Saved matches list (the match library's star and its Saved tab):
//
//	GET    /api/saved       the saved matches, newest saved first
//	PUT    /api/saved/{id}  saves a match (the body is the row's summary; saving again refreshes it)
//	DELETE /api/saved/{id}  unsaves it
//
// The list is one small JSON file in the data folder (<data>\saved.json), written atomically,
// so it survives a reinstall and a moved match store. Each entry keeps enough of the row
// (map, mode, play time, score) to list a saved match that is no longer in the online history
// page. Saving does not fetch the film itself: the library starts the usual fetch
// (POST /api/matches/{id}/fetch) for a saved match that is not stored.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// savedFileName is the list's file in the data folder.
const savedFileName = "saved.json"

// savedMatch is one saved match: its id, when it was saved, and the row's summary.
type savedMatch struct {
	MatchID      string `json:"matchId"`
	SavedAt      string `json:"savedAt"`
	Map          string `json:"map,omitempty"`
	Mode         string `json:"mode,omitempty"`
	ModeName     string `json:"modeName,omitempty"`
	ModeCategory string `json:"modeCategory,omitempty"`
	Time         string `json:"time,omitempty"`
	MapImageURL  string `json:"mapImageUrl,omitempty"`
	MapAssetID   string `json:"mapAssetId,omitempty"`
	Score        string `json:"score,omitempty"`
	Result       string `json:"result,omitempty"`
}

// savedFile is the file's shape.
type savedFile struct {
	Version int          `json:"version"`
	Matches []savedMatch `json:"matches"`
}

// savedList guards the file: one writer at a time, every write a whole new file.
type savedList struct {
	mu   sync.Mutex
	path string
}

func newSavedList(dataDir string) *savedList {
	return &savedList{path: filepath.Join(dataDir, savedFileName)}
}

// read answers the entries; a missing file is an empty list. A file that does not parse is an
// error, so a write never replaces a list it could not read.
func (s *savedList) read() ([]savedMatch, error) {
	raw, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return []savedMatch{}, nil
	}
	if err != nil {
		return nil, err
	}
	var f savedFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, fmt.Errorf("%s does not parse: %w", s.path, err)
	}
	if f.Matches == nil {
		f.Matches = []savedMatch{}
	}
	return f.Matches, nil
}

func (s *savedList) write(list []savedMatch) error {
	raw, err := json.MarshalIndent(savedFile{Version: 1, Matches: list}, "", "  ")
	if err != nil {
		return err
	}
	return store.WriteFileOwn(s.path, append(raw, '\n'))
}

// List answers the saved matches, newest saved first.
func (s *savedList) List() ([]savedMatch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.read()
	if err != nil {
		return nil, err
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].SavedAt > list[j].SavedAt })
	return list, nil
}

// Put saves m (its SavedAt is set now for a new entry and kept for one already saved; the
// summary fields are refreshed, an empty one keeping the stored value).
func (s *savedList) Put(m savedMatch, now time.Time) (savedMatch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.read()
	if err != nil {
		return savedMatch{}, err
	}
	for i, old := range list {
		if old.MatchID != m.MatchID {
			continue
		}
		list[i] = mergeSaved(old, m)
		return list[i], s.write(list)
	}
	m.SavedAt = now.UTC().Format(time.RFC3339Nano)
	list = append(list, m)
	return m, s.write(list)
}

// Delete unsaves id; removed is false when it was not saved.
func (s *savedList) Delete(id string) (removed bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.read()
	if err != nil {
		return false, err
	}
	kept := list[:0]
	for _, m := range list {
		if m.MatchID == id {
			removed = true
			continue
		}
		kept = append(kept, m)
	}
	if !removed {
		return false, nil
	}
	return true, s.write(kept)
}

// mergeSaved refreshes old's summary from m, keeping old's SavedAt and any field m leaves empty.
func mergeSaved(old, m savedMatch) savedMatch {
	pick := func(a, b string) string {
		if b != "" {
			return b
		}
		return a
	}
	return savedMatch{
		MatchID:      old.MatchID,
		SavedAt:      old.SavedAt,
		Map:          pick(old.Map, m.Map),
		Mode:         pick(old.Mode, m.Mode),
		ModeName:     pick(old.ModeName, m.ModeName),
		ModeCategory: pick(old.ModeCategory, m.ModeCategory),
		Time:         pick(old.Time, m.Time),
		MapImageURL:  pick(old.MapImageURL, m.MapImageURL),
		MapAssetID:   pick(old.MapAssetID, m.MapAssetID),
		Score:        pick(old.Score, m.Score),
		Result:       pick(old.Result, m.Result),
	}
}

// savedOf answers the handler's list (a handler built without newServerHandlers reads the same
// file through its own guard).
func (h serverHandlers) savedOf() *savedList {
	if h.saved != nil {
		return h.saved
	}
	return newSavedList(h.root.Dir())
}

// handleSavedList answers GET /api/saved.
func (h serverHandlers) handleSavedList(w http.ResponseWriter, r *http.Request) {
	list, err := h.savedOf().List()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// savedBodyLimit bounds a PUT body (a row's summary is a few hundred bytes).
const savedBodyLimit = 16 << 10

// handleSavedPut answers PUT /api/saved/{id}: the body (optional) is the row's summary. A
// stored match's map name fills an empty summary.
func (h serverHandlers) handleSavedPut(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	var m savedMatch
	raw, err := io.ReadAll(io.LimitReader(r.Body, savedBodyLimit+1))
	if err != nil || len(raw) > savedBodyLimit {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "body too large or unreadable"})
		return
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &m); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "body is not a saved match summary"})
			return
		}
	}
	m.MatchID = id
	m.SavedAt = ""
	if m.Map == "" {
		if meta, err := h.root.MatchMeta(id); err == nil {
			m.Map = meta.MapName
			if m.MapAssetID == "" {
				m.MapAssetID = meta.MapAssetID
			}
		}
	}
	saved, err := h.savedOf().Put(m, time.Now())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// handleSavedDelete answers DELETE /api/saved/{id}: 200 when it was saved, 404 when not.
func (h serverHandlers) handleSavedDelete(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	removed, err := h.savedOf().Delete(id)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if !removed {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not saved"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"removed": id})
}

// keepsLastCopy is the keep rule of "Remove originals": a held original (a folder named by its match id) is
// kept when the current store does not hold the match, or holds it without the film the original has, so the
// removal never deletes the last copy of a match, a favorite or not. held is the folder of the originals.
func (h serverHandlers) keepsLastCopy(held string) func(name string) (bool, string) {
	return func(name string) (bool, string) {
		if !store.MatchIDValid(name) {
			return false, ""
		}
		if _, err := h.root.MatchMeta(name); err != nil {
			return true, "the only copy of this match"
		}
		if chunks, err := h.root.MatchChunksDir(name); err != nil || filesIn(chunks) < filesIn(filepath.Join(held, name, "chunks")) {
			return true, "the only copy of this match's film"
		}
		return false, ""
	}
}

// filesIn counts a folder's entries; 0 for one that is not there.
func filesIn(dir string) int {
	entries, _ := os.ReadDir(dir)
	return len(entries)
}
