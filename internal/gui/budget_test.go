package gui

import (
	"runtime"
	"testing"
)

func TestBudget(t *testing.T) {
	want := 256
	if runtime.GOOS == "android" {
		want = 48
	}
	for env, expect := range map[string]int{"": want, "96": 96, "-1": want, "lots": want} {
		t.Setenv("KINOWATCH_TEST_BUDGET", env)
		if got := budget("KINOWATCH_TEST_BUDGET", 256, 48); got != expect {
			t.Errorf("budget(%q) = %d, want %d", env, got, expect)
		}
	}
}
