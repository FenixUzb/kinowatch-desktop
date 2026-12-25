package gui

// Why the last session ended by itself, kept until the next sign-in and shown on
// the sign-in screen: a TV box has no log anybody can read afterwards. The text
// is the server's refusal and never holds a token.

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func signOutPath() (string, error) {
	dir := os.Getenv("XDG_CONFIG_HOME")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, ".config")
	}
	return filepath.Join(dir, "kinopub", "signout.txt"), nil
}

func noteSignOut(cause error) {
	log.Printf("[kp] signed out: %v", cause)
	path, err := signOutPath()
	if err != nil {
		return
	}
	// A second failing request finds the tokens already gone: keep the first reason.
	if !storedAPITokensPresent() {
		return
	}
	note := "Прошлый вход сброшен " + time.Now().UTC().Format("02.01 15:04") + " UTC: " + cause.Error()
	_ = os.WriteFile(path, []byte(note), 0o600)
}

func storedAPITokensPresent() bool {
	tk := storedAPITokens()
	return tk.AccessToken != "" || tk.RefreshToken != ""
}

func lastSignOut() string {
	path, err := signOutPath()
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func forgetSignOut() {
	if path, err := signOutPath(); err == nil {
		_ = os.Remove(path)
	}
}
