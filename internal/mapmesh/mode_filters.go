// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

// mode_filters.go: the `.mvar` mode labels a match's game mode activates, for the variant object
// layer (himap.FiltresMode). A variant object that carries `<mode>_include` exists only in that
// mode; one that carries `<mode>_exclude` does not exist in it. The mode is the one the match
// DECLARES (decfilm.DeclaredMode.Mode, read by build.StoredDeclaredMode from its
// GameVariantCategory and its film's own game variant), never a word of its display name.
//
// `ctf_neutral` (the neutral flag variant's stand) is not activated: nothing the match declares
// tells One Flag from CTF (same category 15, the same option set, the same option values as
// Ranked CTF), so it is left to the film's flag births (`flag_neutral.go`). It was activated only
// by the words "neutral flag" in a name, which no cached match carries ("BTB:One Flag CTF").

import (
	"sort"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// modeLabelStems: the label stems (`<stem>_include`, `<stem>_exclude`) each declared mode
// activates. King of the Hill has no stem: its include label is known only by its hash
// (mapvar.LabelHashHillInclude).
var modeLabelStems = map[string]struct {
	stems []string
	hill  bool
}{
	decfilm.ModeCTF:          {stems: []string{"ctf"}},
	decfilm.ModeStrongholds:  {stems: []string{"strongholds"}},
	decfilm.ModeOddball:      {stems: []string{"oddball"}},
	decfilm.ModeKOTH:         {hill: true},
	decfilm.ModeLandGrab:     {stems: []string{"landgrab"}},
	decfilm.ModeStockpile:    {stems: []string{"stockpile"}},
	decfilm.ModeExtraction:   {stems: []string{"extraction"}},
	decfilm.ModeAssault:      {stems: []string{"assault"}},
	decfilm.ModeInfection:    {stems: []string{"infection"}},
	decfilm.ModeElimination:  {stems: []string{"elimination"}},
	decfilm.ModeTotalControl: {stems: []string{"totalcontrol"}},
	decfilm.ModeFirefight:    {stems: []string{"firefight"}},
}

// ModeFilters returns the mode labels the declared mode activates. A mode without objective
// objects (Slayer) or an undeclared one ("") activates none: the layer then holds no object
// that only exists in some mode.
func ModeFilters(mode string) himap.FiltresMode {
	f := himap.FiltresMode{Inclus: map[int32]bool{}, Exclus: map[int32]bool{}}
	m, ok := modeLabelStems[mode]
	if !ok {
		return f
	}
	for _, s := range m.stems {
		f.Inclus[mapvar.LabelHash(s+"_include")] = true
		f.Exclus[mapvar.LabelHash(s+"_exclude")] = true
	}
	if m.hill {
		f.Inclus[mapvar.LabelHashHillInclude] = true
	}
	return f
}

// ModeKey is the key the mode filters know a declared mode by: the mode itself when it has a stem
// (modeLabelStems), else "" (Slayer, an undeclared or unknown mode), which activates none.
func ModeKey(mode string) string {
	if _, ok := modeLabelStems[mode]; ok {
		return mode
	}
	return ""
}

// ModesWithout lists the mode keys (ModeKey: every declared mode with a stem, and "" for a match
// whose mode activates none) whose matches do not create the variant object o (FiltresMode.Ecarte:
// an include label of other modes only, or an exclude label of that mode), sorted; nil when every
// mode creates it. The Forge object effects carry it so a match serves only the effects of objects
// its own mode creates (handleMeshEffect).
func ModesWithout(o mapvar.Object) []string {
	if len(o.Labels) == 0 {
		return nil
	}
	var out []string
	if ModeFilters("").Ecarte(o) {
		out = append(out, "")
	}
	for mode := range modeLabelStems {
		if ModeFilters(mode).Ecarte(o) {
			out = append(out, mode)
		}
	}
	sort.Strings(out)
	return out
}
