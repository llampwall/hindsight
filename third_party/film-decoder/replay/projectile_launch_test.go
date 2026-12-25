// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package replay

import "testing"

// LOCAL-CHANGE: the rifle fired back 100 ms before the rocket's first
// sample. Both pass the old time and XY gates. The rifle did not launch it.
func TestProjectileCrossfire(t *testing.T) {
	rocket := Shot{Slot: 2, Weapon: "0x71AB0A2C42C9679F", X: -15.31, Y: -5.8, H: 127.8, P: -11.2, T: 10, tUS: 330000}
	rifle := Shot{Slot: 1, Weapon: "0x6ACDC44D42C9679F", X: -17.44, Y: -2.55, H: 304.4, P: 3.1, T: 7, tUS: 246000}
	slow := &FullRateFlight{T: []int64{346, 17, 16}, X: []int32{-1590, -15, -14}, Y: []int32{-504, 17, 18}, Z: []int32{6230, -5, -4}}
	other := rocket
	other.Slot++
	parallel := rocket
	parallel.Slot++
	parallel.Weapon = rifle.Weapon
	unknown := parallel
	unknown.Weapon = ""
	returnFire := rifle
	returnFire.Weapon = rocket.Weapon
	away := rocket
	away.H = 300
	hydra := rocket
	hydra.Weapon = "0x767DB96D42C9679F"
	guided := hydra
	guided.SecondBarrel = true
	for _, tc := range []struct {
		name  string
		shots []Shot
		path  *FullRateFlight
		want  int
	}{
		{"opponent fires back", []Shot{rifle, rocket}, slow, 1},
		{"order independent", []Shot{rocket, rifle}, slow, 0},
		{"parallel rifle", []Shot{parallel, rocket}, slow, 1},
		{"opposing launchers", []Shot{returnFire, rocket}, slow, 1},
		{"two launchers", []Shot{rocket, other}, slow, -1},
		{"no track", []Shot{rifle, rocket}, nil, -1},
		{"no weapon", []Shot{rocket, unknown}, slow, -1},
		{"wrong way", []Shot{away, rifle}, slow, -1},
		{"alternate barrel", []Shot{guided, rifle}, slow, 0},
		{"wrong barrel", []Shot{hydra, rifle}, slow, -1},
		{"missing column", []Shot{rocket, rifle}, &FullRateFlight{T: slow.T, X: slow.X, Y: slow.Y}, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &assemblage{interval: 33, projCov: &ProjectileCoverage{}}
			a.opt.Labels.Keys = map[uint32]string{0x71ab0a2c: "rocket", 0x6acdc44d: "rifle", 0x767db96d: "hydra"}
			a.opt.Labels.LaunchSpeeds = map[string][2]float32{"rocket": {12}, "rifle": {480}, "hydra": {50, 13}}
			a.doc.Shots = tc.shots
			a.doc.Projectiles = []Projectile{{T0: 10, t0US: 346000, P: [][3]float32{{0, -15.9, -5.04}, {1, -16.19, -4.69}}, FullRate: tc.path}}
			a.lierLesProjectilesAuxTirs()
			if got := lienDe(a.doc.Projectiles[0]); got != tc.want {
				t.Errorf("shot=%d want %d", got, tc.want)
			}
			if tc.want >= 0 && (a.projCov.ShotLinked != 1 || a.projCov.ShotAmbiguous != 0) {
				t.Errorf("coverage %+v", a.projCov)
			}
		})
	}
}
