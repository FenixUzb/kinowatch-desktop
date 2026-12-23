package kinopubapi

import (
	"context"
	"net/http"
	"net/http/httptrace"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// apiMirrors are the hosts serving the same API, the official one first.
// Failover only happens when Client.host is the default apiHost, so a Client
// pointed elsewhere (tests) always talks to exactly that host.
var apiMirrors = []string{
	"https://api.service-kp.com",
	"https://api.srvkp.com",
	"https://api.boramoraboom.ru",
	"https://api.teleos.club",
	"https://api.alador.space",
}

// authMirrors is how many of apiMirrors may receive a refresh token or finish a
// sign-in. Those credentials outlive a single request, so they only go to the
// official host and its main alternative, never to the rest of the pool.
const authMirrors = 2

// mirrorRetryPrimary is how long a mirror stays in use before the official host
// gets another chance.
const mirrorRetryPrimary = 10 * time.Minute

var mirrors = mirrorPool{}

// mirrorPool remembers which host answered last.
type mirrorPool struct {
	mu       sync.Mutex
	active   int
	switched time.Time
}

func (p *mirrorPool) current() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active != 0 && time.Since(p.switched) >= mirrorRetryPrimary {
		p.active = 0
	}
	return p.active
}

func (p *mirrorPool) use(i int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active != i {
		p.active = i
		p.switched = time.Now()
	}
}

// ActiveMirror returns the currently selected API host.
func ActiveMirror() string { return apiMirrors[mirrors.current()] }

// Mirrors returns the configured list of API mirrors.
func Mirrors() []string { return append([]string(nil), apiMirrors...) }

// reply is one host's answer to a request.
type reply struct {
	status int
	body   []byte
	err    error
	// sent reports that the request (or part of it) went out, so the host may
	// have acted on it even though no answer came back.
	sent bool
}

// blocked reports an answer that did not come from the API: a provider's or
// CDN's HTML page in place of JSON.
func (r reply) blocked() bool {
	if r.err != nil || r.status < 400 || r.status == http.StatusUnauthorized {
		return false
	}
	return r.status < 500 && !strings.HasPrefix(strings.TrimSpace(string(r.body)), "{")
}

// tryNext reports whether another host should be asked. once marks a request
// that must not be applied twice (a toggle, a token exchange): it moves on only
// when this host certainly never processed it.
func (r reply) tryNext(once bool) bool {
	switch {
	case r.err != nil:
		return !once || !r.sent
	case r.blocked():
		return r.status == http.StatusForbidden || r.status == http.StatusUnavailableForLegalReasons
	default:
		return r.status >= 500 && !once
	}
}

// failover runs do against the client's host, moving through the first limit
// mirrors while they fail. A mirror that answers becomes the preferred host; when
// none does (no network at all, say) the preference stays as it was and the first
// host's failure is returned.
func (c *Client) failover(ctx context.Context, limit int, once bool, do func(ctx context.Context, host string) reply) reply {
	attempt := func(host string) reply {
		var sent atomic.Bool
		r := do(httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
			WroteHeaderField: func(string, []string) { sent.Store(true) },
			WroteHeaders:     func() { sent.Store(true) },
			WroteRequest:     func(httptrace.WroteRequestInfo) { sent.Store(true) },
		}), host)
		r.sent = sent.Load()
		return r
	}
	if c.host != apiHost {
		return attempt(c.host)
	}
	start := mirrors.current()
	if start >= limit {
		start = 0
	}
	first := attempt(apiMirrors[start])
	last := first
	for i := 1; i < limit && last.tryNext(once) && ctx.Err() == nil; i++ {
		next := (start + i) % limit
		if last = attempt(apiMirrors[next]); !last.tryNext(false) {
			mirrors.use(next)
			return last
		}
	}
	if last.sent && once {
		return last // it may have been applied there; its error is the relevant one
	}
	return first
}
