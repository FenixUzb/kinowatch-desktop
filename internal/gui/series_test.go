package gui

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// seriesServer answers for the catalog (searching by a piece of the title).
func seriesServer(t *testing.T, catalog []kinopubapi.Item) *Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/items/search" {
			out := []kinopubapi.Item{}
			for _, it := range catalog {
				if strings.Contains(strings.ToLower(it.Title), strings.ToLower(r.URL.Query().Get("q"))) {
					it.Seasons, it.Videos = nil, nil
					out = append(out, it)
				}
			}
			json.NewEncoder(w).Encode(map[string]any{"items": out})
			return
		}
		for _, it := range catalog {
			if r.URL.Path == "/v1/items/"+it.ID.String() {
				json.NewEncoder(w).Encode(map[string]any{"item": it})
				return
			}
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	base, _ := url.Parse(srv.URL)
	s := newTestServer(t)
	s.kpClientCached = kinopubapi.New(&http.Client{Transport: auditRoundTripper(func(r *http.Request) (*http.Response, error) {
		c := r.Clone(r.Context())
		u := *r.URL
		u.Scheme, u.Host = base.Scheme, base.Host
		c.URL = &u
		return http.DefaultTransport.RoundTrip(c)
	})}, kinopubapi.Tokens{AccessToken: "fake-test-token", Expiry: time.Now().Add(time.Hour)})
	return s
}

// outside replaces both databases for one test.
func outside(t *testing.T, h http.HandlerFunc) {
	t.Helper()
	srv := httptest.NewServer(h)
	oldS, oldW := shikimoriBase, wikidataURL
	shikimoriBase, wikidataURL = srv.URL, srv.URL+"/sparql"
	t.Cleanup(func() { srv.Close(); shikimoriBase, wikidataURL = oldS, oldW })
}

func askSeries(t *testing.T, s *Server, id string) string {
	t.Helper()
	w := httptest.NewRecorder()
	s.handleDiscoverSeries(w, httptest.NewRequest("GET", "/api/discover/series?id="+id, nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	var body struct{ Items []SeriesItem }
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, it := range body.Items {
		line := fmt.Sprintf("%s:%s %d", it.ID, it.Title, it.Year)
		for mark, on := range map[string]bool{" here": it.Current, " watched": it.Watched, " missing": it.Missing} {
			if on {
				line += mark
			}
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

func wikiRow(series, id, title, date, kp, imdb, kind string) string {
	v := func(s string) string { return fmt.Sprintf(`{"value":%q}`, s) }
	row := fmt.Sprintf(`{"f":%s,"ru":%s,"date":%s,"kp":%s,"imdb":%s,"kind":%s`, v(id), v(title), v(date+"T00:00:00Z"), v(kp), v(imdb), v(kind))
	if series != "" {
		row += `,"s":` + v(series)
	}
	return row + "}"
}

func film(id, title string, year, kp, watched int) kinopubapi.Item {
	return kinopubapi.Item{ID: json.Number(id), Type: "movie", Title: title, Year: year, Kinopoisk: kp, IMDB: 1000 + kp,
		Videos: []kinopubapi.Video{{Number: 1, Watching: kinopubapi.Watching{Status: watched}}}}
}

func TestSeriesOfFilms(t *testing.T) {
	calls := 0
	outside(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		rows := []string{}
		if strings.Contains(r.URL.Query().Get("query"), "P179") {
			for i := range 6 {
				rows = append(rows, wikiRow("universe", fmt.Sprint("u", i), fmt.Sprint("Чужое кино ", i), "2010-01-01", fmt.Sprint(900+i), fmt.Sprint("tt", 5900+i), "Q11424"))
			}
			rows = append(rows,
				wikiRow("dune", "d3", "Дюна: Часть третья", "2026-12-18", "3", "tt1003", "Q11424"),
				wikiRow("dune", "d2", "Дюна: Часть вторая", "2024-02-28", "2", "tt1002", "Q11424"),
				wikiRow("dune", "d1", "Дюна", "2021-09-03", "1", "tt1001", "Q11424"),
				wikiRow("dune", "g", "Дюна: игра", "2022-09-03", "", "tt7777", "Q7889"),
			)
		} else {
			rows = append(rows, wikiRow("", "d1", "Дюна", "2021-09-03", "1", "tt1001", "Q11424"))
		}
		fmt.Fprintf(w, `{"results":{"bindings":[%s]}}`, strings.Join(rows, ","))
	})
	old := film("13", "Дюна / Dune", 1984, 77, 0)
	s := seriesServer(t, []kinopubapi.Item{old, film("11", "Дюна / Dune", 2021, 1, 1), film("12", "Дюна: Часть вторая / Dune: Part Two", 2024, 2, 0)})
	want := "11:Дюна 2021 watched\n12:Дюна: Часть вторая 2024 here\n:Дюна: Часть третья 2026 missing"
	if got := askSeries(t, s, "12"); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	// Watching something changes the marks, not the outside databases.
	s.forgetProgressCaches("12")
	before := calls
	if got := askSeries(t, s, "12"); got != want || calls != before {
		t.Errorf("second answer (%d new calls)\n%s", calls-before, got)
	}
}

func TestSeriesOfAnimeKeepsSeasonsTogether(t *testing.T) {
	outside(t, func(w http.ResponseWriter, r *http.Request) {
		all := map[string]string{
			"1": `{"id":1,"name":"Kyojin","russian":"Титаны","kind":"tv","aired_on":"2013-04-07"}`,
			"2": `{"id":2,"name":"Kyojin Season 2","russian":"Титаны 2","kind":"tv","aired_on":"2017-04-01"}`,
			"3": `{"id":3,"name":"Kyojin: Lost","russian":"Титаны: Потерянные","kind":"movie","aired_on":"2018-01-01"}`,
			"4": `{"id":4,"name":"Kyojin Recap","russian":"Титаны: Рекап","kind":"movie","aired_on":"2014-01-01"}`,
			"5": `{"id":5,"name":"Song","russian":"Песня","kind":"music","aired_on":"2014-01-01"}`,
			"6": `{"id":6,"name":"Other","russian":"Чужое","kind":"tv","aired_on":"2014-01-01"}`,
			"7": `{"id":7,"name":"Kyojin Gaiden","russian":"Начало","kind":"ova","aired_on":"2015-01-01"}`,
		}
		q := r.URL.Query()
		switch {
		case r.URL.Path == "/api/animes/1/franchise":
			fmt.Fprint(w, `{"links":[{"source_id":1,"target_id":2,"relation":"sequel"},{"source_id":2,"target_id":3,"relation":"side_story"},
				{"source_id":1,"target_id":4,"relation":"summary"},{"source_id":1,"target_id":5,"relation":"side_story"},
				{"source_id":1,"target_id":6,"relation":"character"},{"source_id":1,"target_id":7,"relation":"prequel"}]}`)
		case q.Get("ids") != "":
			var out []string
			for _, id := range strings.Split(q.Get("ids"), ",") {
				out = append(out, all[id])
			}
			fmt.Fprintf(w, "[%s]", strings.Join(out, ","))
		case q.Get("search") != "":
			fmt.Fprintf(w, "[%s,%s]", all["2"], all["1"])
		default:
			http.NotFound(w, r)
		}
	})
	season := func(n int) kinopubapi.Season {
		return kinopubapi.Season{Number: n, Episodes: []kinopubapi.Episode{{Number: 1}}}
	}
	show := kinopubapi.Item{ID: "21", Type: "serial", Title: "Титаны / Kyojin", Year: 2013,
		Genres: []kinopubapi.NamedID{{Title: "Аниме"}}, Seasons: []kinopubapi.Season{season(1), season(2)}}
	ova := kinopubapi.Item{ID: "22", Type: "serial", Title: "Начало / Kyojin Gaiden", Year: 2014}
	s := seriesServer(t, []kinopubapi.Item{show, ova})
	want := "21:Титаны 2013 here\n22:Начало 2014\n:Титаны: Потерянные 2018 missing"
	if got := askSeries(t, s, "21"); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestSeriesIsEmptyWhenTheDatabasesAreDown(t *testing.T) {
	outside(t, func(w http.ResponseWriter, r *http.Request) { http.Error(w, "down", http.StatusBadGateway) })
	s := seriesServer(t, []kinopubapi.Item{film("11", "Дюна", 2021, 1, 0)})
	if got := askSeries(t, s, "11"); got != "" {
		t.Errorf("got %s", got)
	}
}

func TestSeriesAsksAgainWhenTooFast(t *testing.T) {
	old := seriesRetry
	seriesRetry = time.Millisecond
	t.Cleanup(func() { seriesRetry = old })
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls++; calls == 1 {
			http.Error(w, "slow down", http.StatusTooManyRequests)
			return
		}
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer srv.Close()
	var out struct{ OK bool }
	if err := getSeriesJSON(t.Context(), srv.URL, &out); err != nil || !out.OK || calls != 2 {
		t.Errorf("err %v, ok %v, calls %d", err, out.OK, calls)
	}
}
