// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package theater is the 3D scene's server, for a host process that mounts it.
//
// A host opens one Host over a data folder it chose, registers the matches it knows, asks for
// their maps and map objects to be built, and serves Host.Handler under a path prefix of its
// own. The handler answers the routes the scene's page reads (the match's map and object
// layers, the weapon, first-person and armor libraries, the sounds and the named areas) and no
// other: no sign-in, no match list, no download. The page and this server must come from the
// same version of the fork; the protocol between them is not a contract of this package.
//
// The host lends the package its network: the HTTP client every read of the Halo API goes
// through and the sign-in tokens of the call (Config.HTTPClient, Config.Credentials). The
// package never signs in and never opens a transport of its own. The film is not decoded here:
// Register reads the map's identity from the film's first chunk and stores the data the builds
// need, nothing else.
//
// One Host exists per process. The builds read the game files under Config.GameRoot.
package theater

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/hostserver"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
)

// Credentials are the two tokens the Halo services read from a signed-in player.
type Credentials = hostserver.Credentials

// Config is what Open needs.
type Config struct {
	// DataDir is the folder the host chose for the scene's files: the registered matches, the
	// built maps and map objects, and the libraries. It is created when absent.
	DataDir string
	// GameRoot is the game's deploy folder. Empty means no game: nothing is built, a build
	// already on disk is served, and the state of any other reads StateUnavailable.
	GameRoot string
	// HTTPClient carries every request to the Halo API. It is the host's own, with its network
	// guard and limits; the package builds no transport. Nil: the package cannot read the API,
	// and Register fails.
	HTTPClient *http.Client
	// Credentials gives the sign-in tokens for one call. It is called at each Register with
	// that call's context, so the host can give the tokens of the player the call is for and a
	// rotated token is picked up. Nil: as for a nil HTTPClient.
	Credentials func(ctx context.Context) (Credentials, error)
	// AllowOrigin decides whether a state-changing request may come from the Origin it carries.
	// Nil keeps the rule of the standalone app: no Origin, or a loopback one.
	AllowOrigin func(*http.Request) bool
}

// Match is a match to register.
type Match struct {
	// ID is the match id.
	ID string
	// MapName and ModeName are the display names the host knows. The map name names a map the
	// built-in table does not hold; the mode name is used when the stats carry none.
	MapName  string
	ModeName string
	// Chunk0 is the first chunk of the film, decompressed, read by the host from its archive.
	Chunk0 []byte
}

// Quality is the texture quality of a build.
type Quality string

// The qualities a build can be asked in.
const (
	QualityStandard Quality = "standard"
	QualityHigh     Quality = "high"
)

// The states of a match's builds.
const (
	// StateAbsent: not built and not queued, or the match is not registered.
	StateAbsent = hostserver.StateAbsent
	// StateQueued: waiting behind other builds.
	StateQueued = hostserver.StateQueued
	// StateBuilding: a build is running.
	StateBuilding = hostserver.StateBuilding
	// StateReady: every build of the match is on disk and current.
	StateReady = hostserver.StateReady
	// StateOutdated: built in an older format; asking again rebuilds it.
	StateOutdated = hostserver.StateOutdated
	// StateFailed: a build failed; Status.Error says why.
	StateFailed = hostserver.StateFailed
	// StateUnavailable: nothing is built and nothing can be, because Config.GameRoot is empty.
	StateUnavailable = hostserver.StateUnavailable
)

// Status is the state of a match's builds at one quality: its map and, when it has one, its
// map object layer.
type Status struct {
	// State is one of the State constants.
	State string
	// Progress is the fraction done, 0 to 1.
	Progress float64
	// Error is why a build failed, or why the match reads absent although it was asked for.
	Error string
	// Err is the typed cause of Error when there is one, so a host need not read the text: it is
	// ErrMapUnknown (State StateFailed) for a match whose last Register was refused because its map
	// is not recognised, until the match is registered again or removed. Nil otherwise.
	Err error
}

// ErrMapUnknown is Register's error, matched with errors.Is, when the map of the match is not
// recognised: the film's map is in no table the scene holds and the host's Match.MapName names none
// that is, or the film names no map. Nothing of the match is stored. The match's Status then reads
// StateFailed with Status.Err set to it.
var ErrMapUnknown = hostserver.ErrMapUnknown

// ErrGameNotFound is LibrariesStatus's Err, with State StateFailed, once PrepareLibraries ran
// with a Config.GameRoot that is not a folder: no library can be built. Error names the folder.
var ErrGameNotFound = hostserver.ErrGameNotFound

// ErrAlreadyOpen is Open's error while another Host of this process is open.
var ErrAlreadyOpen = errors.New("theater: a host is already open in this process")

// BuildFormat is the version of the map and map object layer files this build of the package
// writes, stored in each file's header. A map or layer is current only when its header carries
// exactly this number, older or newer: a file in another format reads StateOutdated and is
// rebuilt in place. A change of it therefore means that every built map and layer of a data
// folder is rebuilt by the next process to ask, and that a process of a version with another
// number rebuilds what this one built, in turn.
const BuildFormat = mapmesh.BuildFormat

// VariantRevision is the version of how a map object layer (a Forge variant's objects) is
// built, stored in the layer's header beside BuildFormat and compared by equality too. A change
// of it rebuilds the layers only; maps are untouched.
const VariantRevision = mapmesh.VariantRevision

// Host is the scene's server for a host process.
type Host struct {
	s *hostserver.Host
}

// Open builds the server over cfg.DataDir and starts its build queue. Only one Host may be open
// in a process: Open returns ErrAlreadyOpen while another is, until it is closed.
func Open(cfg Config) (*Host, error) {
	s, err := hostserver.Open(hostserver.Options{
		DataDir:     cfg.DataDir,
		Game:        cfg.GameRoot,
		HTTPClient:  cfg.HTTPClient,
		Credentials: cfg.Credentials,
		AllowOrigin: cfg.AllowOrigin,
	})
	if errors.Is(err, hostserver.ErrOpen) {
		return nil, ErrAlreadyOpen
	}
	if err != nil {
		return nil, err
	}
	return &Host{s: s}, nil
}

// Handler serves the routes the scene's page reads, at /api/... and /static/... paths. The host
// mounts it under its own prefix with http.StripPrefix, behind its own session. Any other path
// answers 404.
func (h *Host) Handler() http.Handler { return h.s.Handler() }

// Register stores a match the host knows so that its map and map objects can be built: the
// stats, the map variant, each player's customization and the definitions they read, through
// Config.HTTPClient with the tokens Config.Credentials gives for ctx, then a summary named after
// the map the film's first chunk identifies. It copies no part of the film and decodes nothing.
// Registering a match again stores it again.
func (h *Host) Register(ctx context.Context, m Match) error {
	return h.s.Register(ctx, hostserver.Match{ID: m.ID, MapName: m.MapName, ModeName: m.ModeName, Chunk0: m.Chunk0})
}

// Prepare queues the match's builds at quality q and returns the state at once. QualityStandard
// is the host's synchronisation and queues behind the builds already queued; QualityHigh is a
// player waiting and goes ahead of them. Builds run one at a time. An unknown quality is
// StateFailed.
func (h *Host) Prepare(matchID string, q Quality) Status {
	quality, ok := parseQuality(q)
	if !ok {
		return unknownQuality(q)
	}
	return status(h.s.Prepare(matchID, quality))
}

// Status returns the state of the match's builds at quality q. An unknown quality is
// StateFailed.
func (h *Host) Status(matchID string, q Quality) Status {
	quality, ok := parseQuality(q)
	if !ok {
		return unknownQuality(q)
	}
	return status(h.s.Status(matchID, quality))
}

// Cancel takes the match's queued builds at quality q out of the queue and cancels the one that
// runs, for its map and its map object layer. A map that other matches wait on stops for them
// too. A running build stops at its next checkpoint, so the state returned may still read
// StateBuilding until then. An unknown quality is StateFailed.
func (h *Host) Cancel(matchID string, q Quality) Status {
	quality, ok := parseQuality(q)
	if !ok {
		return unknownQuality(q)
	}
	return status(h.s.Cancel(matchID, quality))
}

// PrepareLibraries queues the one-time libraries the scene reads, those not already built, and
// returns at once. It does nothing without a game.
func (h *Host) PrepareLibraries() { h.s.PrepareLibraries() }

// LibrariesStatus is the state of the libraries' first build, as the states of Status: absent
// until PrepareLibraries has queued them, building or queued while they build (Progress is the
// mean of the libraries), failed with the error of one that failed, ready when each is built,
// unavailable without a game. A GameRoot that is not a folder reads failed with ErrGameNotFound
// after PrepareLibraries.
func (h *Host) LibrariesStatus() Status { return status(h.s.LibrariesStatus()) }

// Close stops the build queue, giving a running build grace to stop, and lets another Host be
// opened. The handler must no longer be served.
func (h *Host) Close(grace time.Duration) { h.s.Close(grace) }

func parseQuality(q Quality) (meshjobs.Quality, bool) {
	switch q {
	case QualityStandard:
		return meshjobs.QualityStandard, true
	case QualityHigh:
		return meshjobs.QualityHigh, true
	}
	return "", false
}

func unknownQuality(q Quality) Status {
	return Status{State: StateFailed, Error: "unknown quality " + string(q)}
}

func status(s hostserver.Status) Status {
	return Status{State: s.State, Progress: s.Progress, Error: s.Error, Err: s.Err}
}
