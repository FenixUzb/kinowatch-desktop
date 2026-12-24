package gui

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var globalMemoryStatusEx = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")

// freeRAM reports the physical memory still available, 0 when unknown.
func freeRAM() int64 {
	var st struct {
		length, load                                  uint32
		totalPhys, availPhys, totalPage, availPage    uint64
		totalVirtual, availVirtual, availExtendedVirt uint64
	}
	st.length = uint32(unsafe.Sizeof(st))
	if ok, _, _ := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&st))); ok == 0 {
		return 0
	}
	return int64(st.availPhys)
}
