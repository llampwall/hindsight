// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package meshjobs runs map mesh builds for the server, one at a time. It owns the state
// of each map module (absent, queued, building, ready, failed), serializes builds process
// wide, and hands out an immutable state snapshot for a module key at any moment.
//
// The build itself is injected (the Builder) so tests drive the runner with a fake that
// merely waits and writes a file. The runner never reads the game installation: the only
// things that know about disk are the callbacks the server wires to the store (whether a
// mesh is already present, and where to write the next one).
package meshjobs

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/jobpriority"
	"github.com/llampwall/infinite-theater-3d/internal/panicguard"
)

// JobWeapons is the module key the runner uses for the single weapon-library build. It shares
// the runner's queue with the map builds, so it never runs beside one: the library is one job.
const JobWeapons = "weapons"

// JobWeaponsFull builds the complete weapon model library on the shared queue, after the
// ranked-only setup build (JobWeapons): it rewrites the ranked models and adds the rest of the
// catalog. It is ready when the weapons index is complete (not partial) as well as current.
const JobWeaponsFull = "weapons-full"

// JobVehicles builds the vehicle model library on the shared queue.
const JobVehicles = "vehicles"

// JobFirstPerson is the module key the runner uses for the single first-person library build.
// Like JobWeapons it shares the runner's queue with the map builds, so at most one heavy
// build (map, weapons, or first person) runs at a time.
const JobFirstPerson = "first-person"

// JobFirstPersonFull builds the complete first-person library on the shared queue, after the
// ranked-only setup build (JobFirstPerson): it rewrites the ranked rigs and adds the rest of
// the game's roster. It is ready when the first-person library is ready as well as complete
// (not partial).
const JobFirstPersonFull = "first-person-full"

// JobWeaponIcons is the module key the runner uses for the single weapon-icon build (the
// PNG set and its index.json). Like the other library jobs it shares the runner's queue
// with the map builds, so at most one heavy build runs at a time.
const JobWeaponIcons = "weapon-icons"

// JobHudIcons is the module key the runner uses for the single HUD equipment/grenade icon
// build (the 15 HUD PNGs and their index.json). It is queued after the weapon-icon job and
// shares the runner's queue with the map builds, like the other library jobs.
const JobHudIcons = "hud-icons"

// JobRanks is the module key the runner uses for the single rank badge build (the 31 CSR
// badge PNGs decoded from the game install). Like the other icon jobs it shares the
// runner's queue with the map builds, so at most one heavy build runs at a time.
const JobRanks = "ranks"

// JobBackdrop is the module key the runner uses for the single home backdrop build (the
// ring space scene decoded from the game install). Like the other icon jobs it shares the
// runner's queue with the map builds, so at most one heavy build runs at a time.
const JobBackdrop = "backdrop"

// JobAnnouncer is the module key the runner uses for the single announcer sound build (the
// announcer's voice lines decoded from the game install into the replay sound folder, with
// their announcer.json manifest). Like the icon jobs it shares the runner's queue with the map
// builds, so at most one heavy build runs at a time.
const JobAnnouncer = "announcer"

// JobSpartanPieces is the module key the runner uses for the single Spartan armor
// piece library build (the piece and attachment GLBs, the shared textures, the
// optional coating table, and the index.json). Like JobFirstPerson it shares the
// runner's queue with the map builds, so at most one heavy build runs at a time.
const JobSpartanPieces = "spartan-pieces"

// State is one module's build state as seen through the runner.
type State string

// The states a module can be in. Ready is re-derived from the store at read time, so a
// module whose file appears later (built by another process) reports ready without any
// state transition here.
const (
	StateAbsent    State = "absent"
	StateQueued    State = "queued"
	StateBuilding  State = "building"
	StateReady     State = "ready"
	StateFailed    State = "failed"
	StateCancelled State = "cancelled"
	// StateOutdated: the output is on disk but in an older build format (the version
	// written with it does not match the current one): the normal build flow rebuilds it
	// in place, and the viewer reads it as an update, not a first build.
	StateOutdated State = "outdated"
)

// BuildResult summarizes one completed build (the byte count and triangle count of the
// written GLB). It is stored with the module so a state snapshot can report it.
type BuildResult struct {
	Bytes     int64
	Triangles int
}

// Quality is a map mesh's texture quality. Standard reads the map textures at the standard
// caps (today's output, byte-identical); high reads them at double the side. A map and a Forge
// variant each carry their own quality: the two are separate builds with separate files.
type Quality string

// The two qualities a mesh build can be requested in.
const (
	QualityStandard Quality = "standard"
	QualityHigh     Quality = "high"
)

// qualitySuffix is appended to a module key (and, with .glb, to a map file name) for a high
// build, so a high build of a module is a separate job and file from its standard build.
const qualitySuffix = ".high"

// ParseQuality validates a quality name from a query parameter or a flag. An empty value is
// standard (the default); any other name is refused (ok false).
func ParseQuality(s string) (q Quality, ok bool) {
	switch s {
	case "", string(QualityStandard):
		return QualityStandard, true
	case string(QualityHigh):
		return QualityHigh, true
	default:
		return QualityStandard, false
	}
}

// JobKey is the runner's key for a module's build of quality q: the module key unchanged for
// standard, the key with the high suffix for high (a distinct job from standard).
func JobKey(module string, q Quality) string {
	if q == QualityHigh {
		return module + qualitySuffix
	}
	return module
}

// SplitQuality inverts JobKey: the high suffix names the high quality, its absence the standard.
func SplitQuality(key string) (module string, q Quality) {
	if m, ok := strings.CutSuffix(key, qualitySuffix); ok {
		return m, QualityHigh
	}
	return key, QualityStandard
}

// Builder builds one map module's mesh to the file named by out. ctx is the job's context:
// when the runner is stopped it is cancelled, and a cooperative builder stops and reports
// the cancellation error. A non-cooperative builder (the real chain today) ignores it; the
// runner then waits at most a short grace period before giving up.
type Builder func(ctx context.Context, module, gameRoot, out string) (BuildResult, error)

// Snapshot is an immutable view of one module's state, what the server routes hand out.
// Fields that do not apply for the state are left at their zero value (an omitted field in
// the JSON response).
type Snapshot struct {
	State         State
	ModuleKey     string
	Error         string
	QueuePosition int
	StartedAt     time.Time
	ElapsedMs     int64
	Bytes         int64
	Triangles     int
	// Progress is the active build's fraction done, 0..1, reported by the build through the
	// context reporter. It is zero until the build reports (a queued build, a build that has
	// not started, and a build whose chain reports no progress all read 0), and it reaches 1
	// only when the file is written and the build has succeeded (the runner sets it on success).
	Progress float64
	// Stage is the build step the build is in ("geometry", "lighting", "writing", "textures"),
	// as named by the build; empty when none is reported.
	Stage string
}

// Ready reports whether the state is one in which the mesh file is present and servable.
func (s Snapshot) Ready() bool { return s.State == StateReady }

// progressInfo is one module's build progress as the build reports it: a fraction 0..1 and
// the stage it is in. It is kept per module so a Snapshot can carry it while the build runs.
type progressInfo struct {
	frac  float64
	stage string
}

// ProgressReporter is what an active build's context carries so the build can report its
// progress as it works. The build reads it from its context with ProgressFromContext and calls
// Report with a fraction 0..1 and the stage it is in. The runner stores it (moving only
// forward) and exposes it in the module's snapshot; it sets the fraction to 1 when the build
// succeeds, so progress reaches 1 only when the file is written and the state is ready.
type ProgressReporter interface {
	Report(frac float64, stage string)
}

// progressKey is the context key the runner uses to carry a build's ProgressReporter.
type progressKey struct{}

// ProgressFromContext returns the ProgressReporter of the build that runs under ctx, or nil
// when ctx is not a runner build (the standalone CLI, tests that build out of band). A nil
// result means the build should not report progress (there is no one to read it).
func ProgressFromContext(ctx context.Context) ProgressReporter {
	rep, _ := ctx.Value(progressKey{}).(ProgressReporter)
	return rep
}

// priorityKey is the context key the runner uses to carry a build's priority item keys.
type priorityKey struct{}

// PriorityFromContext returns the item keys (weapon or rig keys, in the order the viewer asked
// for them) that the build running under ctx should build first, or nil when none were
// recorded (the common case) or ctx is not a runner build. A library build (firstperson.Build,
// weapons.Build, spartanpieces.Build) that works through many independent items in a worker
// pool reads this once, at the start, to choose its dispatch order (internal/parallel.
// PriorityOrder): it never changes the build's recorded output, only which items a worker
// reaches first, so a match the viewer just opened shows its weapons sooner without the
// library's index or files depending on dispatch order.
func PriorityFromContext(ctx context.Context) []string {
	keys, _ := ctx.Value(priorityKey{}).([]string)
	return keys
}

// progressReporter is the runner's ProgressReporter for one active build. Report clamps the
// fraction to [0,1] and moves it only forward (a stage boundary never reports below the last
// value seen); the stage is overwritten by the latest non-empty name.
type progressReporter struct {
	r      *Runner
	module string
}

func (p *progressReporter) Report(frac float64, stage string) {
	if frac < 0 {
		frac = 0
	}
	if frac > 1 {
		frac = 1
	}
	p.r.mu.Lock()
	defer p.r.mu.Unlock()
	v := p.r.progress[p.module]
	if frac > v.frac {
		v.frac = frac
	}
	if stage != "" {
		v.stage = stage
	}
	p.r.progress[p.module] = v
}

// Runner serializes map builds and tracks each module's state. It is process wide: one
// build runs at a time, the rest queue in arrival order, and a request for a module that is
// already queued or building joins it.
type Runner struct {
	build Builder
	// ready says whether the mesh for module is already on disk (the server wires it to
	// store.MeshPath + a file stat).
	ready func(module string) bool
	// dest maps a module key to its store file path, the build's output file (the server
	// wires it to store.MeshPath). Nil (tests that never build) falls back to a name.
	dest func(module string) string
	// outdated says whether the module's output is on disk in an older build format (the
	// server wires it to the store's build-format check). Nil falls back to no outdated
	// state (tests that do not check formats).
	outdated func(module string) bool
	// onQueue is told of every module newly queued because its output did not serve (absent or
	// outdated), after the lock is released: the server records it as work redone
	// (serve_redone.go). Nil: nobody is told.
	onQueue  func(module string)
	gameRoot string

	mu    sync.Mutex
	queue []string // modules waiting to build, in arrival order
	// urgent (LOCAL-CHANGE (infinite-theater-3d)) is how many entries at the head of queue were
	// asked for by the viewer (EnqueueFirst): they build before the background ones behind
	// them, in the order they were asked for.
	urgent int
	active string // the module being built, or ""
	failed map[string]string
	// speculative (LOCAL-CHANGE (infinite-theater-3d)) holds the queued or running modules that
	// EnqueueSpeculative added and no request has joined: their failure is not recorded.
	speculative map[string]bool
	cancelled   map[string]bool
	cancelling  bool
	started     map[string]time.Time
	result      map[string]BuildResult
	progress    map[string]progressInfo // module -> build progress (fraction + stage)
	priority    map[string][]string     // module -> item keys to build first, most recent first
	cancel      context.CancelFunc      // the active build's cancel, or nil
	pumpStarted bool
	done        chan struct{}
	kick        chan struct{} // signals the pump that work may be waiting
	stopOnce    sync.Once
	// enqueuedTotal and completedTotal (LOCAL-CHANGE (infinite-theater-3d)) count every job
	// this runner has ever accepted new work for (Enqueue appending to the queue) and ever
	// finished (runJob, whatever the outcome), across the runner's whole life: Progress()
	// divides one by the other for the overall fraction the "Optimizing assets" banner shows.
	// They never reset, so a job enqueued after some have finished (a match fetched mid-run)
	// only ever grows the total, which is the right direction for an honest fraction.
	enqueuedTotal  int
	completedTotal int
}

// New builds a Runner. build and ready must be non-nil; gameRoot is the deploy root passed
// to every build (empty auto-detects).
func New(build Builder, gameRoot string, ready func(string) bool) (*Runner, error) {
	if build == nil {
		return nil, fmt.Errorf("meshjobs: build is required")
	}
	if ready == nil {
		return nil, fmt.Errorf("meshjobs: ready is required")
	}
	return &Runner{
		build:       build,
		gameRoot:    gameRoot,
		ready:       ready,
		failed:      make(map[string]string),
		speculative: make(map[string]bool),
		cancelled:   make(map[string]bool),
		started:     make(map[string]time.Time),
		result:      make(map[string]BuildResult),
		progress:    make(map[string]progressInfo),
		done:        make(chan struct{}),
		kick:        make(chan struct{}, 1),
	}, nil
}

// SetDest wires the store's mesh path in, so the runner writes to the real file. The
// server calls it before Start.
func (r *Runner) SetDest(f func(string) string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.dest = f
}

// SetOutdated wires the build-format check in, so a module whose output is on disk in an
// older build format reports StateOutdated (it is not ready, so Enqueue builds it; the
// server calls it before Start).
func (r *Runner) SetOutdated(f func(string) bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.outdated = f
}

// SetOnQueue wires in the hook told of each module newly queued (the server calls it before
// Start). The hook runs outside the runner's lock, so it may read files.
func (r *Runner) SetOnQueue(f func(module string)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.onQueue = f
}

// queuedHook returns the hook to call for module after the lock is released (nil: none).
func (r *Runner) queuedHook(module string) func() {
	if r.onQueue == nil {
		return nil
	}
	f := r.onQueue
	return func() { f(module) }
}

// Start launches the runner's pump: the single goroutine that builds one module at a time.
// It returns immediately. It is safe to call once at startup; a second call is a no-op.
func (r *Runner) Start() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.pumpStarted {
		return
	}
	r.pumpStarted = true
	go r.pump()
}

// Enqueue asks for a build of module and returns a snapshot as of the request. If the
// module's mesh is already on disk it answers ready without queuing. If a build of the
// module is already running or queued it joins it (no second build). Otherwise it appends
// the module to the queue and wakes the pump. The returned snapshot is the state immediately
// after the request is registered: ready, building, or queued (the pump starts the build
// promptly; a caller watching progress re-queries Snapshot).
func (r *Runner) Enqueue(module string) Snapshot { return r.enqueue(module, false) }

// EnqueueSpeculative (LOCAL-CHANGE (infinite-theater-3d)) is Enqueue for a build started before
// anyone asks for the module (the match being fetched, while its film downloads). It queues
// among the background builds and joins a running or queued build exactly as Enqueue does. The
// difference is the failure: the runner still logs it, but does not record it, so the module
// reads absent afterwards, as if never tried, and the request that comes later builds it (a
// recorded failure would make the viewer offer a retry instead). A later Enqueue or
// EnqueueFirst of the module is that request: the build then records its failure like any other.
func (r *Runner) EnqueueSpeculative(module string) Snapshot { return r.enqueue(module, true) }

func (r *Runner) enqueue(module string, speculative bool) Snapshot {
	var told func()
	defer func() {
		if told != nil {
			told()
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	if !speculative {
		delete(r.speculative, module) // someone asks for it: a failure is recorded
	}
	if r.ready(module) {
		delete(r.cancelled, module)
		return r.snapshotLocked(module)
	}
	if r.active == module {
		return r.snapshotLocked(module) // join the running build
	}
	for _, m := range r.queue {
		if m == module {
			return r.snapshotLocked(module) // join the queued build
		}
	}
	r.queue = append(r.queue, module)
	r.enqueuedTotal++
	delete(r.cancelled, module)
	if speculative {
		r.speculative[module] = true
	}
	r.kickPumpLocked()
	told = r.queuedHook(module)
	return r.snapshotLocked(module)
}

// EnqueueFirst (LOCAL-CHANGE (infinite-theater-3d)) is Enqueue for a build someone is waiting
// on: the match the viewer is opening. It answers like Enqueue, but the module goes ahead of
// the background builds already queued (the serve startup's one-time builds, which after an
// update can take ten minutes) and behind the modules earlier EnqueueFirst calls put there, so
// a match's map and then its variant layer keep their order. A module already queued among
// the background builds is moved up; the running build is never interrupted.
func (r *Runner) EnqueueFirst(module string) Snapshot {
	var told func()
	defer func() {
		if told != nil {
			told()
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.speculative, module) // someone asks for it: a failure is recorded
	if r.ready(module) || r.active == module {
		if r.active != module {
			delete(r.cancelled, module)
		}
		return r.snapshotLocked(module)
	}
	at := -1
	for i, m := range r.queue {
		if m == module {
			at = i
			break
		}
	}
	switch {
	case at >= 0 && at < r.urgent:
		return r.snapshotLocked(module) // already ahead of the background builds
	case at >= 0:
		r.queue = append(r.queue[:at], r.queue[at+1:]...)
	default:
		r.enqueuedTotal++
		delete(r.cancelled, module)
		told = r.queuedHook(module)
	}
	r.queue = append(r.queue[:r.urgent], append([]string{module}, r.queue[r.urgent:]...)...)
	r.urgent++
	r.kickPumpLocked()
	return r.snapshotLocked(module)
}

// Prioritize records that item (an item key inside module's library — a weapon or rig key the
// viewer just asked for and could not get because the library has not built it yet) should be
// among the first the library build reaches, moving it to the front of module's recorded
// priority list (so the most recently requested item is the one still on screen). It is a
// hint, not a guarantee: a build already past that item, or one that has not started reading
// priorities yet when Prioritize runs, is unaffected. Calling it for a module with no library
// build, or on an item that build does not recognize, does nothing but store the hint.
func (r *Runner) Prioritize(module, item string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.priority == nil {
		r.priority = map[string][]string{}
	}
	list := r.priority[module]
	out := make([]string, 0, len(list)+1)
	out = append(out, item)
	for _, k := range list {
		if k != item {
			out = append(out, k)
		}
	}
	const maxPriorityKeys = 64
	if len(out) > maxPriorityKeys {
		out = out[:maxPriorityKeys]
	}
	r.priority[module] = out
}

// Progress returns how many jobs this runner has completed and how many it has ever accepted,
// across its whole life (see enqueuedTotal/completedTotal). total is 0 when nothing has ever
// been enqueued.
func (r *Runner) Progress() (done, total int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.completedTotal, r.enqueuedTotal
}

// kickPumpLocked wakes the pump. The lock must be held (the kick is a non-blocking,
// buffered-by-one channel, so it never blocks the sender).
func (r *Runner) kickPumpLocked() {
	select {
	case r.kick <- struct{}{}:
	default:
	}
}

// pump builds modules one at a time, in arrival order, until the runner is stopped. It is
// the only goroutine that ever calls the Builder. It idles on the kick and done channels,
// so an Enqueue is picked up promptly without a poll interval.
func (r *Runner) pump() {
	var restore func()
	defer func() {
		if restore != nil {
			restore()
		}
	}()
	for {
		r.mu.Lock()
		if len(r.queue) > 0 && r.active == "" {
			if restore == nil {
				restore = jobpriority.Begin()
			}
			module := r.queue[0]
			r.queue = r.queue[1:]
			if r.urgent > 0 {
				r.urgent--
			}
			r.active = module
			ctx, cancel := context.WithCancel(context.Background())
			r.cancel = cancel
			r.cancelling = false
			r.started[module] = time.Now()
			delete(r.failed, module)
			// Fresh progress for this build: it starts at 0 and only moves forward, reaching 1
			// solely when the build succeeds (runJob). The build reports through the context.
			r.progress[module] = progressInfo{}
			ctx = context.WithValue(ctx, progressKey{}, &progressReporter{r: r, module: module})
			if pr := r.priority[module]; len(pr) > 0 {
				ctx = context.WithValue(ctx, priorityKey{}, append([]string(nil), pr...))
			}
			// Drain a stray kick so we do not spin: it was for the job we just took.
			select {
			case <-r.kick:
			default:
			}
			r.mu.Unlock()
			r.runJob(ctx, module)
			r.mu.Lock()
			cancel()
			select {
			case <-r.kick: // a module queued during the build: loop back and take it
			default:
			}
			r.mu.Unlock()
			continue
		}
		if restore != nil {
			restore()
			restore = nil
		}
		r.mu.Unlock()
		select {
		case <-r.done:
			return
		case <-r.kick:
		}
	}
}

// runJob builds one module. The build writes the mesh to the destination path (it uses a
// temp file + rename, so a half-written file is never served) and the runner records the
// outcome. A Stop cancels the build's context.
func (r *Runner) runJob(ctx context.Context, module string) {
	out := r.outFor(module)
	// One line at the start and one at the end of every build, with its duration, so the
	// server log of a user's first start says which build took the time.
	slog.Info("build started", "job", module)
	t0 := time.Now()
	res, err := r.safeBuild(ctx, module, out)
	took := time.Since(t0).Round(100 * time.Millisecond).String()
	r.mu.Lock()
	switch {
	case r.cancelling:
		slog.Info("build cancelled", "job", module, "took", took)
	case err == nil:
		slog.Info("build finished", "job", module, "took", took)
	default:
		slog.Warn("build failed", "job", module, "took", took, "err", err)
	}
	if r.cancelling {
		r.cancelled[module] = true
	} else if err == nil {
		r.result[module] = res
		// Progress reaches 1 only now: the file is written and the build succeeded.
		r.progress[module] = progressInfo{frac: 1}
	} else if !r.speculative[module] {
		r.failed[module] = err.Error()
	}
	delete(r.speculative, module)
	r.active = ""
	r.cancel = nil
	r.completedTotal++
	r.mu.Unlock()
}

// Cancel (LOCAL-CHANGE (infinite-theater-3d)) cancels a running or queued build.
func (r *Runner) Cancel(module string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, key := range r.queue {
		if key == module {
			r.queue = append(r.queue[:i], r.queue[i+1:]...)
			if i < r.urgent {
				r.urgent--
			}
			r.cancelled[module] = true
			delete(r.speculative, module)
			r.completedTotal++
			return true
		}
	}
	if r.active != module || r.cancel == nil || r.cancelling {
		return false
	}
	r.cancelling = true
	r.cancel()
	return true
}

// dropQueuedLocked (LOCAL-CHANGE (infinite-theater-3d)) removes module from the queue and
// reports whether it was there. A module dropped this way reads absent afterwards and is no
// longer counted among the jobs the runner accepted (Progress); the awaited builds ahead of the
// background ones keep their place. The lock must be held.
func (r *Runner) dropQueuedLocked(module string) bool {
	for i, m := range r.queue {
		if m != module {
			continue
		}
		r.queue = append(r.queue[:i], r.queue[i+1:]...)
		if i < r.urgent {
			r.urgent--
		}
		r.enqueuedTotal--
		return true
	}
	return false
}

// Exclusive (LOCAL-CHANGE (infinite-theater-3d)) runs fn with the runner's lock held, so that no
// build can start while it runs: the host uses it to delete files a build might read. fn is
// given the module being built ("" when none). When busy says the running build conflicts,
// nothing is done and false is returned; otherwise the queued modules drop selects are taken out
// of the queue, fn runs and true is returned. busy, drop and fn must not call the runner.
func (r *Runner) Exclusive(drop func(queued string) bool, busy func(active string) bool, fn func(active string)) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.active != "" && busy(r.active) {
		return false
	}
	for i := 0; i < len(r.queue); {
		if drop(r.queue[i]) {
			r.dropQueuedLocked(r.queue[i])
			continue
		}
		i++
	}
	fn(r.active)
	return true
}

// outFor is the destination file for module's mesh.
func (r *Runner) outFor(module string) string {
	r.mu.Lock()
	f := r.dest
	r.mu.Unlock()
	if f == nil {
		return module + ".glb"
	}
	return f(module)
}

// Snapshot returns the current state of module.
func (r *Runner) Snapshot(module string) Snapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.snapshotLocked(module)
}

// Activity returns what the runner is doing right now: the active module's snapshot (nil
// when nothing builds) and the queued module keys in order, copied under the lock so the
// caller can read them freely.
func (r *Runner) Activity() (*Snapshot, []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	queued := append([]string(nil), r.queue...)
	if r.active == "" {
		return nil, queued
	}
	st := r.started[r.active]
	p := r.progress[r.active]
	s := Snapshot{State: StateBuilding, ModuleKey: r.active, StartedAt: st, Progress: p.frac, Stage: p.stage}
	if !st.IsZero() {
		s.ElapsedMs = time.Since(st).Milliseconds()
	}
	return &s, queued
}

// snapshotLocked is Snapshot with the lock already held. It re-derives ready from the
// store first, so a file built out-of-band reports ready; a file present in an older
// build format reports StateOutdated (the ready check covers the format, so ready is
// false here).
func (r *Runner) snapshotLocked(module string) Snapshot {
	// A build of this module in progress (or queued) wins: while it runs the old file is still
	// on disk, so the outdated check would otherwise mask the building/queued state.
	if r.active == module {
		st := r.started[module]
		elapsed := int64(0)
		if !st.IsZero() {
			elapsed = time.Since(st).Milliseconds()
		}
		p := r.progress[module]
		return Snapshot{State: StateBuilding, ModuleKey: module, StartedAt: st, ElapsedMs: elapsed,
			Progress: p.frac, Stage: p.stage}
	}
	if pos, ok := r.queuePosition(module); ok {
		return Snapshot{State: StateQueued, ModuleKey: module, QueuePosition: pos}
	}
	if r.cancelled[module] {
		return Snapshot{State: StateCancelled, ModuleKey: module}
	}
	if errText, ok := r.failed[module]; ok {
		return Snapshot{State: StateFailed, ModuleKey: module, Error: errText}
	}
	if r.outdated != nil && r.outdated(module) {
		return Snapshot{State: StateOutdated, ModuleKey: module}
	}
	if r.ready(module) {
		s := Snapshot{State: StateReady, ModuleKey: module}
		if res, ok := r.result[module]; ok {
			s.Bytes = res.Bytes
			s.Triangles = res.Triangles
		}
		// A build that just finished in this process reports its completed fraction (1); a
		// module ready from disk without a build here has no progress to report.
		if p := r.progress[module]; p.frac > 0 {
			s.Progress = p.frac
		}
		return s
	}
	if errText, ok := r.failed[module]; ok {
		return Snapshot{State: StateFailed, ModuleKey: module, Error: errText}
	}
	return Snapshot{State: StateAbsent, ModuleKey: module}
}

// queuePosition is module's 1-based position in the queue, and whether it is queued.
func (r *Runner) queuePosition(module string) (int, bool) {
	for i, m := range r.queue {
		if m == module {
			return i + 1, true
		}
	}
	return 0, false
}

// Stop cancels the active build's context and waits for the pump to finish. It blocks at
// most grace for a non-cooperative build (one that ignores the cancelled context) and then
// returns; a cooperative build returns as soon as it notices. Stop is idempotent.
func (r *Runner) Stop(grace time.Duration) {
	r.stopOnce.Do(func() { close(r.done) })
	r.mu.Lock()
	if r.active != "" && r.cancel != nil {
		r.cancel()
	}
	r.mu.Unlock()
	deadline := time.Now().Add(grace)
	for {
		r.mu.Lock()
		idle := r.active == ""
		r.mu.Unlock()
		if idle || time.Now().After(deadline) {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// safeBuild runs the Builder and turns a panic in it (a truncated game file, a hostile input)
// into the build's error, so the job is marked failed and the pump keeps serving the queue.
func (r *Runner) safeBuild(ctx context.Context, module, out string) (res BuildResult, err error) {
	defer panicguard.Catch("build "+module, &err)
	return r.build(ctx, module, r.gameRoot, out)
}
