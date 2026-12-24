// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// gpu_adapter_windows.go — the machine's hardware adapters through DXGI (CreateDXGIFactory1,
// IDXGIFactory1::EnumAdapters1, IDXGIAdapter1::GetDesc1), for --gpu-adapter (gpu_adapter.go).
// The COM calls go through the interfaces' vtables; the slot numbers are dxgi.h's declaration
// order (IUnknown 0-2, IDXGIObject 3-6, IDXGIFactory 7-11, IDXGIFactory1 12-13; IDXGIAdapter 7-9,
// IDXGIAdapter1 10).

import (
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modDXGI                = windows.NewLazySystemDLL("dxgi.dll")
	procCreateDXGIFactory1 = modDXGI.NewProc("CreateDXGIFactory1")
	// IID_IDXGIFactory1 {770aae78-f26f-4dba-a829-253c83d1b387}
	iidIDXGIFactory1 = windows.GUID{Data1: 0x770aae78, Data2: 0xf26f, Data3: 0x4dba, Data4: [8]byte{0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87}}
)

const (
	dxgiErrorNotFound        = 0x887A0002
	dxgiAdapterFlagSoftware  = 2
	vtRelease                = 2
	vtFactory1EnumAdapters1  = 12
	vtAdapter1GetDesc1       = 10
	dxgiMaxAdapters          = 64
	dxgiAdapterDescriptionCh = 128
)

// dxgiAdapterDesc1 is DXGI_ADAPTER_DESC1 (SIZE_T fields as uintptr keep its layout).
type dxgiAdapterDesc1 struct {
	Description           [dxgiAdapterDescriptionCh]uint16
	VendorID              uint32
	DeviceID              uint32
	SubSysID              uint32
	Revision              uint32
	DedicatedVideoMemory  uintptr
	DedicatedSystemMemory uintptr
	SharedSystemMemory    uintptr
	LUIDLow               uint32
	LUIDHigh              int32
	Flags                 uint32
}

// dxgiAdapters lists the hardware adapters DXGI enumerates (software adapters left out).
type dxgiAdapters struct{}

// comCall calls slot n of a COM object's vtable with the object as its first argument.
func comCall(obj uintptr, n int, args ...uintptr) uintptr {
	vtbl := *(*uintptr)(unsafe.Pointer(obj))
	fn := *(*uintptr)(unsafe.Pointer(vtbl + uintptr(n)*unsafe.Sizeof(uintptr(0))))
	r, _, _ := syscall.SyscallN(fn, append([]uintptr{obj}, args...)...)
	return r
}

func (dxgiAdapters) adapters() ([]gpuAdapter, error) {
	if err := procCreateDXGIFactory1.Find(); err != nil {
		return nil, fmt.Errorf("dxgi.dll: %w", err)
	}
	var factory uintptr
	if hr, _, _ := procCreateDXGIFactory1.Call(uintptr(unsafe.Pointer(&iidIDXGIFactory1)), uintptr(unsafe.Pointer(&factory))); int32(hr) < 0 || factory == 0 {
		return nil, fmt.Errorf("CreateDXGIFactory1: HRESULT 0x%08X", uint32(hr))
	}
	defer comCall(factory, vtRelease)
	var out []gpuAdapter
	for i := uintptr(0); i < dxgiMaxAdapters; i++ {
		var adapter uintptr
		hr := comCall(factory, vtFactory1EnumAdapters1, i, uintptr(unsafe.Pointer(&adapter)))
		if uint32(hr) == dxgiErrorNotFound {
			break
		}
		if int32(hr) < 0 || adapter == 0 {
			return nil, fmt.Errorf("EnumAdapters1(%d): HRESULT 0x%08X", i, uint32(hr))
		}
		var d dxgiAdapterDesc1
		hr = comCall(adapter, vtAdapter1GetDesc1, uintptr(unsafe.Pointer(&d)))
		comCall(adapter, vtRelease)
		if int32(hr) < 0 {
			return nil, fmt.Errorf("GetDesc1(%d): HRESULT 0x%08X", i, uint32(hr))
		}
		if d.Flags&dxgiAdapterFlagSoftware != 0 {
			continue
		}
		out = append(out, gpuAdapter{
			Description: windows.UTF16ToString(d.Description[:]),
			VendorID:    d.VendorID,
			DeviceID:    d.DeviceID,
			LUIDHigh:    d.LUIDHigh,
			LUIDLow:     d.LUIDLow,
		})
	}
	return out, nil
}
