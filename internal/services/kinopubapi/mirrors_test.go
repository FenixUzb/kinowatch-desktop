package kinopubapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptrace"
	"strings"
	"testing"
	"time"
)

// hostFunc answers a request by host. Returning an error after calling sent
// stands for a connection that broke once the request was out.
type hostFunc func(host string, sent func()) (int, string, error)

func mirrorClient(t *testing.T, tk Tokens, fn hostFunc) *Client {
	t.Helper()
	mirrors = mirrorPool{}
	t.Cleanup(func() { mirrors = mirrorPool{} })
	return New(&http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		sent := func() {
			if tr := httptrace.ContextClientTrace(r.Context()); tr != nil && tr.WroteHeaders != nil {
				tr.WroteHeaders()
			}
		}
		code, body, err := fn(r.URL.Host+r.URL.Path, sent)
		if err != nil {
			return nil, err
		}
		sent()
		return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}, tk)
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

var live = Tokens{AccessToken: "a", RefreshToken: "r", Expiry: time.Now().Add(time.Hour)}

const blockPage = "<html>blocked by your provider</html>"

func TestMirrors_BlockedRefreshKeepsSession(t *testing.T) {
	expired := Tokens{AccessToken: "a", RefreshToken: "r", Expiry: time.Now().Add(-time.Hour)}
	var asked []string
	c := mirrorClient(t, expired, func(url string, _ func()) (int, string, error) {
		asked = append(asked, url)
		return 403, blockPage, nil
	})
	_, err := c.TV(context.Background())
	if err == nil || errors.Is(err, ErrRefreshRejected) {
		t.Fatalf("err = %v, want a failure that does not end the session", err)
	}
	if len(asked) != authMirrors {
		t.Fatalf("the refresh token went to %v", asked)
	}

	c = mirrorClient(t, expired, func(url string, _ func()) (int, string, error) {
		switch {
		case strings.HasPrefix(url, "api.service-kp.com"):
			return 403, blockPage, nil
		case strings.HasSuffix(url, "/oauth2/token"):
			return 200, `{"access_token":"new","refresh_token":"r2","expires_in":3600}`, nil
		}
		return 200, `{"channels":[]}`, nil
	})
	if _, err := c.TV(context.Background()); err != nil {
		t.Fatalf("refresh through the mirror: %v", err)
	}
	if c.Tokens().RefreshToken != "r2" {
		t.Fatal("the new token pair was not stored")
	}
}

func TestMirrors_ToggleIsNotAppliedTwice(t *testing.T) {
	flips := 0
	c := mirrorClient(t, live, func(_ string, sent func()) (int, string, error) {
		flips++
		sent()
		return 0, "", errors.New("connection reset")
	})
	if _, err := c.ToggleWatchlist(context.Background(), "1"); err == nil || flips != 1 {
		t.Fatalf("flips = %d, err = %v; want one attempt and an error", flips, err)
	}

	// A host that never got the request may safely be replaced.
	flips = 0
	c = mirrorClient(t, live, func(url string, _ func()) (int, string, error) {
		if strings.HasPrefix(url, "api.service-kp.com") {
			return 0, "", errors.New("no such host")
		}
		flips++
		return 200, `{"status":200,"watching":1}`, nil
	})
	if on, err := c.ToggleWatchlist(context.Background(), "1"); err != nil || !on || flips != 1 {
		t.Fatalf("on = %v, flips = %d, err = %v", on, flips, err)
	}
}

func TestMirrors_ReturnToOfficialHost(t *testing.T) {
	down := true
	c := mirrorClient(t, live, func(url string, _ func()) (int, string, error) {
		if down && strings.HasPrefix(url, "api.service-kp.com") {
			return 502, "bad gateway", nil
		}
		return 200, `{"channels":[]}`, nil
	})
	if _, err := c.TV(context.Background()); err != nil {
		t.Fatal(err)
	}
	if ActiveMirror() != apiMirrors[1] {
		t.Fatalf("active = %s, want the mirror that answered", ActiveMirror())
	}
	mirrors.switched = time.Now().Add(-mirrorRetryPrimary)
	if ActiveMirror() != apiMirrors[0] {
		t.Fatalf("active = %s, want the official host again", ActiveMirror())
	}
}

func TestMirrors_OfflineKeepsPreference(t *testing.T) {
	c := mirrorClient(t, live, func(string, func()) (int, string, error) { return 0, "", errors.New("offline") })
	if _, err := c.TV(context.Background()); err == nil {
		t.Fatal("expected an error")
	}
	if ActiveMirror() != apiMirrors[0] {
		t.Fatalf("active = %s after a network outage", ActiveMirror())
	}
}
