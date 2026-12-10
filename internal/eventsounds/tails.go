// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package eventsounds

import (
	"fmt"
	"strconv"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

// SOUND TAILS (ManifestVersion 27). A `snd!` tag's "Sound Tails" field (+0x94) is a tag reference
// to a `stai` tag, separate from the sound's own Wwise event. A `stai` body is ten back-to-back
// 28-byte `snd!` references, index 0..9 (the Library's decode, CONFIRMED by libtool there; Frag
// detonation snd! 22480118 -> stai 70b4f1dd, Plasma 79688a34 -> 439c15fd, M41 SPNKr a437f53b ->
// fab5deda). INFERRED (the Library's): the index is the acoustic-space index the `snde` tags carry
// (1 interior narrow, 3 interior medium, 4 interior large, 8 exterior reflective, 9 exterior open).
// Each tail sound is its own event (random container, 3.2 to 4.5 s takes), played at the blast
// position with its own chain gain and attenuation. UNREAD: when the engine fires it (every
// detonation, with or without a delay); the viewer starts it with the blast.

// The stai layout lives in internal/soundtags (tails.go), the one reader the blasts and the weapon
// shots (internal/footstepsounds) share; these names keep this package's own test readable.
const (
	soundTailsOff = soundtags.SoundTailsOff
	staiBodyOff   = soundtags.StaiBodyOff
	staiEntries   = soundtags.StaiEntries
	tagRefSize    = soundtags.TagRefSize
	refIDOff      = 8
	refGroupOff   = 20
	groupStai     = soundtags.GroupStai
	groupSnd      = soundtags.GroupSnd
)

// soundTails reads a snd! tag's Sound Tails reference (0 when it names none).
func soundTails(sndData []byte) uint32 { return soundtags.SoundTails(sndData) }

// staiSounds reads a stai tag's ten snd! references by index (0 for an empty entry).
func staiSounds(staiData []byte) [staiEntries]uint32 { return soundtags.StaiSounds(staiData) }

// tailStem is the stem a tail sound is written under (one per snd!, shared by every blast and
// every index that names it).
func tailStem(snd uint32) string { return fmt.Sprintf("tail_%08x", snd) }

// extractTails reads s.SoundTag's Sound Tails, extracts every tail sound it names once (each a
// one-layer stem: its event's whole random pool as the takes, at its node chain's gain, bus,
// reverb send and attenuation, like any layer) and lists them on s's Take by index. A tail whose
// tag, event or bank this install does not carry is skipped, never an error.
func extractTails(ix *himap.ModuleIndex, media *soundtags.Media, tagBanks map[uint32]*wwise.Bank, s Sound, outDir string, sounds map[string]Take, streams *wwise.StreamIndex, falloffOf func(*wwise.Bank, uint32) (string, bool), miss func(string)) (int, error) {
	parse := func(id uint32) *announcer.Tag {
		raw, err := ix.Extract(id)
		if err != nil {
			miss(fmt.Sprintf("%s: tag %08x not extracted: %v", s.Stem, id, err))
			return nil
		}
		t, err := announcer.ParseTag(raw)
		if err != nil {
			miss(fmt.Sprintf("%s: tag %08x not parsed: %v", s.Stem, id, err))
			return nil
		}
		return t
	}
	snd := parse(s.SoundTag)
	if snd == nil {
		return 0, nil
	}
	staiID := soundTails(snd.TagData())
	if staiID == 0 {
		d := snd.TagData()
		lo, hi := min(len(d), soundTailsOff), min(len(d), soundTailsOff+tagRefSize)
		miss(fmt.Sprintf("%s: snd! %08x names no Sound Tails (%d bytes, +0x94: % x)", s.Stem, s.SoundTag, len(d), d[lo:hi]))
		return 0, nil
	}
	stai := parse(staiID)
	if stai == nil {
		return 0, nil
	}
	written := 0
	tails := map[string]string{}
	for k, tid := range staiSounds(stai.TagData()) {
		if tid == 0 {
			continue
		}
		stem := tailStem(tid)
		if _, done := sounds[stem]; !done {
			t := parse(tid)
			if t == nil {
				continue
			}
			ev, bankTag, ok := soundtags.Event(t)
			if !ok {
				miss(fmt.Sprintf("%s: tail %08x names no event", s.Stem, tid))
				continue
			}
			if tagBanks[bankTag] == nil {
				bk, err := media.Bank(bankTag)
				if err != nil || bk == nil {
					miss(fmt.Sprintf("%s: tail %08x bank %08x not read: %v", s.Stem, tid, bankTag, err))
					continue
				}
				tagBanks[bankTag] = bk
			}
			n, err := extractLayered(tagBanks, nil, Sound{Stem: stem, Layers: []Layer{{Tag: bankTag, Event: ev, Takes: 64}}}, outDir, sounds, streams, falloffOf)
			if err != nil {
				return written, fmt.Errorf("tail %08x: %w", tid, err)
			}
			if n == 0 {
				miss(fmt.Sprintf("%s: tail %08x event %08x has no extractable media", s.Stem, tid, ev))
				continue
			}
			written += n
		}
		tails[strconv.Itoa(k)] = stem
	}
	if len(tails) > 0 {
		t := sounds[s.Stem]
		t.Tails = tails
		sounds[s.Stem] = t
	}
	return written, nil
}
