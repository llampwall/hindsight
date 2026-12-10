// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// host.go - the entries a host process calls into the generated server. Written by hand:
// tools/genhostserver never touches it. It reaches the generated code only through names that
// code already declares, so a merge that renames one of them fails the build here, not at run
// time.
//
// A Host is the scene's server for a host process: the routes the scene's page reads (and no
// sign-in, match list, fetch, export or update route; see tools/genhostserver/routes.txt),
// over a data folder the host chose, with the Halo API read through the HTTP client and the
// sign-in the host lends (Options.HTTPClient, Options.Credentials): the package opens no
// transport of its own.
//
// One Host per process: the generated code keeps process state (pose and callout caches, the
// early-match set), so Open refuses a second Host until the first is closed.
package hostserver

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// The states a Host reports for a match's builds: the runner's own states plus StateUnavailable.
const (
	StateAbsent      = string(meshjobs.StateAbsent)
	StateQueued      = string(meshjobs.StateQueued)
	StateBuilding    = string(meshjobs.StateBuilding)
	StateReady       = string(meshjobs.StateReady)
	StateOutdated    = string(meshjobs.StateOutdated)
	StateFailed      = string(meshjobs.StateFailed)
	StateUnavailable = "unavailable"
)

// ErrMapUnknown is Register's refusal of a match whose map no table or catalog recognises (it
// matches under errors.Is); it also stands in Status.Err of such a match, which has no summary
// to build from.
var ErrMapUnknown = refdata.ErrMapUnknown

// ErrOpen is Open's refusal while another Host of this process is open.
var ErrOpen = errors.New("a host is already open in this process")

var hostOpen atomic.Bool

// Options is what Open needs.
type Options struct {
	// DataDir is the data folder the host chose.
	DataDir string
	// Game is the game's deploy root. Empty means no game: nothing is built.
	Game string
	// HTTPClient carries every request the package makes to the Halo API. It is the host's own
	// (its network guard, its proxy, its limits); the package never builds a transport. Nil means
	// no network access: Register and the nameplate reads fail with ErrNoNetwork before any request.
	HTTPClient *http.Client
	// Credentials returns the host's sign-in tokens for one call. It is called at each Register
	// and each nameplate read, with that call's context, so a rotated token is picked up and the
	// host can tell from the context whose tokens to give. Nil means no network access.
	Credentials func(ctx context.Context) (Credentials, error)
	// AllowOrigin decides whether a state-changing request may come from its Origin. Nil keeps
	// the standalone app's rule (no Origin, or a loopback one).
	AllowOrigin func(*http.Request) bool
}

// Credentials are the two tokens the Halo services read from a signed-in player.
type Credentials struct {
	// Spartan is the Spartan token (x-343-authorization-spartan).
	Spartan string
	// Clearance is the flight clearance id (343-clearance).
	Clearance string
}

// ErrNoNetwork is the failure of a read of the Halo API when the host lent no HTTP client or no
// credentials.
// ErrGameNotFound is the failure of the libraries' preparation when Options.Game is not a folder.
var ErrGameNotFound = errors.New("host: game install not found")

var ErrNoNetwork = errors.New("host: no HTTP client or credentials for the Halo API")

// Match is a match to register.
type Match struct {
	ID string
	// MapName names a map the identity table does not hold (a community map).
	MapName string
	// ModeName names the game mode when the stats carry none.
	ModeName string
	// Chunk0 is the first chunk of the film, decompressed.
	Chunk0 []byte
}

// Status is the state of a match's builds at one quality: its map and, when it has one, its
// variant layer.
type Status struct {
	State    string
	Progress float64
	Error    string
	// Err is ErrMapUnknown for a match whose last Register was refused for its map.
	Err error
}

// Host is the server mounted by a host process.
type Host struct {
	h       serverHandlers
	jobs    *meshjobs.Runner // nil without a game root
	httpc   *http.Client
	creds   func(ctx context.Context) (Credentials, error)
	game    string
	allow   func(*http.Request) bool
	handler http.Handler
	closed  atomic.Bool
	// unbind puts back the backfill clients open() replaced.
	unbind func()
	// gameMissing is set by PrepareLibraries when Options.Game is not a folder.
	gameMissing atomic.Pointer[error]
	// refused holds, by match id, the map-unknown refusal of the match's last Register.
	refused sync.Map
}

// Open builds the server over o.DataDir and starts its build queue.
func Open(o Options) (*Host, error) {
	if o.DataDir == "" {
		return nil, errors.New("host: no data folder")
	}
	if !hostOpen.CompareAndSwap(false, true) {
		return nil, ErrOpen
	}
	x, err := open(o)
	if err != nil {
		hostOpen.Store(false)
		return nil, err
	}
	return x, nil
}

func open(o Options) (*Host, error) {
	root, err := store.New(o.DataDir)
	if err != nil {
		return nil, err
	}
	labelCat, err := weapons.LoadLabelCatalog()
	if err != nil {
		return nil, err
	}
	weaponKeys := weaponCatalogFor(root, "")
	var jobs *meshjobs.Runner
	if o.Game != "" {
		if jobs, err = meshJobsFor(root, o.Game, weaponKeys); err != nil {
			return nil, err
		}
		jobs.Start()
	}
	h := serverHandlers{
		root: root, jobs: jobs, weapKeys: weaponKeys, labelCat: labelCat,
		coatingsSetup: &coatingsSetupJob{game: o.Game}, game: o.Game,
		poses: newPoseStore(root, hostPoseSource(o.Game)),
	}
	if o.Game != "" {
		h.callouts = newCalloutsSource(root.Dir())
		h.callouts.game = o.Game
	}
	x := &Host{h: h, jobs: jobs, httpc: o.HTTPClient, creds: o.Credentials, game: o.Game, allow: o.AllowOrigin}
	x.h.nameplates = x.nameplateSource()
	x.unbind = x.bindBackfills()
	h = x.h
	x.handler = x.originGuard(h.buildHostMux())
	return x, nil
}

// bindBackfills makes the three backfills the build routes start (charms, Forge probes, game
// variant) fetch through the host's client and tokens. Their defaults read the sign-in file of the
// data folder, refresh its token with a client of their own and rewrite the file: a folder shared
// with the standalone app would then be changed, and a request would leave the host's network.
// Without a network lent they fail with ErrNoNetwork, which skips the backfill quietly. The
// returned function puts the defaults back.
func (x *Host) bindBackfills() func() {
	oldCharms, oldProbes, oldVariant := charmsBackfillClient, forgeProbesClient, gameVariantClient
	own := func(ctx context.Context, _ *store.Root) (*haloapi.Client, error) { return x.api(ctx) }
	charmsBackfillClient = own
	forgeProbesClient = own
	gameVariantClient = own
	return func() { charmsBackfillClient, forgeProbesClient, gameVariantClient = oldCharms, oldProbes, oldVariant }
}

// noGamePoses is the pose source of a host without a game.
type noGamePoses struct{}

func (noGamePoses) List(context.Context) ([]mapmesh.Pose, error) { return nil, errGameUnavailable }
func (noGamePoses) GLB(context.Context, string) ([]byte, error)  { return nil, errGameUnavailable }

func hostPoseSource(game string) poseSource {
	if game == "" {
		return noGamePoses{}
	}
	return &gamePoseSource{game: game}
}

// Handler is the routes the scene's page reads, bound to /api/... and /static/... paths.
func (x *Host) Handler() http.Handler { return x.handler }

// originGuard applies the host's origin rule to state-changing requests, then hands the request
// on without its Origin header: the generated routes would otherwise apply their own loopback
// rule a second time (originAllowed is a plain function, not a field the host can set).
func (x *Host) originGuard(next http.Handler) http.Handler {
	if x.allow == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			if !x.allow(r) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_refused"})
				return
			}
			r = r.Clone(r.Context())
			r.Header.Del("Origin")
		}
		next.ServeHTTP(w, r)
	})
}

// Register stores a match the host knows so its map and variant layer can be built: the stats,
// the map variant and the players' customization, read through Options.HTTPClient with the tokens of Options.Credentials, then a summary
// named after the map the film's first chunk identifies. It copies no film and decodes nothing.
func (x *Host) Register(ctx context.Context, m Match) error {
	if !store.MatchIDValid(m.ID) {
		return fmt.Errorf("register: invalid match id %q", m.ID)
	}
	if len(m.Chunk0) == 0 {
		return fmt.Errorf("register %s: no film chunk", m.ID)
	}
	api, err := x.api(ctx)
	if err != nil {
		return fmt.Errorf("register %s: %w", m.ID, err)
	}
	root := x.h.root
	// A failure removes what this call wrote, unless the match was registered before it: its
	// files are then the earlier registration's.
	_, statErr := os.Lstat(filepath.Join(root.MatchesDir(), m.ID))
	fresh := errors.Is(statErr, os.ErrNotExist)
	fail := func(err error) error {
		if fresh {
			x.discard(m.ID)
		}
		return err
	}
	if err := fetchArtifacts(ctx, root, api, m.ID); err != nil {
		return fail(fmt.Errorf("register %s: match data: %w", m.ID, err))
	}
	if err := nameGameMode(root, m.ID, m.ModeName); err != nil {
		slog.Warn("register: the host's game mode name was not recorded", "match_id", m.ID, "err", err)
	}
	meta, err := summaryOfChunk0(root, m)
	if err != nil {
		fail(nil)
		x.noteRefusal(m.ID, err)
		return err
	}
	meta = completeSummary(root, meta)
	if err := root.SaveMatchMeta(m.ID, meta); err != nil {
		return fail(fmt.Errorf("register %s: summary: %w", m.ID, err))
	}
	x.refused.Delete(m.ID)
	return nil
}

// discard removes the files a failed Register wrote for match id. A removal that fails is logged:
// the registration's own error is the one the host needs.
func (x *Host) discard(id string) {
	if _, err := x.RemoveMatch(id); err != nil {
		slog.Warn("register: the files of the failed registration were not removed", "match_id", id, "err", err)
	}
}

// noteRefusal remembers a map-unknown refusal of match id (any other failure is not remembered:
// it says nothing of the match, and the host may simply ask again).
func (x *Host) noteRefusal(id string, err error) {
	if errors.Is(err, ErrMapUnknown) {
		x.refused.Store(id, err)
	}
}

// summaryOfChunk0 is the summary a registration writes from the film's first chunk: the map the
// film names, with its module, read by the same function a decode's report is (the identity
// table, then the match's own map link, then the Forge canvas of its stored map variant; the
// host's Match.MapName is the override when the film's map is in none). The players and the
// length are not in the film's first chunk; completeSummary adds them from the stored stats.
func summaryOfChunk0(root *store.Root, m Match) (store.Match, error) {
	in := build.Input{MatchMap: storedMapLink(root, m.ID), ForgeMap: storedForgeMap(root, m.ID)}
	ident, err := build.IdentityOfChunk0(in, m.Chunk0)
	if err != nil && m.MapName != "" {
		in.MapName = m.MapName
		var named error
		if ident, named = build.IdentityOfChunk0(in, m.Chunk0); named == nil {
			err = nil
		}
	}
	if err != nil {
		return store.Match{}, fmt.Errorf("register %s: map identity: %w", m.ID, err)
	}
	if ident.MapModule == "" {
		return store.Match{}, fmt.Errorf("register %s: the film names no map module: %w", m.ID, ErrMapUnknown)
	}
	return store.Match{
		MatchID: m.ID, MapName: ident.MapName, MapAssetID: ident.MapAssetID, MapModule: ident.MapModule,
		Build: ident.Build, ImportedAt: time.Now().UTC().Format(time.RFC3339),
	}, nil
}

// api builds the Halo API client for one call: the host's HTTP client, the host's tokens. The
// client is never built without the host's transport (haloapi.New(nil, ...) would open its own).
func (x *Host) api(ctx context.Context) (*haloapi.Client, error) {
	if x.httpc == nil || x.creds == nil {
		return nil, ErrNoNetwork
	}
	c, err := x.creds(ctx)
	if err != nil {
		return nil, err
	}
	return haloapi.New(x.httpc, haloapi.DefaultEndpoints, c.Spartan, c.Clearance), nil
}

// builds are the runner keys a match's status reads at quality q.
func (x *Host) builds(id string, q meshjobs.Quality) ([]string, bool) {
	if !store.MatchIDValid(id) {
		return nil, false
	}
	meta, err := x.h.root.MatchMeta(id)
	if err != nil || meta.MapModule == "" {
		return nil, false
	}
	keys := []string{meshjobs.JobKey(meshKeyOf(meta), q)}
	if hasMatchMvar(x.h.root, id) {
		keys = append(keys, variantJobKey(id, q))
	}
	return keys, true
}

// Prepare queues the match's builds at quality q and answers the state at once. High goes ahead
// of the queue (a player waiting); Standard queues behind it.
func (x *Host) Prepare(id string, q meshjobs.Quality) Status {
	if keys, ok := x.builds(id, q); ok && x.jobs != nil {
		for _, key := range keys {
			if q == meshjobs.QualityHigh {
				x.jobs.EnqueueFirst(key)
			} else {
				x.jobs.Enqueue(key)
			}
		}
	}
	return x.Status(id, q)
}

// Cancel takes the match's builds at quality q out of the queue and cancels the one that runs.
func (x *Host) Cancel(id string, q meshjobs.Quality) Status {
	if keys, ok := x.builds(id, q); ok && x.jobs != nil {
		for _, key := range keys {
			x.jobs.Cancel(key)
		}
	}
	return x.Status(id, q)
}

// Status is the state of the match's builds at quality q.
func (x *Host) Status(id string, q meshjobs.Quality) Status {
	keys, ok := x.builds(id, q)
	if !ok {
		if err, refused := x.refused.Load(id); refused {
			return Status{State: StateFailed, Error: err.(error).Error(), Err: ErrMapUnknown}
		}
		return Status{State: StateAbsent, Error: "match not registered"}
	}
	var snaps []meshjobs.Snapshot
	for _, key := range keys {
		if x.jobs != nil {
			snaps = append(snaps, x.jobs.Snapshot(key))
			continue
		}
		state := meshjobs.StateAbsent
		if jobModuleReady(x.h.root, key) {
			state = meshjobs.StateReady
		}
		snaps = append(snaps, meshjobs.Snapshot{ModuleKey: key, State: state})
	}
	return aggregateStatus(snaps, x.jobs == nil)
}

// aggregateStatus folds the builds of one match into one status: building or queued while any
// is, else failed, else outdated, else absent (unavailable with no runner), ready only when
// every build is.
func aggregateStatus(snaps []meshjobs.Snapshot, noRunner bool) Status {
	has := map[meshjobs.State]bool{}
	var progress float64
	var failure string
	for _, s := range snaps {
		has[s.State] = true
		if s.State == meshjobs.StateReady {
			progress++
		} else {
			progress += s.Progress
		}
		if s.State == meshjobs.StateFailed && failure == "" {
			failure = s.Error
		}
	}
	out := Status{Progress: progress / float64(len(snaps))}
	switch {
	case has[meshjobs.StateBuilding]:
		out.State = StateBuilding
	case has[meshjobs.StateQueued]:
		out.State = StateQueued
	case has[meshjobs.StateFailed]:
		out.State, out.Error = StateFailed, failure
	case has[meshjobs.StateOutdated]:
		out.State = StateOutdated
	case has[meshjobs.StateAbsent] || has[meshjobs.StateCancelled]:
		out.State = StateAbsent
		if noRunner {
			out.State = StateUnavailable
		}
	default:
		out.State = StateReady
	}
	return out
}

// PrepareLibraries queues the one-time libraries the scene reads, those not already built. It
// never blocks and does nothing without a game.
func (x *Host) PrepareLibraries() {
	if x.jobs == nil {
		slog.Info("host: no game root, libraries not prepared")
		return
	}
	if !weaponicons.GameRootFound(x.game) {
		err := fmt.Errorf("%w: %s", ErrGameNotFound, x.game)
		x.gameMissing.Store(&err)
	}
	root := x.h.root
	runServeStartup(x.jobs, func(module string) bool { return jobModuleReady(root, module) }, root, x.game, func() { x.h.startCoatingsSetup() })
}

// Close stops the build queue, giving a running build grace to stop, and lets another Host be
// opened. A second Close of the same Host does nothing.
func (x *Host) Close(grace time.Duration) {
	if !x.closed.CompareAndSwap(false, true) {
		return
	}
	if x.jobs != nil {
		x.jobs.Stop(grace)
	}
	if x.unbind != nil {
		x.unbind()
	}
	hostOpen.Store(false)
}

// nameplateSource reads the nameplate themes through the host's client, like the app's own
// (newServerHandlers); without a client every read fails and the route answers its error.
func (x *Host) nameplateSource() *nameplateSource {
	s := newNameplateSource(func(ctx context.Context, rel string) ([]byte, error) {
		api, err := x.api(ctx)
		if err != nil {
			return nil, err
		}
		return api.GameCMSFile(ctx, rel)
	})
	s.drawer = &lazyEmblemDrawer{}
	return s
}

// libraryJobs are the runner keys of the one-time libraries the scene reads, in the order the
// startup queues them.
var libraryJobs = []string{
	meshjobs.JobWeaponIcons, meshjobs.JobHudIcons, meshjobs.JobRanks, meshjobs.JobBackdrop,
	meshjobs.JobAnnouncer, meshjobs.JobWeapons, meshjobs.JobFirstPerson, meshjobs.JobSpartanPieces,
}

// LibrariesStatus is the state of the libraries' first build as one status (the states of
// Status: absent until PrepareLibraries has queued them, unavailable without a game) with the
// mean progress of the libraries. The coatings setup, which queues three of them when it ends,
// reads as building while it runs.
func (x *Host) LibrariesStatus() Status {
	if p := x.gameMissing.Load(); p != nil {
		return Status{State: StateFailed, Error: (*p).Error(), Err: *p}
	}
	snaps := make([]meshjobs.Snapshot, 0, len(libraryJobs))
	for _, key := range libraryJobs {
		if x.jobs != nil {
			snaps = append(snaps, x.jobs.Snapshot(key))
			continue
		}
		state := meshjobs.StateAbsent
		if jobModuleReady(x.h.root, key) {
			state = meshjobs.StateReady
		}
		snaps = append(snaps, meshjobs.Snapshot{ModuleKey: key, State: state})
	}
	return librariesStatus(snaps, x.jobs == nil, x.coatingsSetupRunning())
}

// coatingsSetupRunning says whether the coatings setup job is running.
func (x *Host) coatingsSetupRunning() bool {
	j := x.h.coatingsSetup
	if j == nil {
		return false
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.active
}

// librariesStatus folds the libraries' builds into one status: aggregateStatus, except that a
// running coatings setup makes it building.
func librariesStatus(snaps []meshjobs.Snapshot, noRunner, setupRunning bool) Status {
	out := aggregateStatus(snaps, noRunner)
	if setupRunning && out.State != StateUnavailable {
		out.State, out.Error = StateBuilding, ""
	}
	return out
}
