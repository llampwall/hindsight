// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// pro_report_heatmap.go — `pro-report heatmap`: a player's kill and death places over a map's
// calibrated top-down image, and the same events counted by named callout zone.

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/llampwall/infinite-theater-3d/internal/callouts"
	"github.com/llampwall/infinite-theater-3d/internal/ekursetup"
	"github.com/llampwall/infinite-theater-3d/internal/mapref"
	"github.com/llampwall/infinite-theater-3d/internal/meshbuild"
)

// proHeatSigma is the density kernel's standard deviation, world units.
const proHeatSigma = 1.0

// proHeatScale is the top-down image's pixel size, world units.
const proHeatScale = 0.04

// proPoint is one placed event.
type proPoint struct{ X, Y, Z float64 }

// proCalib maps world to image pixels: x = X0 + (px+0.5)*MPP, y = Y0 - (py+0.5)*MPP
// (himap.CalageDuRendu).
type proCalib struct{ X0, Y0, MPP float64 }

func (c proCalib) pixel(x, y float64) (float64, float64) {
	return (x-c.X0)/c.MPP - 0.5, (c.Y0-y)/c.MPP - 0.5
}

func runProReportHeatmap(args []string) error {
	fs := flag.NewFlagSet("pro-report heatmap", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	out := fs.String("out", "", "archive folder (required)")
	player := fs.String("player", "", "tracked gamertag")
	mapSub := fs.String("map", "", "map name contains this (case-insensitive)")
	modeSub := fs.String("mode", "", "mode name contains this (case-insensitive)")
	prefixFlag := fs.String("prefix", "", "output file prefix (default <out>\\reports\\heatmap-<player>-<map>[-<mode>])")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" || *player == "" || *mapSub == "" {
		return errors.New("pro-report heatmap: --out, --player and --map are required")
	}
	indexDir := filepath.Join(*out, "index")
	reports := filepath.Join(*out, "reports")
	say, closeLog, err := proLogger(reports, "pro-report.log")
	if err != nil {
		return err
	}
	defer closeLog()
	root, err := openProStore(*data, *out)
	if err != nil {
		return err
	}
	xuid, gt, err := proPlayerXUID(indexDir, *player)
	if err != nil {
		return err
	}
	matches, excluded, err := proReportMatches(indexDir, xuid, *mapSub, *modeSub)
	if err != nil {
		return err
	}
	if len(matches) == 0 {
		return fmt.Errorf("no extracted matches of %s on %q (mode %q)", gt, *mapSub, *modeSub)
	}
	ids := make([]string, len(matches))
	modes := map[string]int{}
	custom := 0
	for i, m := range matches {
		ids[i] = sqlQuote(m.ID)
		modes[m.Mode]++
		if m.Custom {
			custom++
		}
	}
	in := strings.Join(ids, ",")
	// Deaths: the death row is placed at the dead player's own track point.
	deathRows, err := proSQLRows(indexDir, "SELECT match_id, frame, x, y, z FROM events WHERE kind = 'death' AND actor_xuid = "+sqlQuote(xuid)+
		" AND match_id IN ("+in+") AND x <> ''")
	if err != nil {
		return err
	}
	var deaths []proPoint
	for _, r := range deathRows {
		deaths = append(deaths, proPoint{proAtof(r["x"]), proAtof(r["y"]), proAtof(r["z"])})
	}
	// Kills: the kill row is placed at the VICTIM; the killer's place is his own track point at
	// the kill frame, read from the decoded replay.
	killRows, err := proSQLRows(indexDir, "SELECT match_id, frame FROM events WHERE kind = 'kill' AND actor_xuid = "+sqlQuote(xuid)+
		" AND match_id IN ("+in+") ORDER BY match_id")
	if err != nil {
		return err
	}
	var kills []proPoint
	unplaced := 0
	byMatch := map[string][]int{}
	for _, r := range killRows {
		f, _ := strconv.Atoi(r["frame"])
		byMatch[r["match_id"]] = append(byMatch[r["match_id"]], f)
	}
	for id, frames := range byMatch {
		doc, err := proLoadDoc(root, id)
		if err != nil {
			say("heatmap: %s not read: %v", id, err)
			unplaced += len(frames)
			continue
		}
		tracks := proXUIDTracks(doc, xuid)
		for _, f := range frames {
			p, ok := trackPoint(tracks, f)
			if !ok {
				unplaced++
				continue
			}
			kills = append(kills, proPoint{float64(p.X), float64(p.Y), float64(p.Z)})
		}
	}
	module := ""
	if meta, err := root.MatchMeta(matches[0].ID); err == nil {
		module = meta.MapModule
	}
	if module == "" {
		return fmt.Errorf("match %s names no map module", matches[0].ID)
	}
	gameRoot, err := ekursetup.ResolveGameRoot("")
	if err != nil {
		return err
	}
	target, err := meshbuild.ResolveTarget(module, gameRoot, filepath.Join(gameRoot, "pc", "levels", "multi"))
	if err != nil {
		return err
	}
	settings, _ := mapref.BackgroundSettings(module)
	opts := himap.OptionsCuisson{RacineDeploy: gameRoot, CheminModule: target.Module, Ancres: target.Anchors,
		EcreteToits: settings.ClipRoofs, PlafondArene: settings.ArenaCeiling, SansEau: settings.ExcludeWater, Echelle: proHeatScale}
	if target.MapModule != target.Module {
		opts.CheminModuleCarte = target.MapModule
	}
	r, bilan, err := himap.CuitCarteNative(context.Background(), opts)
	if err != nil {
		return fmt.Errorf("top-down render: %w", err)
	}
	style := himap.StyleFondParDefaut
	if settings.Style == "ink" {
		style = himap.StyleEncre
	}
	full := himap.FondPNG(r, r.NX, r.NY, nil, style)
	x0, y0, mpp := himap.CalageDuRendu(r)
	// Crop to the drawn material and the events, with a margin; the calibration moves with it.
	crop := proCropRect(full, proCalib{X0: x0, Y0: y0, MPP: mpp}, append(append([]proPoint{}, kills...), deaths...), 40)
	base := full.SubImage(crop)
	cal := proCalib{X0: x0 + float64(crop.Min.X)*mpp, Y0: y0 - float64(crop.Min.Y)*mpp, MPP: mpp}
	say("heatmap: %s %s, %d matches (%d customs), %d excluded, %d kills (%d unplaced), %d deaths; image %dx%d, %.3f wu/px, origin (%.2f, %.2f), anchors with ground %d/%d",
		gt, module, len(matches), custom, len(excluded), len(kills), unplaced, len(deaths), r.NX, r.NY, mpp, x0, y0, bilan.AncresAvecSol, bilan.Ancres)

	prefix := *prefixFlag
	if prefix == "" {
		name := "heatmap-" + proSlug(gt) + "-" + proSlug(*mapSub)
		if *modeSub != "" {
			name += "-" + proSlug(*modeSub)
		}
		prefix = filepath.Join(reports, name)
	}
	dates := matches[0].Start[:10] + " to " + matches[len(matches)-1].Start[:10]
	modeLine := proCounts(modes)
	zlo, zhi := proZRange(append(append([]proPoint{}, kills...), deaths...))
	legend := func(what string, n int) []string {
		return []string{
			fmt.Sprintf("%s  %s  %s", gt, what, matches[0].Map),
			fmt.Sprintf("%d matches (%d matchmaking, %d customs), %d %s, %s", len(matches), len(matches)-custom, custom, n, strings.ToLower(what), dates),
			"modes: " + modeLine,
			fmt.Sprintf("density: gaussian sigma %.1f wu; dots: height z %.1f (blue) to %.1f (white) wu", proHeatSigma, zlo, zhi),
			fmt.Sprintf("excluded %d matches (kills or deaths disagree with the service)", len(excluded)),
		}
	}
	killImg := proHeatPanel(base, cal, kills, zlo, zhi, legend("KILLS", len(kills)))
	deathImg := proHeatPanel(base, cal, deaths, zlo, zhi, legend("DEATHS", len(deaths)))
	both := image.NewRGBA(image.Rect(0, 0, killImg.Bounds().Dx()+deathImg.Bounds().Dx(), killImg.Bounds().Dy()))
	draw.Draw(both, killImg.Bounds(), killImg, image.Point{}, draw.Src)
	draw.Draw(both, deathImg.Bounds().Add(image.Pt(killImg.Bounds().Dx(), 0)), deathImg, image.Point{}, draw.Src)
	for name, img := range map[string]image.Image{"-kills.png": killImg, "-deaths.png": deathImg, "-both.png": both} {
		if err := proWritePNG(prefix+name, img); err != nil {
			return err
		}
	}

	// By callout.
	cache := &callouts.Cache{GameRoot: func() (string, error) { return gameRoot, nil }}
	set, err := cache.Native(module)
	if err != nil {
		say("callouts not read: %v", err)
	} else {
		kc, dc := map[string]int{}, map[string]int{}
		for _, p := range kills {
			kc[proCalloutOf(set.Zones, p)]++
		}
		for _, p := range deaths {
			dc[proCalloutOf(set.Zones, p)]++
		}
		rows := proCalloutTable(kc, dc)
		if err := proWriteCSV(prefix+"-callouts.csv", rows); err != nil {
			return err
		}
		var lines []string
		for _, r := range rows {
			lines = append(lines, fmt.Sprintf("%-24s %6s %6s %6s", r[0], r[1], r[2], r[3]))
		}
		say("by callout (%d zones):\n%s", len(set.Zones), strings.Join(lines, "\n"))
	}
	say("wrote %s-kills.png, -deaths.png, -both.png, -callouts.csv", prefix)
	return nil
}

func proAtof(s string) float64 {
	v, _ := strconv.ParseFloat(s, 64)
	return v
}

// proCropRect is the bounding box of the image's opaque pixels and the points, grown by margin
// pixels and clipped to the image.
func proCropRect(img *image.RGBA, cal proCalib, pts []proPoint, margin int) image.Rectangle {
	b := img.Bounds()
	r := image.Rectangle{}
	add := func(x, y int) {
		pr := image.Rect(x, y, x+1, y+1)
		if r.Empty() {
			r = pr
		} else {
			r = r.Union(pr)
		}
	}
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if img.RGBAAt(x, y).A > 0 {
				add(x, y)
			}
		}
	}
	for _, p := range pts {
		fx, fy := cal.pixel(p.X, p.Y)
		add(int(fx), int(fy))
	}
	if r.Empty() {
		return b
	}
	return image.Rect(r.Min.X-margin, r.Min.Y-margin, r.Max.X+margin, r.Max.Y+margin).Intersect(b)
}

// proZRange is the 2nd to 98th percentile of the points' heights.
func proZRange(ps []proPoint) (float64, float64) {
	if len(ps) == 0 {
		return 0, 1
	}
	zs := make([]float64, len(ps))
	for i, p := range ps {
		zs[i] = p.Z
	}
	sort.Float64s(zs)
	lo, hi := zs[len(zs)*2/100], zs[len(zs)*98/100]
	if hi <= lo {
		hi = lo + 1
	}
	return lo, hi
}

// proInPolygon is the even-odd point-in-polygon test.
func proInPolygon(poly [][2]float64, x, y float64) bool {
	in := false
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		xi, yi, xj, yj := poly[i][0], poly[i][1], poly[j][0], poly[j][1]
		if (yi > y) != (yj > y) && x < (xj-xi)*(y-yi)/(yj-yi)+xi {
			in = !in
		}
	}
	return in
}

func proPolygonArea(poly [][2]float64) float64 {
	a := 0.0
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		a += poly[j][0]*poly[i][1] - poly[i][0]*poly[j][1]
	}
	return math.Abs(a) / 2
}

// proCalloutOf names the zone holding p (inside its polygon and between its zBottom and zTop);
// when zones overlap the smallest one wins. "(none)" when no zone holds it.
func proCalloutOf(zones []callouts.Zone, p proPoint) string {
	best, bestArea := "(none)", math.Inf(1)
	for _, z := range zones {
		if p.Z < z.ZBottom || p.Z > z.ZTop || !proInPolygon(z.Polygon, p.X, p.Y) {
			continue
		}
		if a := proPolygonArea(z.Polygon); a < bestArea {
			best, bestArea = z.EN, a
		}
	}
	return best
}

// proCalloutTable is zone, kills, deaths, kills minus deaths; most events first.
func proCalloutTable(kc, dc map[string]int) [][]string {
	names := map[string]bool{}
	for k := range kc {
		names[k] = true
	}
	for k := range dc {
		names[k] = true
	}
	list := make([]string, 0, len(names))
	for k := range names {
		list = append(list, k)
	}
	sort.Slice(list, func(i, j int) bool {
		a, b := kc[list[i]]+dc[list[i]], kc[list[j]]+dc[list[j]]
		if a != b {
			return a > b
		}
		return list[i] < list[j]
	})
	rows := [][]string{{"callout", "kills", "deaths", "diff"}}
	for _, n := range list {
		rows = append(rows, []string{n, strconv.Itoa(kc[n]), strconv.Itoa(dc[n]), strconv.Itoa(kc[n] - dc[n])})
	}
	return rows
}

// proHeatPanel draws the density and the dots over a copy of the base image, with the legend
// lines in a band above it.
func proHeatPanel(base image.Image, cal proCalib, pts []proPoint, zlo, zhi float64, legend []string) *image.RGBA {
	b := base.Bounds()
	w, h := b.Dx(), b.Dy()
	const scale = 2
	band := len(legend)*(8*scale+6) + 12
	img := image.NewRGBA(image.Rect(0, 0, w, h+band))
	draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{255, 255, 255, 255}), image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(0, band, w, h+band), base, b.Min, draw.Over)
	for i, l := range legend {
		proDrawText(img, 10, 8+i*(8*scale+6), l, scale, color.RGBA{20, 20, 20, 255})
	}
	dens := proDensity(w, h, cal, pts, proHeatSigma)
	maxD := 0.0
	for _, d := range dens {
		maxD = math.Max(maxD, d)
	}
	if maxD > 0 {
		for py := 0; py < h; py++ {
			for px := 0; px < w; px++ {
				t := dens[py*w+px] / maxD
				if t < 0.06 {
					continue
				}
				c := proWarm(t)
				a := 0.25 + 0.5*t
				o := img.RGBAAt(px, py+band)
				img.SetRGBA(px, py+band, color.RGBA{proMix(o.R, c.R, a), proMix(o.G, c.G, a), proMix(o.B, c.B, a), 255})
			}
		}
	}
	for _, p := range pts {
		fx, fy := cal.pixel(p.X, p.Y)
		t := math.Max(0, math.Min(1, (p.Z-zlo)/(zhi-zlo)))
		c := color.RGBA{uint8(30 + 225*t), uint8(80 + 175*t), 255, 255}
		cx, cy := int(math.Round(fx)), int(math.Round(fy))+band
		for dy := -3; dy <= 3; dy++ {
			for dx := -3; dx <= 3; dx++ {
				d2 := dx*dx + dy*dy
				x, y := cx+dx, cy+dy
				if d2 > 9 || x < 0 || y < band || x >= w || y >= h+band {
					continue
				}
				if d2 > 4 {
					img.SetRGBA(x, y, color.RGBA{0, 0, 0, 255})
				} else {
					img.SetRGBA(x, y, c)
				}
			}
		}
	}
	return img
}

// proDensity is a Gaussian kernel density on the image grid (sigma in world units).
func proDensity(w, h int, cal proCalib, pts []proPoint, sigma float64) []float64 {
	dens := make([]float64, w*h)
	sp := sigma / cal.MPP
	rad := int(math.Ceil(3 * sp))
	k := -1 / (2 * sp * sp)
	for _, p := range pts {
		fx, fy := cal.pixel(p.X, p.Y)
		cx, cy := int(math.Round(fx)), int(math.Round(fy))
		for y := max(0, cy-rad); y <= min(h-1, cy+rad); y++ {
			dy := float64(y) - fy
			for x := max(0, cx-rad); x <= min(w-1, cx+rad); x++ {
				dx := float64(x) - fx
				dens[y*w+x] += math.Exp(k * (dx*dx + dy*dy))
			}
		}
	}
	return dens
}

// proWarm is a yellow to orange to red ramp.
func proWarm(t float64) color.RGBA {
	if t < 0.5 {
		u := t / 0.5
		return color.RGBA{255, uint8(225 - 85*u), uint8(70 - 70*u), 255}
	}
	u := (t - 0.5) / 0.5
	return color.RGBA{uint8(255 - 75*u), uint8(140 - 130*u), uint8(10 * u), 255}
}

func proMix(a, b uint8, t float64) uint8 {
	return uint8(float64(a)*(1-t) + float64(b)*t)
}

func proWritePNG(path string, img image.Image) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	if err := png.Encode(f, img); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
