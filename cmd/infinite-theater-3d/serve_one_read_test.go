// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"os"
	"testing"
)

// TestContextFromTheDocumentInHand — a caller that has the document decoded gets the context the stored one
// gives (the kickoff, a bot's name, a kill's weapon among several sharing a damage source), with no read of
// the store's file.
func TestContextFromTheDocumentInHand(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	raw := gzipJSON(t, []byte(`{"t0FilmMs":12000,"originMs":2000,"frameIntervalMs":100,
		"roster":[{"name":"Guilty [bot]","bid":"bid(3.0)"}],
		"tracks":[{"slot":5,"xuid":"1","startFrame":0,"endFrame":0}],
		"shots":[{"slot":5,"t":279,"weapon":"0x6ACDC44D00000000"}],
		"killCauses":[{"feedMs":30000,"killer":"1","victim":"2","category":"Headshot"},{"feedMs":11000,"killer":"1","victim":"bid(3.0)"}]}`))
	if err := root.WriteFile(path, raw); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, "abc", "kill-details.json"), []byte(`[{"time_ms":30000,"killer":"1","weapon_key":"hinf_bandit"}]`)); err != nil {
		t.Fatal(err)
	}
	asJSON := func(v contextJSON, err error) string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	stored := asJSON(buildContext(root, "abc", ""))
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		t.Fatal(err)
	}
	// The film a caller hands over is not read again: a document that no longer opens changes nothing.
	if err := os.WriteFile(path, []byte("not a document"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := asJSON(buildContextFrom(contextFilmOf(root, "abc", doc), "")); got != stored {
		t.Errorf("from the document in hand:\n%s\nfrom the stored one:\n%s", got, stored)
	}
	if doc.T0FilmMs == nil || *doc.T0FilmMs != 12000 {
		t.Errorf("t0 = %v", doc.T0FilmMs)
	}
}