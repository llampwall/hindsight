// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// The three backfills the build routes start (charms, Forge probes, game variant) fetch with a
// client chosen by a package variable. In a host they must use the host's transport and tokens,
// never the sign-in file a data folder shared with the standalone app may hold.
func TestBackfillsUseTheHostsNetworkOnly(t *testing.T) {
	dir := t.TempDir()
	tokens := filepath.Join(dir, "auth", "tokens.dat")
	if err := os.MkdirAll(filepath.Dir(tokens), 0o755); err != nil {
		t.Fatal(err)
	}
	body := []byte("not a real credentials file")
	if err := os.WriteFile(tokens, body, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-48 * time.Hour).Truncate(time.Second)
	if err := os.Chtimes(tokens, old, old); err != nil {
		t.Fatal(err)
	}
	tr := &recordingTransport{}
	x := openWith(t, Options{
		DataDir:    dir,
		HTTPClient: &http.Client{Transport: tr},
		Credentials: func(context.Context) (Credentials, error) {
			return Credentials{Spartan: "spartan-token", Clearance: "clearance-id"}, nil
		},
	})
	root := x.h.root
	for name, get := range map[string]func(context.Context, *store.Root) (*haloapi.Client, error){
		"charms": charmsBackfillClient, "forge probes": forgeProbesClient, "game variant": gameVariantClient,
	} {
		api, err := get(context.Background(), root)
		if err != nil || api == nil {
			t.Fatalf("%s client: %v, want the host's", name, err)
		}
		_, _ = api.GameCMSFile(context.Background(), "x.json")
	}
	tr.mu.Lock()
	n := len(tr.reqs)
	for _, r := range tr.reqs {
		if r.Header.Get("x-343-authorization-spartan") != "spartan-token" {
			t.Errorf("request %s carries tokens that are not the host's", r.URL)
		}
	}
	tr.mu.Unlock()
	if n < 3 {
		t.Errorf("%d requests through the host's transport, want one per client", n)
	}
	got, err := os.ReadFile(tokens)
	if err != nil || !bytes.Equal(got, body) {
		t.Errorf("tokens.dat changed: %q, %v", got, err)
	}
	if fi, err := os.Stat(tokens); err != nil || !fi.ModTime().Equal(old) {
		t.Errorf("tokens.dat date changed: %v, %v", fi, err)
	}

	// Without a network lent, they do nothing.
	x.Close(time.Second)
	y := openWith(t, Options{DataDir: dir})
	for name, get := range map[string]func(context.Context, *store.Root) (*haloapi.Client, error){
		"charms": charmsBackfillClient, "forge probes": forgeProbesClient, "game variant": gameVariantClient,
	} {
		if _, err := get(context.Background(), y.h.root); !errors.Is(err, ErrNoNetwork) {
			t.Errorf("%s client without a network: %v, want ErrNoNetwork", name, err)
		}
	}
	got, _ = os.ReadFile(tokens)
	if !bytes.Equal(got, body) {
		t.Error("tokens.dat changed without a network")
	}
}

// apiClientCallers are the files that may call apiClient, and why none of them is a path of the
// host. A new caller fails the test: decide there whether the host reaches it, and if it does,
// bind it to Host.api in open() like the three clients above.
var apiClientCallers = map[string]string{
	"fetch.go":             "the definition and the command-line `matches` and `fetch`",
	"fetch_gamevariant.go": "the command-line game-variant command",
	"remote_routes.go":     "the standalone app's remote jobs, routes the host denies",
	"charms_backfill.go":   "default client, replaced by open()",
	"serve_forgeprobes.go": "default client, replaced by open()",
	"serve_placed.go":      "default client, replaced by open()",
}

// A guard against a return to apiClient (the sign-in file and a transport of the package's own)
// from the host's path. A test, not a generator rule, because the generator copies the app's
// files unchanged and cannot tell the host's path from the app's: the hand-written host.go
// replaces the defaults, and this test fails when a file the list does not know calls apiClient,
// or when open() stops binding the three defaults to the host's own client.
func TestNoApiClientOnTheHostsPath(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(src, []byte("apiClient(")) || bytes.Contains(src, []byte("authClient(")) {
			if _, known := apiClientCallers[f]; !known {
				t.Errorf("%s calls apiClient or authClient: say in apiClientCallers why the host never reaches it", f)
			}
		}
	}
	host, err := os.ReadFile("host.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"charmsBackfillClient", "forgeProbesClient", "gameVariantClient"} {
		if !bytes.Contains(host, []byte(v+" = ")) {
			t.Errorf("host.go does not bind %s to the host's client", v)
		}
	}
}
