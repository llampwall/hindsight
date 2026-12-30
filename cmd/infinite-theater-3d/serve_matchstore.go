// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_matchstore.go — the Match storage panel's routes (File, Match storage; the home menu's
// Match storage row): where the match store is, how many matches and how much they take (from
// the match index, never a walk), the free space on its drive, and changing it.
//
// A change takes effect by restarting the app (the store is opened once at start and every
// route, build and cache holds it): the new folder is saved in <data>\settings.json, then the
// app starts a new copy of itself with the same arguments plus --restart (which waits for this
// copy to let go of the data folder) and closes. The order of precedence stays the --matches
// flag, then IT3D_MATCHES_DIR, then the saved folder, then <data>\matches; with the flag or the
// variable set the panel shows the folder as fixed and changes nothing.
//
// A move keeps the originals until the user confirms: each moved match's original is set aside
// in the old store's holding folder (<old store>\.moved, store.MoveMatches), and the move's end
// writes <data>\held-originals.json naming the old store with the held count and bytes, so the
// panel still reports them after the restart ("originalsHeld", while that folder holds
// anything) and offers to remove them once the user has checked the new folder.
//
//	GET  /api/match-store                   the panel's state
//	POST /api/match-store/retry             check an unavailable saved folder again
//	POST /api/match-store/pick              the native folder picker; answers what the folder is
//	POST /api/match-store/use               {path}: use that folder (an existing store or an empty folder) and restart
//	POST /api/match-store/move              {path}: move the matches into that folder, then restart
//	POST /api/match-store/move/cancel       stop the move between matches
//	POST /api/match-store/restart           restart now (after a move that kept some matches back)
//	POST /api/match-store/remove-originals  delete the originals a move held in <old store>\.moved

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// Folder kinds a pick answers.
const (
	folderEmpty   = "empty"   // nothing in it: a new store, or the target of a move
	folderStore   = "store"   // holds match folders or a match index: use it as it is
	folderOther   = "other"   // holds other files: refused, never mixed into a store
	folderCurrent = "current" // the folder the app uses now
	folderNested  = "nested"  // inside the current store, or holding it
)

// matchStoreMove is the state of a move: idle, running, done, failed or cancelled.
type matchStoreMove struct {
	State    string             `json:"state"`
	Target   string             `json:"target,omitempty"`
	Progress store.MoveProgress `json:"progress"`
	Error    string             `json:"error,omitempty"`
}

// matchStoreState is the panel's server side, shared by pointer across the handler copies.
type matchStoreState struct {
	mu      sync.Mutex
	dataDir string
	loc     store.MatchesLocation
	move    matchStoreMove
	cancel  context.CancelFunc
	// restarting: a restart was started; nothing more is changed.
	restarting bool
}

func newMatchStoreState(dataDir string, loc store.MatchesLocation) *matchStoreState {
	return &matchStoreState{dataDir: dataDir, loc: loc, move: matchStoreMove{State: "idle"}}
}

// moving says whether a move is running or finished and waiting for the restart: fetches are
// refused then, so nothing is written into a store while its matches are carried out of it.
func (s *matchStoreState) moving() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.move.State == "running" || s.move.State == "done" || s.restarting
}

// restartApp starts a new copy of the app with its arguments and closes this one (a variable
// so tests do not restart the test binary).
var restartApp = restartSelf

// appWindowClose closes the app window the way its X does (set by the window; nil in browser
// mode). appQuit stops a server without a window (set by runServe).
var (
	appWindowClose func()
	appQuit        func()
)

// restartSelf starts this executable again with this launch's arguments (less --match, plus
// --restart) and closes this copy. The new copy waits for this one to let go of the data
// folder before it opens anything.
func restartSelf() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, restartArgs(os.Args[1:])...) //nolint:gosec // this executable
	restartChildAttr(cmd)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start the new copy: %w", err)
	}
	_ = cmd.Process.Release()
	closeAppSoon()
	return nil
}

// closeAppSoon closes this copy shortly, after the current answer has reached the page: the
// window the way its X does, or the server without a window.
func closeAppSoon() {
	go func() {
		// Let the answer reach the page before the window closes.
		time.Sleep(300 * time.Millisecond)
		if appWindowClose != nil {
			appWindowClose()
		} else if appQuit != nil {
			appQuit()
		}
	}()
}

// restartArgs is this launch's arguments for the new copy: the same flags and command, less
// --match (the new copy opens on the home screen) and any earlier --restart, plus --restart.
// No arguments is the double-click form (serve --open).
func restartArgs(args []string) []string {
	if len(args) == 0 {
		return []string{"--open", "--restart"}
	}
	out := make([]string, 0, len(args)+1)
	for i := 0; i < len(args); i++ {
		a := args[i]
		name := strings.TrimLeft(a, "-")
		switch {
		case a == "--restart" || a == "-restart":
			continue
		case (name == "match") && strings.HasPrefix(a, "-"):
			i++ // its value
			continue
		case strings.HasPrefix(a, "-") && strings.HasPrefix(name, "match="):
			continue
		}
		out = append(out, a)
	}
	return append(out, "--restart")
}

// classifyFolder says what a picked folder is for the store: empty, an existing store (match
// folders or a match index), or a folder holding other things.
func classifyFolder(dir string) (kind string, matches int, err error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", 0, err
	}
	index, other := false, false
	for _, e := range entries {
		// A move's own files (its marker, a partial copy, the originals an earlier move held) and
		// the store lock do not make a folder "other".
		if e.Name() == moveMarkerName || e.Name() == store.StoreLockName || strings.HasPrefix(e.Name(), ".moving-") || e.Name() == store.HeldDirName {
			continue
		}
		other = true
		if e.IsDir() && store.MatchIDValid(e.Name()) {
			matches++
		}
		if e.Name() == store.IndexFileName {
			index = true
		}
	}
	if matches > 0 || index {
		return folderStore, matches, nil
	}
	if !other {
		return folderEmpty, 0, nil
	}
	return folderOther, 0, nil
}

// moveMarkerName is the file a move writes in its target folder first, naming the store it
// empties: a move stopped by a power loss, a crash or the app closing is still found after the
// restart (the panel's Resume), when the in-memory move state is gone. Removed when the move
// ends done.
const moveMarkerName = ".match-store-move.json"

type moveMarker struct {
	From string `json:"from"`
}

// movedFrom is the store a stopped move into dir was emptying ("" with no readable marker).
func movedFrom(dir string) string {
	raw, err := os.ReadFile(filepath.Join(dir, moveMarkerName)) //nolint:gosec // picked folder
	if err != nil {
		return ""
	}
	var m moveMarker
	if json.Unmarshal(raw, &m) != nil {
		return ""
	}
	return m.From
}

// matchStorePick is what the panel learns about a folder.
type matchStorePick struct {
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	Matches int    `json:"matches"`
	// Resume: the folder is the target of a move that stopped; moving into it again finishes it.
	Resume bool `json:"resume,omitempty"`
}

// inspect classifies a folder against the current store.
func (s *matchStoreState) inspect(path string) (matchStorePick, error) {
	p := matchStorePick{Path: filepath.Clean(path)}
	if !filepath.IsAbs(p.Path) {
		return p, fmt.Errorf("choose a full folder path")
	}
	info, err := os.Stat(p.Path)
	if err != nil || !info.IsDir() {
		return p, fmt.Errorf("%s is not a folder that exists", p.Path)
	}
	if why := store.DestinationProblem(p.Path, s.dataDir); why != "" {
		return p, errors.New(why)
	}
	s.mu.Lock()
	cur, last := s.loc.Dir, s.move
	s.mu.Unlock()
	switch {
	case strings.EqualFold(filepath.Clean(cur), p.Path):
		p.Kind = folderCurrent
		return p, nil
	case store.FoldersNested(cur, p.Path):
		p.Kind = folderNested
		return p, nil
	}
	kind, n, err := classifyFolder(p.Path)
	if err != nil {
		return p, err
	}
	p.Kind, p.Matches = kind, n
	p.Resume = (last.State == "failed" || last.State == "cancelled") && strings.EqualFold(last.Target, p.Path)
	if from := movedFrom(p.Path); from != "" && strings.EqualFold(filepath.Clean(from), filepath.Clean(cur)) {
		p.Resume = true // a move from this store that stopped before the app restarted
	}
	return p, nil
}

// saveLocation saves dir as the match store (the default folder is saved as no setting).
func (s *matchStoreState) saveLocation(dir string) error {
	saved := dir
	if strings.EqualFold(filepath.Clean(dir), filepath.Clean(store.DefaultMatchesDir(s.dataDir))) {
		saved = ""
	}
	return store.WriteSettings(s.dataDir, store.Settings{MatchesDir: saved})
}

// beginRestart marks the restart and runs it; false when one is already under way.
func (s *matchStoreState) beginRestart() error {
	s.mu.Lock()
	if s.restarting {
		s.mu.Unlock()
		return nil
	}
	s.restarting = true
	s.mu.Unlock()
	if err := restartApp(); err != nil {
		s.mu.Lock()
		s.restarting = false
		s.mu.Unlock()
		return err
	}
	return nil
}

// handleMatchStore answers the panel's state.
func (h serverHandlers) handleMatchStore(w http.ResponseWriter, _ *http.Request) {
	s := h.matchStore
	s.mu.Lock()
	loc, move, restarting := s.loc, s.move, s.restarting
	s.mu.Unlock()
	out := map[string]any{
		"dir":             loc.Dir,
		"source":          loc.Source,
		"fixed":           loc.Fixed(),
		"available":       h.root.Available(),
		"defaultDir":      store.DefaultMatchesDir(s.dataDir),
		"pickerAvailable": folderPickerAvailable && !h.readOnly,
		"move":            move,
		"restarting":      restarting,
	}
	switch loc.Source {
	case store.SourceFlag:
		out["fixedBy"] = "--matches"
	case store.SourceEnv:
		out["fixedBy"] = store.MatchesDirEnv
	}
	// The store is read-only here while another install holds it (internal/store/storelock.go).
	if by := h.root.LockedBy(); by != nil {
		out["storeLockedBy"] = map[string]any{
			"pid": by.PID, "exe": by.Exe, "dataDir": by.DataDir, "since": by.Since, "reason": by.Reason(),
		}
	}
	if free, ok := diskFreeBytes(loc.Dir); ok {
		out["freeBytes"] = free
	}
	if held, ok := s.heldOriginals(); ok {
		out["originalsHeld"] = held
	}
	if out["available"] == true {
		count, bytes, progress := h.root.IndexSummary()
		if progress.Running {
			out["indexing"] = progress
		} else {
			out["matches"], out["bytes"] = count, bytes
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// heldOriginals is the recorded originals a move set aside, while the old store's holding
// folder still holds anything (one folder listing, never a walk).
// currentDir is the match store folder this app uses now.
func (s *matchStoreState) currentDir() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loc.Dir
}

func (s *matchStoreState) heldOriginals() (store.HeldRecord, bool) {
	rec, ok := store.ReadHeldRecord(s.dataDir)
	if !ok {
		return rec, false
	}
	entries, err := os.ReadDir(filepath.Join(rec.Dir, store.HeldDirName))
	if err != nil || len(entries) == 0 {
		return rec, false
	}
	return rec, true
}

// handleMatchStoreRemoveOriginals deletes the originals a move held in the recorded old
// store's holding folder (store.RemoveHeldOriginals: nothing outside it, no folder holding a
// link), then clears the record once nothing is left. Refused while a move runs.
func (h serverHandlers) handleMatchStoreRemoveOriginals(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	s := h.matchStore
	s.mu.Lock()
	busy := s.move.State == "running" || s.restarting
	s.mu.Unlock()
	if busy {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "A move is running."})
		return
	}
	rec, ok := store.ReadHeldRecord(s.dataDir)
	if !ok {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "No original copies are held."})
		return
	}
	// A match whose only copy is held here is kept (serve_saved.go).
	res, err := store.RemoveHeldOriginalsKeeping(rec.Dir, h.keepsLastCopy(filepath.Join(rec.Dir, store.HeldDirName)))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	slog.Info("removed the held originals", "dir", rec.Dir, "removed", res.Removed, "bytes", res.Bytes, "left", len(res.Left))
	if len(res.Left) == 0 {
		if err := store.ClearHeldRecord(s.dataDir); err != nil {
			slog.Warn("clear the held originals record", "err", err)
		}
	} else if n, b, err := store.HeldOriginals(rec.Dir); err == nil {
		_ = store.WriteHeldRecord(s.dataDir, store.HeldRecord{Dir: rec.Dir, Matches: n, Bytes: b})
	}
	writeJSON(w, http.StatusOK, res)
}

// matchStoreRefusal answers 409 with the reason when the store cannot be changed now.
func (h serverHandlers) matchStoreRefusal(w http.ResponseWriter, r *http.Request) bool {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return true
	}
	// Another install holds the store: this copy neither moves its matches nor switches it.
	if by := h.root.LockedBy(); by != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": by.Reason()})
		return true
	}
	// Another current copy shares the store (a second build variant): moving or switching it
	// under that copy would split it, so this copy must be alone.
	if !h.root.SoleHolder() {
		writeJSON(w, http.StatusConflict, map[string]string{"error": store.ErrStoreShared.Error()})
		return true
	}
	s := h.matchStore
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.loc.Fixed():
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The match store is set outside the app and cannot be changed here."})
	case s.restarting:
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Hindsight is restarting."})
	case s.move.State == "running":
		writeJSON(w, http.StatusConflict, map[string]string{"error": "A move is running."})
	default:
		return false
	}
	return true
}

func (h serverHandlers) handleMatchStoreRetry(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"available": h.root.Available()})
}

// pickFolder is the native picker (a variable so tests answer for it).
var pickFolder = pickFolderNative

func (h serverHandlers) handleMatchStorePick(w http.ResponseWriter, r *http.Request) {
	if h.matchStoreRefusal(w, r) {
		return
	}
	s := h.matchStore
	s.mu.Lock()
	initial := s.loc.Dir
	s.mu.Unlock()
	if _, err := os.Stat(initial); err != nil {
		initial = ""
	}
	path, ok, err := pickFolder("Choose the folder for your matches", initial)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if !ok {
		writeJSON(w, http.StatusOK, map[string]bool{"cancelled": true})
		return
	}
	p, err := s.inspect(path)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// readPathBody reads {"path": "..."} and inspects it.
func (h serverHandlers) readPathBody(w http.ResponseWriter, r *http.Request) (matchStorePick, bool) {
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&body); err != nil || body.Path == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a folder path is required"})
		return matchStorePick{}, false
	}
	p, err := h.matchStore.inspect(body.Path)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return p, false
	}
	return p, true
}

func (h serverHandlers) handleMatchStoreUse(w http.ResponseWriter, r *http.Request) {
	if h.matchStoreRefusal(w, r) {
		return
	}
	p, ok := h.readPathBody(w, r)
	if !ok {
		return
	}
	if p.Kind != folderEmpty && p.Kind != folderStore {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": pickRefusal(p)})
		return
	}
	s := h.matchStore
	if err := s.saveLocation(p.Path); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "save the setting: " + err.Error()})
		return
	}
	slog.Info("match store changed in the app", "to", p.Path)
	if err := s.beginRestart(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "The folder is saved, but the restart failed (" + err.Error() + "). Close and open Hindsight to use it."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"restarting": true})
}

// pickRefusal says why a folder cannot be used.
func pickRefusal(p matchStorePick) string {
	switch p.Kind {
	case folderCurrent:
		return "That is the folder the app uses now."
	case folderNested:
		return "That folder is inside the current match folder, or holds it. Choose a folder elsewhere."
	case folderOther:
		return "That folder has other files in it. Choose an empty folder or an existing match folder."
	case folderStore:
		return "That folder already holds matches. Use it as it is, or choose an empty folder to move into."
	}
	return "That folder cannot be used."
}

// fetchesActive says whether a fetch is queued or running.
func (h serverHandlers) fetchesActive() bool {
	j := h.remote
	if j == nil {
		return false
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if len(j.queue) > 0 {
		return true
	}
	for _, s := range j.states {
		if s.State == "queued" || s.State == "downloading" || s.State == "building" {
			return true
		}
	}
	return false
}

// moveRestartDelay is how long a finished move shows its result before the restart.
var moveRestartDelay = 3 * time.Second

func (h serverHandlers) handleMatchStoreMove(w http.ResponseWriter, r *http.Request) {
	if h.matchStoreRefusal(w, r) {
		return
	}
	if !h.root.Available() {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "The current match folder is not available, so there is nothing to move."})
		return
	}
	if h.fetchesActive() {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "A match is being fetched. Move the matches once it is done."})
		return
	}
	// One held set at a time: a move from this store while an earlier move's originals are still held
	// in another folder would replace their record, and the panel would stop showing them. A resumed
	// move from the same store (its record names this store) goes on.
	if held, ok := h.matchStore.heldOriginals(); ok && !strings.EqualFold(filepath.Clean(held.Dir), filepath.Clean(h.matchStore.currentDir())) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": fmt.Sprintf("The original copies of the last move are still in %s. Remove them (or keep them by hand) before moving again.", held.Dir)})
		return
	}
	p, ok := h.readPathBody(w, r)
	if !ok {
		return
	}
	if p.Kind != folderEmpty && !(p.Kind == folderStore && p.Resume) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": pickRefusal(p)})
		return
	}
	s := h.matchStore
	s.mu.Lock()
	from := s.loc.Dir
	s.mu.Unlock()
	marker, _ := json.Marshal(moveMarker{From: from})
	if err := os.WriteFile(filepath.Join(p.Path, moveMarkerName), marker, 0o644); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "cannot write in that folder: " + err.Error()})
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	s.move = matchStoreMove{State: "running", Target: p.Path}
	s.cancel = cancel
	s.mu.Unlock()
	slog.Info("moving the match store", "from", from, "to", p.Path)
	go func() {
		defer cancel()
		prog, err := store.MoveMatches(ctx, from, p.Path, func(m store.MoveProgress) {
			s.mu.Lock()
			s.move.Progress = m
			s.mu.Unlock()
		})
		if prog.HeldMatches > 0 {
			// Record what the old store holds (this move's originals and any an earlier, stopped
			// move set aside), so the panel offers to remove them after the restart.
			rec := store.HeldRecord{Dir: from, Matches: prog.HeldMatches, Bytes: prog.HeldBytes}
			if n, b, herr := store.HeldOriginals(from); herr == nil && n > 0 {
				rec.Matches, rec.Bytes = n, b
			}
			if werr := store.WriteHeldRecord(s.dataDir, rec); werr != nil {
				slog.Warn("record the held originals", "dir", from, "err", werr)
			}
		}
		if err == nil {
			err = s.saveLocation(p.Path)
			if err != nil {
				err = fmt.Errorf("the matches were moved, but the setting was not saved: %w", err)
			} else {
				_ = os.Remove(filepath.Join(p.Path, moveMarkerName))
			}
		}
		s.mu.Lock()
		s.move.Progress = prog
		s.cancel = nil
		switch {
		case err == nil:
			s.move.State = "done"
		case errors.Is(err, store.ErrMoveCancelled):
			s.move.State = "cancelled"
		default:
			s.move.State, s.move.Error = "failed", err.Error()
		}
		state, kept := s.move.State, len(prog.Kept)
		s.mu.Unlock()
		slog.Info("match store move ended", "state", state, "done", prog.Done, "total", prog.Total, "kept", kept, "err", err)
		if state == "done" && kept == 0 {
			time.AfterFunc(moveRestartDelay, func() {
				if err := s.beginRestart(); err != nil {
					slog.Warn("restart after the move failed", "err", err)
				}
			})
		}
	}()
	writeJSON(w, http.StatusAccepted, map[string]bool{"started": true})
}

func (h serverHandlers) handleMatchStoreMoveCancel(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	s := h.matchStore
	s.mu.Lock()
	cancel := s.cancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	writeJSON(w, http.StatusOK, map[string]bool{"cancelling": cancel != nil})
}

func (h serverHandlers) handleMatchStoreRestart(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	s := h.matchStore
	s.mu.Lock()
	done := s.move.State == "done"
	s.mu.Unlock()
	if !done {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Nothing is waiting for a restart."})
		return
	}
	if err := s.beginRestart(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"restarting": true})
}

// parentDir is the folder holding dir (dir itself at a root).
func parentDir(dir string) string { return filepath.Dir(dir) }
