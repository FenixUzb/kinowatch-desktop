//go:build !windows

package main

func acquireSingleInstance(_ bool) (func(), bool) { return func() {}, false }
func saveRunningURL(_ string)                     {}
