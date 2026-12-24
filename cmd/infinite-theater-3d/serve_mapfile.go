// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_mapfile.go — THE MAP FILE'S OWN ADDRESS: /api/maps/<key>/mesh.glb?quality=&v=<file tag>,
// the same for every match on the map. The page files its decoded map under it, so the next match
// on the same map uses that one instead of loading it again: filed under the match's mesh.glb, no
// other match ever found it. The tag changes when the map is rebuilt, and the address with it.

import (
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// fileTag names one version of a built file: its size and modification time, which a rebuild
// always changes.
func fileTag(st fs.FileInfo) string {
	return fmt.Sprintf("%x-%x", st.Size(), st.ModTime().UnixNano())
}

// handleMeshFile answers GET /api/matches/{id}/mesh/file with the address of the match's map file.
func (h serverHandlers) handleMeshFile(w http.ResponseWriter, r *http.Request) {
	meta, err := h.root.MatchMeta(r.PathValue("id"))
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, store.ErrNotFound) || !store.MatchIDValid(r.PathValue("id")) {
			status = http.StatusNotFound
		}
		writeJSON(w, status, map[string]string{"error": "match_not_found", "id": r.PathValue("id")})
		return
	}
	quality, ok := meshQualityFromRequest(w, r)
	if !ok {
		return
	}
	key := meshKeyOf(meta)
	st, err := h.statMap(key, quality)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "mesh_not_built", "moduleKey": meshjobs.JobKey(key, quality)})
		return
	}
	query := url.Values{"quality": {string(quality)}, "v": {fileTag(st)}}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"path": "/api/maps/" + url.PathEscape(key) + "/mesh.glb?" + query.Encode()})
}

func (h serverHandlers) statMap(key string, quality meshjobs.Quality) (fs.FileInfo, error) {
	path, err := h.root.MeshPath(key, quality)
	if err != nil {
		return nil, err
	}
	return os.Stat(path)
}

// handleMapFile answers GET /api/maps/{key}/mesh.glb with that version of the map (ranges
// included); 409 when the map was rebuilt since: a byte range of the old file must never be
// answered from the new one.
func (h serverHandlers) handleMapFile(w http.ResponseWriter, r *http.Request) {
	quality, ok := meshQualityFromRequest(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	path, err := h.root.MeshPath(key, quality)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid map key"})
		return
	}
	file, err := os.Open(path)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "mesh_not_built", "moduleKey": meshjobs.JobKey(key, quality)})
		return
	}
	defer file.Close()
	st, err := file.Stat()
	if err != nil || fileTag(st) != r.URL.Query().Get("v") {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "map_rebuilt", "moduleKey": meshjobs.JobKey(key, quality)})
		return
	}
	serveRevalidated(w, r, "mesh.glb", file)
}
