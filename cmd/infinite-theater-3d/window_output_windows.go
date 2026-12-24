// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

// window_output_windows.go — the picture's own window. The page (web pictureWindow.ts) opens it with
// window.open(url, 'it3d-output', 'left=..,top=..'); the webview layer hosts that request in a
// plain window of class "it3d_output" (third_party webview.h, LOCAL-CHANGE it3d_output) with the
// opener link kept, so the page moves its live 3D picture into it: one scene, one WebGL context.
// Here, on the page's it3dOutputFrame call, the window gets its fixed form: a client area of
// exactly 1920x1080 device pixels (the picture's size), a title bar with no resize
// border and no maximize box, the app's title and icon, kept where the page opened it and only
// nudged to stay on its monitor's work area when it fits there. It is free to move to any
// monitor. Closing the main window closes it first.

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	outputClientW = 1920 // device pixels at any DPI
	outputClientH = 1080
	// gwlStyle is GWL_STYLE (-16) as the unsigned index GetWindowLongPtrW takes (see gwlWndProc).
	gwlStyle = ^uintptr(15)
	wsPopup  = 0x80000000
)

var (
	procDestroyWindow = windows.NewLazySystemDLL("user32.dll").NewProc("DestroyWindow")
	procFindWindowExW = windows.NewLazySystemDLL("user32.dll").NewProc("FindWindowExW")
	procSetWindowText = windows.NewLazySystemDLL("user32.dll").NewProc("SetWindowTextW")
)

// outputWindow is this app's open output window, 0 when none: another running app's, which has the
// same class, is passed over.
func outputWindow() windows.Handle {
	class, _ := windows.UTF16PtrFromString("it3d_output")
	for after := uintptr(0); ; {
		h, _, _ := procFindWindowExW.Call(0, after, uintptr(unsafe.Pointer(class)), 0)
		if h == 0 {
			return 0
		}
		var pid uint32
		if _, err := windows.GetWindowThreadProcessId(windows.HWND(h), &pid); err == nil && pid == windows.GetCurrentProcessId() {
			return windows.Handle(h)
		}
		after = h
	}
}

// outputWindowRect is the window rectangle of a cw x ch client with ncW x ncH of frame at left, top,
// moved as little as it takes to stay on the work area wa; false when it does not fit there.
func outputWindowRect(wa windows.Rect, left, top, cw, ch, ncW, ncH int32) (windows.Rect, bool) {
	w, h := cw+ncW, ch+ncH
	if w > wa.Right-wa.Left || h > wa.Bottom-wa.Top {
		return windows.Rect{}, false
	}
	left = min(max(left, wa.Left), wa.Right-w)
	top = min(max(top, wa.Top), wa.Bottom-h)
	return windows.Rect{Left: left, Top: top, Right: left + w, Bottom: top + h}, true
}

// frameOutputWindow gives the open output window its fixed form. Main OS thread.
func frameOutputWindow() {
	hwnd := outputWindow()
	if hwnd == 0 {
		return
	}
	title, _ := windows.UTF16PtrFromString(appDisplayName + " picture")
	_, _, _ = procSetWindowText.Call(uintptr(hwnd), uintptr(unsafe.Pointer(title)))
	setAppWindowIcon(hwnd)
	style, _, _ := procGetWindowLongPtrW.Call(uintptr(hwnd), gwlStyle)
	dpi, _, _ := procGetDpiForWindow.Call(uintptr(hwnd))
	if dpi == 0 {
		dpi = 96
	}
	nc := windows.Rect{Right: outputClientW, Bottom: outputClientH}
	if ret, _, _ := procAdjustWindowRectExForDpi.Call(uintptr(unsafe.Pointer(&nc)), style, 0, 0, dpi); ret == 0 {
		return
	}
	var r windows.Rect
	_, _, _ = procGetWindowRect.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&r)))
	left, top := r.Left, r.Top
	hMon, _, _ := procMonitorFromWindow.Call(uintptr(hwnd), monitorDefaultTonearest)
	var mi monitorInfo
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok != 0 {
		if at, fits := outputWindowRect(mi.RcWork, left, top, outputClientW, outputClientH, (nc.Right-nc.Left)-outputClientW, (nc.Bottom-nc.Top)-outputClientH); fits {
			left, top = at.Left, at.Top
		}
	}
	_, _, _ = procSetWindowPos.Call(uintptr(hwnd), 0, uintptr(left), uintptr(top),
		uintptr(nc.Right-nc.Left), uintptr(nc.Bottom-nc.Top), swpNoZOrder|swpFrameChanged)
}

// outputFullState is the output window's full screen: frameless over the whole monitor it is on.
// hwnd is the window it applies to; a new output window starts windowed.
type outputFullState struct {
	hwnd      windows.Handle
	active    bool
	prevStyle uintptr
	prevRect  windows.Rect
}

var outputFull outputFullState

// setOutputFullScreen puts the open output window frameless over its whole monitor (on) or back
// in its framed 1920x1080 form where it was (off), and answers whether it is full screen now.
// Main OS thread.
func setOutputFullScreen(on bool) bool {
	hwnd := outputWindow()
	if hwnd == 0 {
		outputFull = outputFullState{}
		return false
	}
	if outputFull.hwnd != hwnd {
		outputFull = outputFullState{hwnd: hwnd}
	}
	if on == outputFull.active {
		return on
	}
	if !on {
		_, _, _ = procSetWindowLongPtrW.Call(uintptr(hwnd), gwlStyle, outputFull.prevStyle)
		r := outputFull.prevRect
		_, _, _ = procSetWindowPos.Call(uintptr(hwnd), 0, uintptr(r.Left), uintptr(r.Top),
			uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), swpNoZOrder|swpFrameChanged)
		outputFull.active = false
		return false
	}
	hMon, _, _ := procMonitorFromWindow.Call(uintptr(hwnd), monitorDefaultTonearest)
	var mi monitorInfo
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok == 0 || mi.RcMonitor.Right-mi.RcMonitor.Left <= 0 {
		return false // no monitor answered: stay as it is
	}
	style, _, _ := procGetWindowLongPtrW.Call(uintptr(hwnd), gwlStyle)
	if style == 0 {
		return false
	}
	var r windows.Rect
	_, _, _ = procGetWindowRect.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&r)))
	outputFull.prevStyle, outputFull.prevRect, outputFull.active = style, r, true
	_, _, _ = procSetWindowLongPtrW.Call(uintptr(hwnd), gwlStyle, (style&^uintptr(wsOverlappedWindow))|wsPopup)
	m := mi.RcMonitor
	_, _, _ = procSetWindowPos.Call(uintptr(hwnd), 0, uintptr(m.Left), uintptr(m.Top),
		uintptr(m.Right-m.Left), uintptr(m.Bottom-m.Top), swpFrameChanged)
	return true
}

// closeOutputWindow destroys the output window, if open, before the main window goes.
func closeOutputWindow() {
	if hwnd := outputWindow(); hwnd != 0 {
		_, _, _ = procDestroyWindow.Call(uintptr(hwnd))
	}
}
