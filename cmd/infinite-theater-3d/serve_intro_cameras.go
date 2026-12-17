// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_intro_cameras.go: GET /api/matches/{id}/intro-cameras answers the map intro flythrough a
// matchmade game shows before it starts, read from the match's map variant (Library
// docs/research/map-intro-cameras.md, 2026-12-16).
//
// The shots are Forge "Intro Camera" kit objects (forge object 76110919 -> foki 799851fa) whose
// kit script `map_intro_camera` (hsc* 4ec882af) runs ValidateDefaults at init (CONFIRMED from its
// bytecode by the Library):
//   - order defaults to 1, cameraType to "Start";
//   - Start forces blendTime 0, duration 0, fadeType "Fade In";
//   - End forces blendTime 5, duration 0, fadeType "Fade Out";
//   - Custom keeps the object's blendTime, duration and fadeType;
//   - cameraProperties "Default" (the default) forces hFOV 90, focusDistance 10, FStop 8;
//     "Custom" keeps the object's values.
// AddToStack blends to the object's own transform with an EaseOutQuad curve over blendTime.
// The camera looks along the object's Forward with Up as its up (INFERRED; the Library's VOD
// check of Recharge shot 1 agrees).
//
// Per-object values come from root[11] (mapvar.PropertyOverridesOf), keyed by the kit script's
// property names hashed as StringIDs; an enum value is the StringID of "<property>_<choice>".
// A Custom value the object does not override takes the kit's own default (foki 799851fa
// +0x41c: hFOV 90, FStop 11, blendTime 0, duration 0.1, focusDistance 1, fadeType None).

import (
	"log/slog"
	"net/http"
	"os"
	"sort"
	"strings"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// introCameraType is the Forge object type of the Intro Camera kit (food 76110919).
const introCameraType int32 = 0x76110919

// introCamera is one intro camera as the kit script runs it, after ValidateDefaults.
type introCamera struct {
	// Index is the object's index in the map variant (root[3]).
	Index int `json:"index"`
	// Order is the Sequence Order the shots play in.
	Order int `json:"order"`
	// Type is "start", "end" or "custom".
	Type string `json:"type"`
	// Pos is the camera position, Halo world units, Z up.
	Pos [3]float64 `json:"pos"`
	// Forward is the view direction, Up the camera's up (unit vectors, game axes).
	Forward [3]float64 `json:"forward"`
	Up      [3]float64 `json:"up"`
	// BlendS is the time the camera takes to blend from the previous camera to this one
	// (EaseOutQuad); 0 is a cut.
	BlendS float64 `json:"blendS"`
	// HoldS is the time the camera holds here after the blend (the Forge menu's Pause Time).
	HoldS float64 `json:"holdS"`
	// Fade is "in", "out" or "none".
	Fade string `json:"fade"`
	// HFov is the horizontal field of view in degrees.
	HFov float64 `json:"hFov"`
	// FocusDistance is the lens focus distance in world units, FStop its f-number.
	FocusDistance float64 `json:"focusDistance"`
	FStop         float64 `json:"fStop"`
}

type introCamerasResponse struct {
	Cameras []introCamera `json:"cameras"`
}

// introPropKey is a kit script property name's StringID (murmur3 of the lowercase name).
func introPropKey(name string) uint32 {
	return uint32(mapvar.LabelHash(strings.ToLower(name)))
}

var (
	keyIntroOrder            = introPropKey("order")
	keyIntroCameraType       = introPropKey("cameraType")
	keyIntroCameraProperties = introPropKey("cameraProperties")
	keyIntroBlendTime        = introPropKey("blendTime")
	keyIntroDuration         = introPropKey("duration")
	keyIntroFadeType         = introPropKey("fadeType")
	keyIntroHFov             = introPropKey("hFOV")
	keyIntroFocusDistance    = introPropKey("focusDistance")
	keyIntroFStop            = introPropKey("FStop")
)

// introCameras returns the variant's intro cameras in play order (Sequence Order, then object
// index; the tie order is INFERRED, Recharge has no ties). nil when the variant places none.
func introCameras(variant *mapvar.Variant, overrides map[int][]mapvar.PropSetting) []introCamera {
	var out []introCamera
	for _, o := range variant.Objects {
		if o.TypeID != introCameraType {
			continue
		}
		props := overrides[o.Index]
		num := func(key uint32, def float64) float64 {
			for _, p := range props {
				if p.Key == key && p.Number != nil {
					return *p.Number
				}
			}
			return def
		}
		enum := func(key uint32) uint32 {
			for _, p := range props {
				if p.Key == key {
					return p.Hash
				}
			}
			return 0
		}
		c := introCamera{
			Index:   o.Index,
			Order:   int(num(keyIntroOrder, 1)),
			Pos:     [3]float64{o.Pos.X, o.Pos.Y, o.Pos.Z},
			Forward: [3]float64{o.Forward.X, o.Forward.Y, o.Forward.Z},
			Up:      [3]float64{o.Up.X, o.Up.Y, o.Up.Z},
		}
		switch enum(keyIntroCameraType) {
		case introPropKey("cameraType_End"):
			c.Type, c.BlendS, c.HoldS, c.Fade = "end", 5, 0, "out"
		case introPropKey("cameraType_Custom"):
			c.Type = "custom"
			c.BlendS = num(keyIntroBlendTime, 0)
			c.HoldS = num(keyIntroDuration, 0.1)
			switch enum(keyIntroFadeType) {
			case introPropKey("fadeType_Fade In"):
				c.Fade = "in"
			case introPropKey("fadeType_Fade Out"):
				c.Fade = "out"
			default:
				c.Fade = "none"
			}
		default:
			c.Type, c.BlendS, c.HoldS, c.Fade = "start", 0, 0, "in"
		}
		if enum(keyIntroCameraProperties) == introPropKey("cameraProperties_Custom") {
			c.HFov = num(keyIntroHFov, 90)
			c.FocusDistance = num(keyIntroFocusDistance, 1)
			c.FStop = num(keyIntroFStop, 11)
		} else {
			c.HFov, c.FocusDistance, c.FStop = 90, 10, 8
		}
		out = append(out, c)
	}
	sort.SliceStable(out, func(a, b int) bool {
		if out[a].Order != out[b].Order {
			return out[a].Order < out[b].Order
		}
		return out[a].Index < out[b].Index
	})
	return out
}

// introCamerasOf decodes a map variant's bytes into its intro cameras.
func introCamerasOf(raw []byte) ([]introCamera, error) {
	root, err := mapvar.DecodeRoot(raw)
	if err != nil {
		return nil, err
	}
	variant, err := mapvar.Parse(raw)
	if err != nil {
		return nil, err
	}
	return introCameras(variant, mapvar.PropertyOverridesOf(root)), nil
}

// handleIntroCameras answers GET /api/matches/{id}/intro-cameras: an empty list when the match
// has no map variant or the variant places no intro camera.
func (h serverHandlers) handleIntroCameras(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	raw, err := os.ReadFile(variantPath(h.root, id, "map.mvar"))
	if os.IsNotExist(err) {
		writeJSON(w, http.StatusOK, introCamerasResponse{Cameras: []introCamera{}})
		return
	}
	if err != nil {
		slog.Error("read map variant for intro cameras", "err", err, "id", id)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	cams, err := introCamerasOf(raw)
	if err != nil {
		slog.Error("decode map variant for intro cameras", "err", err, "id", id)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if cams == nil {
		cams = []introCamera{}
	}
	writeJSON(w, http.StatusOK, introCamerasResponse{Cameras: cams})
}
