// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package store

// move.go — moving the match store's matches to another folder (the app's Match storage panel),
// one match at a time: copy the match folder into a temporary folder in the new store, check the
// copy against the original byte for byte (every copied file is closed, read back from disk and
// hashed against the original), put it in place with one rename, and only then take the
// original out of the old store: one rename on the same volume into the old store's holding
// folder, <from>\.moved\<id>. A move never deletes an original. The held originals stay there,
// out of the store's listing (the index and MatchFolders list only match-id folders at the top
// level), until the user has checked the new folder and asks for them to be removed
// (RemoveHeldOriginals, which removes nothing outside .moved and no folder holding a link). A
// failure or a cancel between matches leaves every match whole in one store or the other, never
// lost: the moved ones in the new store (their originals held aside), the rest in the old one.
// Nothing outside the two store folders is touched, and a folder holding a link (a symlink or a
// junction) is never copied or removed.
//
// The two stores are compared by file identity, not by path text, so the current store reached
// another way (a junction, a linked parent, \\?\, an 8.3 name, a subst drive, an administrative
// or mapped share) is refused before anything is read; a match already in the new store has its
// original set aside only when every file has the same bytes; anything that cannot be settled
// keeps the match in both places, listed in Kept.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// MoveProgress is a running move: matches done of total, bytes copied of bytes to copy, and
// bytes checked (read back from the new store and compared) of the same total.
type MoveProgress struct {
	Done          int    `json:"done"`
	Total         int    `json:"total"`
	BytesDone     int64  `json:"bytesDone"`
	BytesVerified int64  `json:"bytesVerified"`
	BytesTotal    int64  `json:"bytesTotal"`
	Phase         string `json:"phase,omitempty"` // "copying" or "checking", for the current match
	Current       string `json:"current,omitempty"`
	// Kept lists the matches left where they were, with why (already in the new store with
	// different files, or still in use when the original was to be taken out).
	Kept []string `json:"kept,omitempty"`
	// HeldMatches and HeldBytes are the originals this move set aside in the old store's
	// holding folder (HeldDirName), kept until the user removes them.
	HeldMatches int   `json:"heldMatches,omitempty"`
	HeldBytes   int64 `json:"heldBytes,omitempty"`
}

// HeldDirName is the holding folder inside the old store where a move sets each moved match's
// original aside. Its name is not a match id, so the store never lists it.
const HeldDirName = ".moved"

// ErrMoveCancelled is a move stopped between matches by its context.
var ErrMoveCancelled = errors.New("move cancelled")

// moveFile is one file of a match folder, by its path relative to the folder.
type moveFile struct {
	rel  string
	size int64
}

// matchFiles lists a match folder's files (relative paths, sizes), refusing any entry that is not
// a plain file or folder (a symlink, a junction or another reparse point is never followed).
func matchFiles(dir string) ([]moveFile, int64, error) {
	var files []moveFile
	var total int64
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&(fs.ModeSymlink|fs.ModeIrregular|fs.ModeDevice|fs.ModeNamedPipe|fs.ModeSocket) != 0 {
			return fmt.Errorf("%s is a link or a special file; the match is left where it is", path)
		}
		if d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%s is not a plain file; the match is left where it is", path)
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		files = append(files, moveFile{rel: rel, size: info.Size()})
		total += info.Size()
		return nil
	})
	sort.Slice(files, func(i, j int) bool { return files[i].rel < files[j].rel })
	return files, total, err
}

// sameFiles says whether two match folders hold the same files at the same sizes.
func sameFiles(a, b string) (bool, error) {
	fa, _, err := matchFiles(a)
	if err != nil {
		return false, err
	}
	fb, _, err := matchFiles(b)
	if err != nil {
		return false, err
	}
	if len(fa) != len(fb) {
		return false, nil
	}
	for i := range fa {
		if fa[i] != fb[i] {
			return false, nil
		}
	}
	return true, nil
}

// fileHash is the SHA-256 of a file's bytes, read from disk.
func fileHash(path string) ([32]byte, error) {
	var sum [32]byte
	f, err := os.Open(path) //nolint:gosec // store path
	if err != nil {
		return sum, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return sum, err
	}
	copy(sum[:], h.Sum(nil))
	return sum, nil
}

// sameContent says whether two match folders hold the same files with the same bytes. done
// is called with each file's size once both copies of it are read.
func sameContent(a, b string, done func(int64)) (bool, error) {
	same, err := sameFiles(a, b)
	if err != nil || !same {
		return false, err
	}
	files, _, err := matchFiles(a)
	if err != nil {
		return false, err
	}
	for _, f := range files {
		ha, err := fileHash(filepath.Join(a, f.rel))
		if err != nil {
			return false, err
		}
		hb, err := fileHash(filepath.Join(b, f.rel))
		if err != nil {
			return false, err
		}
		if !bytes.Equal(ha[:], hb[:]) {
			return false, nil
		}
		if done != nil {
			done(f.size)
		}
	}
	return true, nil
}

// MatchFolders lists the match folders of a store folder (names that are match ids).
func MatchFolders(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, e := range entries {
		if e.IsDir() && MatchIDValid(e.Name()) {
			ids = append(ids, e.Name())
		}
	}
	sort.Strings(ids)
	return ids, nil
}

// MoveMatches moves every match folder from the store folder from into the store folder to
// (which must exist), reporting progress after every file and every match. It stops between
// matches when ctx is done (ErrMoveCancelled) and at the first match it cannot copy or check
// (that match stays in from, its partial copy is removed from to). A moved match's original is
// set aside in from\.moved, never deleted. A match already in to with the same files has its
// original set aside too; one with different files is kept in both and named in Kept.
func MoveMatches(ctx context.Context, from, to string, report func(MoveProgress)) (MoveProgress, error) {
	var p MoveProgress
	if report == nil {
		report = func(MoveProgress) {}
	}
	from, to = filepath.Clean(from), filepath.Clean(to)
	if driveRoot(to) {
		return p, fmt.Errorf("the new folder %s is the root of a drive; choose a folder on it", to)
	}
	if info, err := os.Stat(to); err != nil || !info.IsDir() {
		return p, fmt.Errorf("the new folder %s does not exist", to)
	}
	if nested(from, to) || sameOrInside(from, to) {
		return p, fmt.Errorf("the new folder %s and the current store %s are the same folder or inside one another", to, from)
	}
	ids, err := MatchFolders(from)
	if err != nil {
		return p, fmt.Errorf("list the current store: %w", err)
	}
	sizes := make(map[string]int64, len(ids))
	for _, id := range ids {
		_, n, err := matchFiles(filepath.Join(from, id))
		if err != nil {
			return p, err
		}
		sizes[id] = n
		p.BytesTotal += n
	}
	p.Total = len(ids)
	report(p)
	for _, id := range ids {
		if ctx.Err() != nil {
			return p, ErrMoveCancelled
		}
		p.Current = id
		report(p)
		src, dst := filepath.Join(from, id), filepath.Join(to, id)
		keep := func(why string) {
			p.Kept = append(p.Kept, id+": "+why+"; kept in both folders")
			p.Done++
			p.BytesDone += sizes[id]
			p.BytesVerified += sizes[id]
			p.Current, p.Phase = "", ""
			report(p)
		}
		if dstInfo, err := os.Lstat(dst); err == nil {
			// Already in the new store: taken out of the old one only when it is a different
			// folder holding the same bytes; anything else keeps both.
			srcInfo, serr := os.Lstat(src)
			if serr != nil || os.SameFile(srcInfo, dstInfo) {
				keep("the folder in the new store could not be told apart from the original")
				continue
			}
			p.Phase = "checking"
			report(p)
			p.BytesDone += sizes[id]
			same, err := sameContent(src, dst, func(n int64) { p.BytesVerified += n; report(p) })
			if err != nil {
				p.BytesDone -= sizes[id]
				keep("already in the new folder, and the two could not be compared (" + err.Error() + ")")
				continue
			}
			if !same {
				p.BytesDone -= sizes[id]
				keep("already in the new folder with different files")
				continue
			}
		} else {
			if err := copyMatch(ctx, src, to, id, &p, report); err != nil {
				return p, err
			}
		}
		if err := setAside(from, to, id); err != nil {
			p.Kept = append(p.Kept, id+": copied, but the original could not be set aside ("+err.Error()+")")
		} else {
			p.HeldMatches++
			p.HeldBytes += sizes[id]
		}
		p.Done++
		p.Current, p.Phase = "", ""
		report(p)
	}
	return p, nil
}

// copyMatch copies one match folder into to\.moving-<id>, checks it against the original and
// renames it to to\<id>. Any failure removes the partial copy (only that temporary folder, which
// this move made) and leaves the original untouched.
func copyMatch(ctx context.Context, src, to, id string, p *MoveProgress, report func(MoveProgress)) error {
	tmp := filepath.Join(to, ".moving-"+id)
	if _, err := os.Stat(tmp); err == nil {
		// A move stopped by a crash left it: it is this move's own partial copy.
		if err := removeTree(tmp); err != nil {
			return fmt.Errorf("clear an earlier partial copy of %s: %w", id, err)
		}
	}
	files, _, err := matchFiles(src)
	if err != nil {
		return err
	}
	fail := func(err error) error {
		_ = removeTree(tmp)
		return fmt.Errorf("copy match %s: %w", id, err)
	}
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		return fail(err)
	}
	p.Phase = "copying"
	for _, f := range files {
		if ctx.Err() != nil {
			return fail(ErrMoveCancelled)
		}
		n, err := moveCopyFile(filepath.Join(src, f.rel), filepath.Join(tmp, f.rel))
		if err != nil {
			return fail(err)
		}
		p.BytesDone += n
		report(*p)
	}
	// Every copy is closed (copyOne syncs and closes it) before it is read back here: the
	// check reads what the new drive holds, byte for byte, and the original is set aside only
	// after it passes.
	p.Phase = "checking"
	report(*p)
	verified := int64(0)
	same, err := sameContent(src, tmp, func(n int64) { verified += n; p.BytesVerified += n; report(*p) })
	if err != nil || !same {
		p.BytesVerified -= verified
		if err == nil {
			err = fmt.Errorf("the copy does not match the original (files, sizes or bytes differ)")
		}
		return fail(err)
	}
	if err := os.Rename(tmp, filepath.Join(to, id)); err != nil {
		return fail(err)
	}
	return nil
}

// moveCopyFile copies one file of a move (a variable so a test can make a copy fail).
var moveCopyFile = copyOne

// copyOne copies one file, keeping its modification time.
func copyOne(src, dst string) (int64, error) {
	in, err := os.Open(src) //nolint:gosec // store path
	if err != nil {
		return 0, err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return 0, err
	}
	out, err := os.Create(dst) //nolint:gosec // store path
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, in)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return n, err
	}
	_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
	return n, nil
}

// setAside takes a moved match out of the old store's listing without deleting it: one rename
// on the same volume into from\.moved\<id> (from\.moved\<id>.2 and so on when an earlier move
// already holds that id), where it stays until RemoveHeldOriginals.
func setAside(from, to, id string) error {
	// The last guard: the copy in the new store must be another folder than the original.
	src, dst := filepath.Join(from, id), filepath.Join(to, id)
	si, err := os.Stat(src)
	if err != nil {
		return err
	}
	di, err := os.Stat(dst)
	if err != nil {
		return fmt.Errorf("the copy is not in the new folder: %w", err)
	}
	if os.SameFile(si, di) {
		return fmt.Errorf("the copy and the original are the same folder")
	}
	held := filepath.Join(from, HeldDirName)
	if info, err := os.Lstat(held); err == nil {
		if !info.Mode().IsDir() {
			return fmt.Errorf("%s is not a plain folder", held)
		}
	} else if err := os.Mkdir(held, 0o755); err != nil {
		return err
	}
	aside := filepath.Join(held, id)
	for n := 2; ; n++ {
		if _, err := os.Lstat(aside); os.IsNotExist(err) {
			break
		}
		aside = filepath.Join(held, fmt.Sprintf("%s.%d", id, n))
	}
	return os.Rename(src, aside)
}

// HeldOriginals counts the originals held in a store folder's holding folder (from\.moved): the
// folders in it and their bytes. A missing holding folder holds nothing.
func HeldOriginals(from string) (matches int, total int64, err error) {
	entries, err := os.ReadDir(filepath.Join(from, HeldDirName))
	if err != nil {
		if os.IsNotExist(err) {
			return 0, 0, nil
		}
		return 0, 0, err
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		_, n, err := matchFiles(filepath.Join(from, HeldDirName, e.Name()))
		if err != nil {
			return matches, total, err
		}
		matches++
		total += n
	}
	return matches, total, nil
}

// HeldRecordFileName is the app data folder's record of the originals a move held
// (<data>\held-originals.json): it survives the restart that follows a move, so the panel still
// offers to remove them.
const HeldRecordFileName = "held-originals.json"

// HeldRecord names the old store whose holding folder keeps a move's originals, with their
// count and bytes when the move ended.
type HeldRecord struct {
	Dir     string `json:"dir"`
	Matches int    `json:"matches"`
	Bytes   int64  `json:"bytes"`
}

// ReadHeldRecord reads the record; ok is false when there is none or it cannot be read.
func ReadHeldRecord(dataDir string) (HeldRecord, bool) {
	var rec HeldRecord
	raw, err := os.ReadFile(filepath.Join(dataDir, HeldRecordFileName)) //nolint:gosec // data dir
	if err != nil || json.Unmarshal(raw, &rec) != nil || rec.Dir == "" {
		return HeldRecord{}, false
	}
	return rec, true
}

// WriteHeldRecord writes the record atomically.
func WriteHeldRecord(dataDir string, rec HeldRecord) error {
	raw, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileOwn(filepath.Join(dataDir, HeldRecordFileName), append(raw, '\n'))
}

// ClearHeldRecord removes the record (a missing one is fine).
func ClearHeldRecord(dataDir string) error {
	err := os.Remove(filepath.Join(dataDir, HeldRecordFileName))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

// HeldRemoval is what RemoveHeldOriginals did: the folders removed and their bytes, and the
// entries it left, with why.
type HeldRemoval struct {
	Removed int      `json:"removed"`
	Bytes   int64    `json:"bytes"`
	Left    []string `json:"left,omitempty"`
}

// RemoveHeldOriginals deletes the originals a move held in from\.moved: only that folder's
// entries, each a plain folder holding no link (a symlink, a junction or any other entry is
// left and named in Left), then the holding folder itself once it is empty. Nothing outside it
// is touched; a holding folder that is itself a link is refused.
func RemoveHeldOriginals(from string) (HeldRemoval, error) {
	return RemoveHeldOriginalsKeeping(from, nil)
}

// RemoveHeldOriginalsKeeping is RemoveHeldOriginals with a keep rule: an entry keep answers
// true for (by its folder name, the match id) is left and named in Left with keep's reason
// (a match the current store does not hold). A nil keep removes every entry.
func RemoveHeldOriginalsKeeping(from string, keep func(name string) (bool, string)) (HeldRemoval, error) {
	var r HeldRemoval
	held := filepath.Join(filepath.Clean(from), HeldDirName)
	info, err := os.Lstat(held)
	if err != nil {
		if os.IsNotExist(err) {
			return r, nil
		}
		return r, err
	}
	if !info.Mode().IsDir() {
		return r, fmt.Errorf("%s is a link or not a folder; nothing was removed", held)
	}
	entries, err := os.ReadDir(held)
	if err != nil {
		return r, err
	}
	for _, e := range entries {
		dir := filepath.Join(held, e.Name())
		if keep != nil {
			if k, why := keep(e.Name()); k {
				r.Left = append(r.Left, e.Name()+": "+why+"; kept")
				continue
			}
		}
		ei, err := os.Lstat(dir)
		if err != nil {
			r.Left = append(r.Left, e.Name()+": "+err.Error())
			continue
		}
		if !ei.Mode().IsDir() {
			r.Left = append(r.Left, e.Name()+": a link or not a folder; left where it is")
			continue
		}
		_, n, err := matchFiles(dir)
		if err != nil {
			r.Left = append(r.Left, e.Name()+": "+err.Error())
			continue
		}
		if err := os.RemoveAll(dir); err != nil {
			r.Left = append(r.Left, e.Name()+": "+err.Error())
			continue
		}
		r.Removed++
		r.Bytes += n
	}
	if len(r.Left) == 0 {
		_ = os.Remove(held) // only when empty
	}
	return r, nil
}

// removeTree removes a folder this move made or set aside, refusing to follow any link in it.
func removeTree(dir string) error {
	if _, _, err := matchFiles(dir); err != nil {
		return err
	}
	return os.RemoveAll(dir)
}

// nested says whether one folder is inside the other (or they are the same).
func nested(a, b string) bool {
	in := func(x, y string) bool {
		rel, err := filepath.Rel(y, x)
		return err == nil && (rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))))
	}
	return in(strings.ToLower(a), strings.ToLower(b)) || in(strings.ToLower(b), strings.ToLower(a))
}

// FoldersNested says whether one folder is inside the other or they are the same: by path
// text (case insensitive, as Windows paths are) or by file identity (sameOrInside).
func FoldersNested(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	return nested(a, b) || sameOrInside(a, b)
}

// sameOrInside says whether a and b are the same folder, or one is inside the other, by file
// identity: each folder is compared with every folder on the other's path up to its root, so
// another spelling of the same place (a junction or symlink on the path, \\?\, an 8.3 name, a
// subst drive, an administrative share) is found whatever its text. A folder that cannot be
// read on the way is skipped; the two folders themselves must exist.
func sameOrInside(a, b string) bool {
	ai, aerr := os.Stat(a)
	bi, berr := os.Stat(b)
	if aerr != nil || berr != nil {
		return false
	}
	return pathHolds(b, ai) || pathHolds(a, bi)
}

// pathHolds says whether dir or any folder above it is the folder target.
func pathHolds(dir string, target os.FileInfo) bool {
	for d := filepath.Clean(dir); ; {
		if info, err := os.Stat(d); err == nil && os.SameFile(info, target) {
			return true
		}
		up := filepath.Dir(d)
		if up == d {
			return false
		}
		d = up
	}
}

// driveRoot says whether dir is the root of a drive or share (C:\, \\server\share\).
func driveRoot(dir string) bool {
	d := filepath.Clean(dir)
	return filepath.Dir(d) == d || strings.TrimRight(d, `\/`) == strings.TrimRight(filepath.VolumeName(d), `\/`)
}

// DestinationProblem says why a folder must not hold the match store, or "" when it can: the
// root of a drive, inside the app's data folder (its caches; the default store folder itself
// is fine), or inside a code repository (a folder with .git on its path, other than the
// default store's own).
func DestinationProblem(dir, dataDir string) string {
	d := filepath.Clean(dir)
	if driveRoot(d) {
		return "That is the root of a drive. Choose or make a folder on it."
	}
	def := DefaultMatchesDir(dataDir)
	if di, err := os.Stat(d); err == nil {
		if ei, err := os.Stat(def); err == nil && os.SameFile(di, ei) {
			return ""
		}
	}
	if strings.EqualFold(d, filepath.Clean(def)) {
		return ""
	}
	if FoldersNested(d, dataDir) {
		return "That folder is inside the app's data folder, or holds it. Choose a folder elsewhere."
	}
	for p := d; ; {
		if _, err := os.Stat(filepath.Join(p, ".git")); err == nil {
			return "That folder is inside a code repository. Choose a folder elsewhere."
		}
		up := filepath.Dir(p)
		if up == p {
			break
		}
		p = up
	}
	return ""
}
