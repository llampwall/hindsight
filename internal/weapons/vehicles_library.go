// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// vehicleSchema stamps <dataDir>\vehicles. It is separate from the weapons SchemaCurrent: a change
// to a vehicle model's output (its seats, mounts, muzzles, the key list) bumps THIS, or the app keeps
// serving the old models (2026-12-08: weapons 114 and 115 carried the gunner seats, and the vehicle
// library, still stamped 1 from 2026-11-23, never rebuilt). 2: the Warthog gunner seat, the Shade and
// fixed-turret seats, and the Shade Turret base c52938d3. 3: a model's energy-shield materials (the Shade
// Turret's plates, shdv fdae8e4d) published as extras.shieldMaterials (vehicle_shields.go).
const vehicleSchema = 3
const vehicleGenerator = "infinite-theater-3d vehicle library"

type vehicleIndex struct {
	Schema    int    `json:"schema"`
	Generator string `json:"generator"`
}

// VehiclesReady reports whether a completed vehicle library has a current stamp.
func VehiclesReady(dataDir string) bool {
	raw, err := os.ReadFile(filepath.Join(dataDir, "vehicles", "index.json"))
	if err != nil {
		return false
	}
	var idx vehicleIndex
	return json.Unmarshal(raw, &idx) == nil && idx.Schema == vehicleSchema && idx.Generator == vehicleGenerator
}

// BuildVehicles builds the vehicle models independently of the weapon library, into
// <dataDir>\vehicles (its own folder: the weapons folder is moved aside whole when its coatings
// go stale). It reads the chains through `mapKey`'s module, the weapon catalog's map, as the
// weapons build did before the split, so the output is the same.
func BuildVehicles(ctx context.Context, gameRoot, dataDir, mapKey string) (Result, error) {
	start := time.Now()
	gameRoot, err := resolveGameRoot(gameRoot)
	if err != nil {
		return Result{}, err
	}
	module, ok := installedModule(gameRoot, mapKey)
	if !ok {
		// INFERRED: any installed map's module covers pc/globals, where the vehicle tags live,
		// so the first one serves when the catalog names no installed map.
		module, ok = FirstInstalledModule(gameRoot)
	}
	if !ok {
		return Result{}, errors.New("vehicles: no installed map module")
	}
	dir := filepath.Join(dataDir, "vehicles")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Result{}, err
	}
	a, err := himap.OuvreArsenal(gameRoot, module)
	if err != nil {
		return Result{}, err
	}
	a.SurfaceCote(512)
	defer func() {
		if err := a.Close(); err != nil {
			slog.WarnContext(ctx, "closing vehicle arsenal", "err", err)
		}
	}()
	var result Result
	if err := buildVehicleModels(ctx, a, gameRoot, module, dir, &result); err != nil {
		return result, err
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	raw, err := json.Marshal(vehicleIndex{vehicleSchema, vehicleGenerator})
	if err != nil {
		return result, err
	}
	if _, err := writeFile(filepath.Join(dir, "index.json"), func(w ioWriter) error { _, err := w.Write(raw); return err }); err != nil {
		return result, err
	}
	result.Seconds = time.Since(start).Seconds()
	return result, nil
}
