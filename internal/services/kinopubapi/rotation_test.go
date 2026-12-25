package kinopubapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type answer func(*http.Request) (int, string)

func (a answer) RoundTrip(r *http.Request) (*http.Response, error) {
	status, body := a(r)
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func TestRefreshSurvivesARotationByAnotherProcess(t *testing.T) {
	rotationWait = 0
	stored := Tokens{AccessToken: "a1", RefreshToken: "r1"}
	sent := 0
	server := answer(func(*http.Request) (int, string) {
		sent++
		// The other process wins the race while our request is on its way.
		stored = Tokens{AccessToken: "a2", RefreshToken: "r2"}
		return 400, `{"error":"invalid_grant"}`
	})
	c := New(&http.Client{Transport: server}, stored, WithReload(func() Tokens { return stored }))
	c.host = "https://kp.test"
	if err := c.refresh(context.Background()); err != nil || c.tokens.RefreshToken != "r2" {
		t.Fatalf("err = %v, token = %q", err, c.tokens.RefreshToken)
	}
	// Already rotated before the request: nothing is sent at all.
	stored = Tokens{AccessToken: "a3", RefreshToken: "r3"}
	if err := c.refresh(context.Background()); err != nil || sent != 1 || c.tokens.AccessToken != "a3" {
		t.Fatalf("err = %v, sent = %d", err, sent)
	}
}

func TestOnlyARealRefusalIsARejection(t *testing.T) {
	rotationWait = 0
	for status, rejected := range map[int]bool{400: true, 401: true, 429: false, 503: false} {
		tk := Tokens{AccessToken: "a", RefreshToken: "r"}
		server := answer(func(*http.Request) (int, string) { return status, `{"error":"nope"}` })
		c := New(&http.Client{Transport: server}, tk, WithReload(func() Tokens { return tk }))
		c.host = "https://kp.test"
		if err := c.refresh(context.Background()); err == nil || errors.Is(err, ErrRefreshRejected) != rejected {
			t.Fatalf("HTTP %d: %v", status, err)
		}
	}
}
