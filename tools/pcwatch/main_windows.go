// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"github.com/llampwall/infinite-theater-3d/internal/awayspeed"
)

var (
	kernel32       = windows.NewLazySystemDLL("kernel32.dll")
	getSystemTimes = kernel32.NewProc("GetSystemTimes")
	globalMemory   = kernel32.NewProc("GlobalMemoryStatusEx")
	pdh            = windows.NewLazySystemDLL("pdh.dll")
	pdhOpen        = pdh.NewProc("PdhOpenQueryW")
	pdhAdd         = pdh.NewProc("PdhAddEnglishCounterW")
	pdhCollect     = pdh.NewProc("PdhCollectQueryData")
	pdhArray       = pdh.NewProc("PdhGetFormattedCounterArrayW")
)

func main() {
	runtime.GOMAXPROCS(2)
	_ = windows.SetPriorityClass(windows.CurrentProcess(), windows.BELOW_NORMAL_PRIORITY_CLASS)
	if len(os.Args) > 1 && os.Args[1] == "gpu" {
		answerGPU(os.Stdin, os.Stdout)
		return
	}
	name, _ := windows.UTF16PtrFromString(`Local\infinite-theater-3d-pcwatch`)
	if _, err := windows.CreateMutex(nil, false, name); err != nil {
		return // another copy runs
	}
	local, home := os.Getenv("LOCALAPPDATA"), os.Getenv("USERPROFILE")
	root := filepath.Join(local, "infinite-theater-3d")
	run(filepath.Join(root, "watch"), filepath.Join(root, "heavy.json"), filepath.Join(home, ".claude", "sessions"))
}

func run(dir, lockFile, sessionsDir string) {
	if os.MkdirAll(dir, 0o755) != nil {
		return
	}
	stop := filepath.Join(dir, "stop")
	out := &logFile{dir: dir}
	w := newWatcher(commandLine)
	g := &gpu{}
	last := map[int]proc{}
	idle0, all0 := systemTimes()
	at0 := time.Now()
	out.say("START watching, PID %d", os.Getpid())

	// A build starts programs that live for less than a second, so while nobody is there they are
	// looked for more often than the PC is read. What it says is logged by the loop below.
	var fast atomic.Pointer[[]uint32]
	fast.Store(&[]uint32{})
	speedNews := make(chan string, 8)
	ctx, stopSpeed := context.WithCancel(context.Background())
	speedDone := make(chan struct{})
	go func() {
		defer close(speedDone)
		awayspeed.New(func() []uint32 { return *fast.Load() }, func(on bool, n int) {
			text := fmt.Sprintf("SPEED kept: nobody is at the PC, and %d processes of the heavy job or the app asked for the fast cores", n)
			if !on {
				text = "SPEED is Windows' choice again"
			}
			select {
			case speedNews <- text:
			default:
			}
		}).Run(ctx, 250*time.Millisecond)
	}()
	defer func() { stopSpeed(); <-speedDone }()
	lastSessions, videoBad, lastLock := time.Time{}, false, ""
	for {
		if _, err := os.Stat(stop); err == nil {
			out.say("STOP asked for")
			_ = os.Remove(filepath.Join(dir, "alert.json"))
			_ = os.Remove(filepath.Join(dir, "alive.json"))
			g.close()
			return
		}
		time.Sleep(every)
		r := &reading{At: time.Now()}
		idle, all := systemTimes()
		if all > all0 {
			r.CPU = 100 * (1 - float64(idle-idle0)/float64(all-all0))
		}
		r.MemFree, r.MemTotal = memory()
		var err error
		if r.Procs, err = processes(); err != nil {
			out.say("WARN the process list did not answer: %v", err)
			continue
		}
		span := r.At.Sub(at0) * time.Duration(runtime.NumCPU())
		now := make(map[int]proc, len(r.Procs))
		for i := range r.Procs {
			p := &r.Procs[i]
			if was, ok := last[p.PID]; ok && sameStart(was.Start, p.Start) && span > 0 {
				p.CPU = 100 * float64(p.CPUTime-was.CPUTime) / float64(span)
			} else if len(last) > 0 && p.Start.After(at0) {
				p.CPU = 100 * float64(p.CPUTime) / float64(span) // born since the last reading
			}
			now[p.PID] = *p
		}
		first := len(last) == 0
		last, idle0, all0, at0 = now, idle, all, r.At
		if r.At.Sub(lastSessions) > 15*time.Second {
			w.sessions, lastSessions = sessionNames(sessionsDir), r.At
		}
		w.learn(r)
		video, videoErr := g.read()
		r.VideoOK = videoErr == nil
		if r.VideoOK {
			r.VideoUsed, r.VideoAll, r.VideoBy = video.Used, video.Total, video.By
		}

		lock, holder, holding := lockLine(lockFile, last)
		if lock != lastLock {
			out.say("LOCK %s", lock)
			lastLock = lock
		}
		kept := w.fast(r, holding)
		fast.Store(&kept)
		for more := true; more; {
			select {
			case text := <-speedNews:
				out.say("%s", text)
			default:
				more = false
			}
		}
		if !first { // the first has nothing to measure each process against
			out.load("%s", w.line(r, lock))
		}
		active := []string{}
		if videoErr != nil {
			text := fmt.Sprintf("the graphics counters do not answer (%v): the driver may be stuck, start nothing on the GPU", videoErr)
			if !videoBad {
				out.say("ALERT %s", text)
			}
			active = append(active, text)
		}
		videoBad = videoErr != nil
		for _, c := range checks(r) {
			if c.name == "video" {
				mine := c.over && w.explained(r, holder)
				if news, _ := w.crossed("video, explained", mine, r.At); news {
					out.say("NOTE %s, from the open app or the lock's holder (no alert): %s", c.text, w.offenders(r, c))
				}
				c.over = c.over && !mine
			}
			alert, on := w.crossed(c.name, c.over, r.At)
			if alert {
				out.say("ALERT %s: %s", c.text, w.offenders(r, c))
			}
			if on && c.over {
				active = append(active, c.text+": "+w.offenders(r, c))
			}
		}
		for _, p := range w.dueLeftovers(r, hasEnded) {
			if appStarted() {
				out.say("WARN leftover %s %d left alone: the app has started since", p.Name, p.PID)
			} else if err := end(p); err != nil {
				out.say("WARN leftover %s %d not stopped: %v", p.Name, p.PID, err)
			} else {
				out.say("STOPPED a leftover: %s %d, its app was gone (%s)", p.Name, p.PID, w.who(p.PID))
			}
		}
		stuck, news, went := w.stuck(r, hasEnded)
		for _, text := range went {
			out.say("NOTE the STUCK process %s", text)
		}
		for _, p := range news {
			out.say("ALERT %s", stuckText(p, r))
		}
		for _, p := range stuck {
			active = append(active, stuckText(p, r))
		}
		writeJSON(filepath.Join(dir, "alert.json"), map[string]any{"at": r.At, "active": active})
		writeJSON(filepath.Join(dir, "alive.json"), map[string]any{"at": r.At, "pid": os.Getpid()})
	}
}

func stuckText(p proc, r *reading) string {
	return fmt.Sprintf("STUCK %s %d ended a minute ago and is still there (%d handles, %s video memory): start nothing until it is gone, one that stays for minutes needs a restart of the PC", p.Name, p.PID, p.Handles, gbs(r.VideoBy[p.PID]))
}

// appStarted looks once more, right before a leftover is ended.
func appStarted() bool {
	ps, err := processes()
	for _, p := range ps {
		if isHost(p.Name) && !hasEnded(p) {
			return true
		}
	}
	return err != nil
}

// lockLine is who holds the heavy-job lock (heavyLib.mjs writes the file), the holder's name, and
// the processes that hold it: the one that took it and the command it wraps.
func lockLine(file string, live map[int]proc) (line, holder string, pids []int) {
	var l struct {
		Token, Lane, What string
		PID               int
		Until             *time.Time
		Job               *struct{ PID int }
	}
	b, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(b, &l) != nil || l.Token == "" || (l.Until != nil && time.Now().After(*l.Until)) {
		return "free", "", nil
	}
	if _, ok := live[l.PID]; ok {
		pids = append(pids, l.PID)
	}
	if l.Job != nil {
		for _, p := range live {
			if p.PID == l.Job.PID || p.PPID == l.Job.PID {
				pids = append(pids, p.PID)
			}
		}
	}
	if len(pids) == 0 {
		return "free, the last job CRASHED or was killed without giving it back: " + l.Lane + " (" + l.What + ")", "", nil
	}
	return l.Lane + " (" + l.What + ")", l.Lane, pids
}

// sessionNames are the PIDs of the running Claude Code sessions and what each is called.
func sessionNames(dir string) map[int]string {
	out := map[int]string{}
	files, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	for _, f := range files {
		var s struct {
			PID  int
			Name string
		}
		if b, err := os.ReadFile(f); err == nil && json.Unmarshal(b, &s) == nil && s.PID > 0 {
			if out[s.PID] = s.Name; s.Name == "" {
				out[s.PID] = "session " + strconv.Itoa(s.PID)
			}
		}
	}
	return out
}

// writeJSON replaces a small state file whole, so a reader never sees half of one.
func writeJSON(file string, v any) {
	if b, err := json.Marshal(v); err == nil && os.WriteFile(file+".new", b, 0o644) == nil {
		_ = os.Rename(file+".new", file)
	}
}

// logFile is one plain text file per day; the ones past keepDays go when a new day starts. A day is
// about 9 MB; past loadCap it takes events only, past dayCap nothing.
type logFile struct{ dir, day string }

const loadCap, dayCap = 24 << 20, 32 << 20

func (l *logFile) say(format string, args ...any)  { l.write(dayCap, format, args...) }
func (l *logFile) load(format string, args ...any) { l.write(loadCap, format, args...) }

func (l *logFile) write(limit int64, format string, args ...any) {
	now := time.Now()
	if day := now.Format("2006-01-02"); day != l.day {
		l.day = day
		oldest := "watch-" + now.AddDate(0, 0, -keepDays).Format("2006-01-02") + ".log"
		files, _ := filepath.Glob(filepath.Join(l.dir, "watch-????-??-??.log"))
		for _, f := range files {
			if filepath.Base(f) < oldest {
				_ = os.Remove(f)
			}
		}
	}
	f, err := os.OpenFile(filepath.Join(l.dir, "watch-"+l.day+".log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	if s, err := f.Stat(); err != nil || s.Size() > limit {
		return
	}
	text := strings.ReplaceAll(fmt.Sprintf(format, args...), "\n", " ")
	fmt.Fprintf(f, "%s  %s\n", now.Format("15:04:05"), text)
}

func systemTimes() (idle, all uint64) {
	var i, k, u windows.Filetime
	if ok, _, _ := getSystemTimes.Call(uintptr(unsafe.Pointer(&i)), uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&u))); ok == 0 {
		return 0, 0
	}
	n := func(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }
	return n(i), n(k) + n(u) // the kernel's time includes the idle time
}

func memory() (free, total int64) {
	var m struct {
		length, load                                                       uint32
		total, avail, totalPage, availPage, totalVirt, availVirt, extended uint64
	}
	m.length = uint32(unsafe.Sizeof(m))
	if ok, _, _ := globalMemory.Call(uintptr(unsafe.Pointer(&m))); ok == 0 {
		return 0, 0
	}
	return int64(m.avail), int64(m.total)
}

var procBuf = make([]byte, 1<<20)

func processes() ([]proc, error) {
	for {
		var need uint32
		err := windows.NtQuerySystemInformation(windows.SystemProcessInformation, unsafe.Pointer(&procBuf[0]), uint32(len(procBuf)), &need)
		if err == nil {
			break
		}
		if !errors.Is(err, windows.STATUS_INFO_LENGTH_MISMATCH) || len(procBuf) > 64<<20 {
			return nil, err
		}
		procBuf = make([]byte, int(need)+1<<18)
	}
	out := []proc{}
	for at := uintptr(0); ; {
		s := (*windows.SYSTEM_PROCESS_INFORMATION)(unsafe.Pointer(&procBuf[at]))
		p := proc{PID: int(s.UniqueProcessID), PPID: int(s.InheritedFromUniqueProcessID), Name: s.ImageName.String(),
			CPUTime: time.Duration(s.KernelTime+s.UserTime) * 100, Mem: s.WorkingSetPrivateSize, Handles: int(s.HandleCount)}
		if s.CreateTime > 0 {
			ft := windows.Filetime{LowDateTime: uint32(s.CreateTime), HighDateTime: uint32(s.CreateTime >> 32)}
			p.Start = time.Unix(0, ft.Nanoseconds())
		}
		out = append(out, p)
		if s.NextEntryOffset == 0 {
			return out, nil
		}
		at += uintptr(s.NextEntryOffset)
	}
}

// commandLine is a process's command line, ” when Windows will not say.
func commandLine(pid int) string {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)
	buf := make([]uint64, 8192) // 64 KB, aligned for the header
	var n uint32
	const processCommandLineInformation = 60
	if windows.NtQueryInformationProcess(h, processCommandLineInformation, unsafe.Pointer(&buf[0]), uint32(len(buf)*8), &n) != nil {
		return ""
	}
	return (*windows.NTUnicodeString)(unsafe.Pointer(&buf[0])).String()
}

// hasEnded says whether a process that is still listed has already ended.
func hasEnded(p proc) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(p.PID))
	if err != nil {
		return errors.Is(err, windows.ERROR_INVALID_PARAMETER) // no such process, says Windows, and yet it is listed
	}
	defer windows.CloseHandle(h)
	var code uint32
	const stillActive = 259
	if windows.GetExitCodeProcess(h, &code) == nil && code != stillActive {
		return true
	}
	// 259 can also be the code it ended with: an ended process is signaled.
	s, err := windows.WaitForSingleObject(h, 0)
	return err == nil && s == windows.WAIT_OBJECT_0
}

// end stops exactly this process: the start time is read through the handle that is then ended.
func end(p proc) error {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(p.PID))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	var born, x, k, u windows.Filetime
	if err := windows.GetProcessTimes(h, &born, &x, &k, &u); err != nil {
		return err
	}
	if !sameStart(time.Unix(0, born.Nanoseconds()), p.Start) {
		return errors.New("its PID belongs to another process now")
	}
	return windows.TerminateProcess(h, 1)
}

// videoMemory is the graphics card's memory: used and total bytes, and each process's.
type videoMemory struct {
	Used, Total int64
	By          map[int]int64
	Err         string
}

// gpu is the child that asks the graphics counters.
type gpu struct {
	cmd   *exec.Cmd
	in    io.WriteCloser
	lines chan string
	gone  chan struct{}
	hung  bool
	again time.Time // after a failure, no new child before this
	why   error
}

const (
	gpuLimit = 3 * time.Second
	gpuRest  = time.Minute
)

// errDied is a child that ended by itself, which is not a driver that hangs.
var errDied = errors.New("the graphics reader ended")

func (g *gpu) read() (videoMemory, error) {
	if time.Now().Before(g.again) {
		return videoMemory{}, g.why
	}
	v, err := g.ask()
	if errors.Is(err, errDied) {
		v, err = g.ask() // a new child, once
	}
	if err != nil && g.cmd == nil {
		g.again, g.why = time.Now().Add(gpuRest), err
	}
	return v, err
}

func (g *gpu) ask() (videoMemory, error) {
	var v videoMemory
	if g.hung {
		select {
		case <-g.gone:
			g.cmd, g.hung = nil, false
		default:
			return v, errors.New("the last read never ended")
		}
	}
	if g.cmd == nil {
		if err := g.start(); err != nil {
			return v, err
		}
	}
	_, werr := io.WriteString(g.in, "\n")
	t := time.NewTimer(gpuLimit)
	defer t.Stop()
	if werr != nil {
		g.close()
		return v, errDied
	}
	select {
	case line, ok := <-g.lines:
		if ok {
			if err := json.Unmarshal([]byte(line), &v); err != nil {
				return v, err
			}
			if v.Err != "" {
				return v, errors.New(v.Err)
			}
			return v, nil
		}
		g.close()
		return v, errDied
	case <-t.C:
	}
	g.close()
	return v, fmt.Errorf("no answer in %s", gpuLimit)
}

func (g *gpu) start() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, "gpu")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	g.cmd, g.in, g.lines, g.gone = cmd, in, make(chan string, 4), make(chan struct{})
	go func(lines chan string, gone chan struct{}) {
		s := bufio.NewScanner(out)
		s.Buffer(nil, 1<<20)
		for s.Scan() {
			lines <- s.Text()
		}
		close(lines)
		_ = cmd.Wait()
		close(gone)
	}(g.lines, g.gone)
	return nil
}

// close ends the child and waits a moment for it. One that will not end is kept, so no second starts beside it.
func (g *gpu) close() {
	if g.cmd == nil {
		return
	}
	_ = g.in.Close()
	_ = g.cmd.Process.Kill()
	select {
	case <-g.gone:
		g.cmd = nil
	case <-time.After(time.Second):
		g.hung = true
	}
}

// answerGPU is the child: one line of JSON for each line it is asked, until its input closes.
func answerGPU(in io.Reader, out io.Writer) {
	total := videoTotal()
	var q uintptr
	pdhOpen.Call(0, 0, uintptr(unsafe.Pointer(&q)))
	add := func(path string) (c uintptr) {
		p, _ := windows.UTF16PtrFromString(path)
		pdhAdd.Call(q, uintptr(unsafe.Pointer(p)), 0, uintptr(unsafe.Pointer(&c)))
		return c
	}
	card, each := add(`\GPU Adapter Memory(*)\Dedicated Usage`), add(`\GPU Process Memory(*)\Dedicated Usage`)
	enc := json.NewEncoder(out)
	for s := bufio.NewScanner(in); s.Scan(); {
		v := videoMemory{Total: total, By: map[int]int64{}}
		if code, _, _ := pdhCollect.Call(q); code != 0 {
			v.Err = fmt.Sprintf("the counters answered %#x", code)
		}
		cards := counters(card)
		for _, n := range cards {
			v.Used = max(v.Used, n.value)
		}
		if v.Err == "" && len(cards) == 0 && total > 0 {
			v.Err = "the counters name no graphics card"
		}
		for _, n := range counters(each) {
			if pid, err := strconv.Atoi(strings.SplitN(strings.TrimPrefix(n.name, "pid_"), "_", 2)[0]); err == nil && n.value > 0 {
				v.By[pid] += n.value
			}
		}
		if enc.Encode(v) != nil {
			return
		}
	}
}

type counterValue struct {
	name  string
	value int64
}

func counters(c uintptr) []counterValue {
	const large, more = 0x400, 0x800007D2
	var size, count uint32
	if code, _, _ := pdhArray.Call(c, large, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), 0); uint32(code) != more || size == 0 {
		return nil
	}
	type item struct {
		name   *uint16
		status uint32
		_      uint32
		value  int64
	}
	buf := make([]uint64, size/8+1)
	if code, _, _ := pdhArray.Call(c, large, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&buf[0]))); code != 0 {
		return nil
	}
	out := make([]counterValue, 0, count)
	for _, it := range unsafe.Slice((*item)(unsafe.Pointer(&buf[0])), count) {
		if it.status <= 1 { // valid, or valid and new
			out = append(out, counterValue{windows.UTF16PtrToString(it.name), it.value})
		}
	}
	return out
}

// videoTotal is the biggest graphics card's memory, 0 with none.
func videoTotal() (most int64) {
	const class = `SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}`
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, class, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return 0
	}
	defer k.Close()
	names, _ := k.ReadSubKeyNames(-1)
	for _, n := range names {
		s, err := registry.OpenKey(registry.LOCAL_MACHINE, class+`\`+n, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		if v, _, err := s.GetIntegerValue("HardwareInformation.qwMemorySize"); err == nil {
			most = max(most, int64(v))
		}
		s.Close()
	}
	return most
}
