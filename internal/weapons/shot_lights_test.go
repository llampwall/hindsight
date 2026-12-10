// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

import (
	"context"
	"encoding/json"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
	"strings"
	"testing"
)

func TestShotLightWriting(t *testing.T) {
	parts := []library.EffectPart{{ID: 42, Group: "gldf", Event: 2, Location: 5, Duration: [2]float32{2, 3}, Offset: [3]float32{1, 2, 3}}, {ID: 43, Group: "efge"}}
	lights := readShotLights(context.Background(), &library.ParticleEffect{Parts: parts}, func(id uint32) (*library.CheapLight, error) {
		if id != 42 {
			t.Fatalf("unexpected tag %d", id)
		}
		return &library.CheapLight{Intensity: library.LightFunction{Function: library.MappingFunction{Type: 1, Min: 4, Max: 4}}}, nil
	})
	if len(lights) != 1 || lights[0].Event != 2 || lights[0].Location != "00000005" || lights[0].Offset != [3]float32{1, 2, 3} {
		t.Fatalf("lights: %+v", lights)
	}
	b, err := json.Marshal(ShotEffect{Systems: []IdleSystem{}, Lights: lights})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"lights":[`, `"light":"0000002a"`, `"intensity":{`, `"min":4`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("missing %s in %s", want, b)
		}
	}
}

func TestShotLightEventStarts(t *testing.T) {
	pe := &library.ParticleEffect{Systems: []library.ParticleSystem{
		{Event: 0, EventDelay: [2]float32{0.25}, EventDuration: [2]float32{2}},
		{Event: 1, EventDelay: [2]float32{0.5}, EventDuration: [2]float32{1}},
	}, Parts: []library.EffectPart{{ID: 1, Group: "gldf", Event: 1}}}
	read := func(uint32) (*library.CheapLight, error) { return &library.CheapLight{}, nil }
	if got := readShotLights(context.Background(), pe, read)[0].Start; got != 2.75 {
		t.Fatalf("sequential start %v", got)
	}
	pe.LodFlags = library.LodEventsParallel
	if got := readShotLights(context.Background(), pe, read)[0].Start; got != 0.5 {
		t.Fatalf("parallel start %v", got)
	}
}

// TestSystemEventStarts: a system starts at its event's start, as the event's lights do (the camo's
// hand sprite and light both 0.4 s in), and the start is written only when it is not 0.
func TestSystemEventStarts(t *testing.T) {
	pe := &library.ParticleEffect{LodFlags: library.LodEventsParallel, Systems: []library.ParticleSystem{
		{Event: 0, EventDuration: [2]float32{1}},
		{Event: 1, EventDelay: [2]float32{0.4, 0.4}, EventDuration: [2]float32{1.5}},
	}}
	systems := []IdleSystem{{Event: 0}, {Event: 1}, {Event: 1}}
	withEventStarts(systems, pe)
	if systems[0].EventStart != 0 || systems[1].EventStart != 0.4 || systems[2].EventStart != 0.4 {
		t.Fatalf("parallel starts %v %v %v", systems[0].EventStart, systems[1].EventStart, systems[2].EventStart)
	}
	pe.LodFlags = 0
	withEventStarts(systems, pe)
	if systems[1].EventStart != 1.4 {
		t.Fatalf("sequential start %v", systems[1].EventStart)
	}
	b, err := json.Marshal(systems[:2])
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(b), `"eventStart":`); n != 1 || !strings.Contains(string(b), `"eventStart":1.4`) {
		t.Errorf("eventStart written %d times: %s", n, b)
	}
}
