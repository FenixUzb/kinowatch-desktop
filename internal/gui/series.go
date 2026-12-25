package gui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// ---------------------------------------------------------------------------
// "The same series": the parts of one story by the year they came out.
//
// kino.watch does not know which titles belong together. For anime the answer
// comes from Shikimori, for everything else from Wikidata; each part is then
// looked up in the catalog. What the catalog does not have stays in the list,
// marked as missing.
// ---------------------------------------------------------------------------

// SeriesItem is one part of a series.
type SeriesItem struct {
	DiscoverItem
	Current bool `json:"current,omitempty"`
	Watched bool `json:"watched,omitempty"`
	Missing bool `json:"missing,omitempty"` // not in the catalog
}

// seriesPart is a part as the outside database describes it.
type seriesPart struct {
	Title    string    `json:"title"`
	Original string    `json:"original"`
	Date     time.Time `json:"date"`
	KP       int       `json:"kp"`
	IMDB     int       `json:"imdb"`
	Serial   bool      `json:"serial"`
	Minor    bool      `json:"minor"` // a recap: shown only if the catalog has it
	Anime    bool      `json:"anime"`
}

const (
	seriesMax      = 40 // a longer list is a universe, not a series
	seriesLookups  = 4  // catalog requests at a time
	seriesBodySize = 4 << 20
)

var (
	seriesHTTPClient = &http.Client{Timeout: 15 * time.Second}
	shikimoriBase    = "https://shikimori.io"
	wikidataURL      = "https://query.wikidata.org/sparql"
)

func (s *Server) handleDiscoverSeries(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	s.writeCachedJSONFor(w, "series:"+id, func() (any, time.Duration, error) {
		// The player asks again at the end of a film; the viewer leaving the card
		// must not throw away an answer that is almost ready.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 40*time.Second)
		defer cancel()
		item, err := client.Item(ctx, id)
		if err != nil {
			return nil, 0, err
		}
		parts, err := s.seriesParts(ctx, item)
		if err != nil {
			// The card is fine without this row: say nothing and ask again soon.
			return map[string]any{"items": []SeriesItem{}}, time.Minute, nil
		}
		items, whole := matchSeries(ctx, client, item, parts)
		ttl := 30 * time.Minute
		if !whole {
			ttl = time.Minute
		}
		return map[string]any{"items": items}, ttl, nil
	})
}

// seriesParts asks the outside databases, at most once a day for a title.
func (s *Server) seriesParts(ctx context.Context, item kinopubapi.Item) ([]seriesPart, error) {
	key := "seriesparts:" + item.ID.String()
	if raw, _, ok := s.apiCache.get(key); ok {
		var parts []seriesPart
		if json.Unmarshal(raw, &parts) == nil {
			return parts, nil
		}
	}
	var parts []seriesPart
	var err error
	if isAnime(item) {
		parts, err = shikimoriSeries(ctx, item)
	}
	if len(parts) < 2 {
		more, wErr := wikidataSeries(ctx, item)
		if len(more) >= 2 {
			parts, err = more, nil
		} else if err == nil {
			err = wErr
		}
	}
	if err != nil {
		return nil, err
	}
	if parts == nil {
		parts = []seriesPart{}
	}
	if raw, mErr := json.Marshal(parts); mErr == nil {
		s.apiCache.set(key, raw, "application/json", 24*time.Hour)
	}
	return parts, nil
}

func isAnime(item kinopubapi.Item) bool {
	for _, g := range item.Genres {
		if strings.Contains(strings.ToLower(g.Title), "аниме") {
			return true
		}
	}
	return false
}

// Both databases limit how often one address may ask.
var (
	seriesTurnMu sync.Mutex
	seriesTurnAt time.Time
	seriesGap    = 250 * time.Millisecond
	seriesRetry  = 2 * time.Second
)

// seriesTurn waits for this request's turn, and at least for the given time.
func seriesTurn(ctx context.Context, atLeast time.Duration) error {
	seriesTurnMu.Lock()
	at := time.Now().Add(atLeast)
	if at.Before(seriesTurnAt) {
		at = seriesTurnAt
	}
	seriesTurnAt = at.Add(seriesGap)
	seriesTurnMu.Unlock()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(time.Until(at)):
		return nil
	}
}

func getSeriesJSON(ctx context.Context, addr string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, addr, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "KinoWatch")
	req.Header.Set("Accept", "application/json")
	if err := seriesTurn(ctx, 0); err != nil {
		return err
	}
	resp, err := seriesHTTPClient.Do(req)
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		resp.Body.Close()
		if err := seriesTurn(ctx, seriesRetry); err != nil {
			return err
		}
		if resp, err = seriesHTTPClient.Do(req); err != nil {
			return err
		}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", req.URL.Host, resp.Status)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, seriesBodySize)).Decode(out)
}

// --- Shikimori -------------------------------------------------------------

type shikimoriAnime struct {
	ID      int    `json:"id"`
	Name    string `json:"name"`
	Russian string `json:"russian"`
	Kind    string `json:"kind"`
	AiredOn string `json:"aired_on"`
}

func (a shikimoriAnime) date() time.Time {
	t, _ := time.Parse("2006-01-02", a.AiredOn)
	return t
}

func shikimoriSeries(ctx context.Context, item kinopubapi.Item) ([]seriesPart, error) {
	title, original := itemTitles(item)
	found := 0
	for _, q := range []string{original, title} {
		if q == "" {
			continue
		}
		var list []shikimoriAnime
		if err := getSeriesJSON(ctx, shikimoriBase+"/api/animes?limit=20&search="+url.QueryEscape(q), &list); err != nil {
			return nil, err
		}
		if found = pickAnime(list, title, original, item.Year); found != 0 {
			break
		}
	}
	if found == 0 {
		return nil, nil
	}
	var fr struct {
		Links []shikimoriLink `json:"links"`
	}
	if err := getSeriesJSON(ctx, fmt.Sprintf("%s/api/animes/%d/franchise", shikimoriBase, found), &fr); err != nil {
		return nil, err
	}
	ids, recaps := sameStory(found, fr.Links)
	var parts []seriesPart
	for len(ids) > 0 {
		n := min(len(ids), 50)
		q := make([]string, n)
		for i, id := range ids[:n] {
			q[i] = strconv.Itoa(id)
		}
		ids = ids[n:]
		var list []shikimoriAnime
		if err := getSeriesJSON(ctx, shikimoriBase+"/api/animes?limit=50&ids="+strings.Join(q, ","), &list); err != nil {
			return nil, err
		}
		for _, a := range list {
			switch a.Kind {
			case "tv", "movie", "ova", "ona", "tv_special":
			default:
				continue // clips, adverts, bonus specials
			}
			if a.date().IsZero() {
				continue
			}
			name := a.Russian
			if name == "" {
				name = a.Name
			}
			parts = append(parts, seriesPart{
				Title: name, Original: a.Name, Date: a.date(), Anime: true,
				Serial: a.Kind != "movie", Minor: recaps[a.ID] && a.ID != found,
			})
		}
	}
	return byDate(parts), nil
}

type shikimoriLink struct {
	Source   int    `json:"source_id"`
	Target   int    `json:"target_id"`
	Relation string `json:"relation"`
}

// pickAnime finds the title of the card among the search results: the same name
// and the year at most one off. 0 when nothing is certain.
func pickAnime(list []shikimoriAnime, title, original string, year int) int {
	best, bestScore := 0, 0
	for _, a := range list {
		if a.date().IsZero() || abs(a.date().Year()-year) > 1 {
			continue
		}
		score := 0
		if sameName(a.Name, original) {
			score += 4
		}
		if sameName(a.Russian, title) {
			score += 4
		}
		if score == 0 {
			continue
		}
		if a.date().Year() == year {
			score += 2
		}
		if a.Kind == "tv" {
			score++
		}
		if score > bestScore {
			best, bestScore = a.ID, score
		}
	}
	return best
}

// sameStory walks the links from one anime. Shared characters, a shared world and adverts do not
// make a series; recaps are told apart.
func sameStory(from int, links []shikimoriLink) (ids []int, recaps map[int]bool) {
	next := map[int][]int{}
	recaps = map[int]bool{}
	for _, l := range links {
		switch l.Relation {
		case "character", "other", "adaptation", "alternative_setting":
			continue
		case "summary":
			recaps[l.Target] = true
		}
		next[l.Source] = append(next[l.Source], l.Target)
		next[l.Target] = append(next[l.Target], l.Source)
	}
	seen := map[int]bool{from: true}
	ids = []int{from}
	for i := 0; i < len(ids); i++ {
		for _, id := range next[ids[i]] {
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id)
			}
		}
	}
	return ids, recaps
}

// --- Wikidata --------------------------------------------------------------

// Things with an IMDb number that are no part to watch: games, episodes,
// seasons, shorts, unmade films.
var notAPart = map[string]bool{
	"Q7889": true, "Q21191270": true, "Q3464665": true, "Q24862": true, "Q18011172": true,
	"Q1983062": true, "Q865493": true,
}

type wikidataPart struct {
	seriesPart
	id, series string
}

const wikidataQuery = `SELECT ?s ?f (SAMPLE(?r) AS ?ru) (SAMPLE(?e) AS ?en) (MIN(?d) AS ?date) (SAMPLE(?k) AS ?kp) (SAMPLE(?i) AS ?imdb) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?c),"entity/");separator=",") AS ?kind) WHERE {
 hint:Query hint:optimizer "None".
 ?m wdt:%s "%s".
 %s
 ?f wdt:P345 ?i. ?f wdt:P31 ?c.
 OPTIONAL{?f wdt:P2603 ?k}
 OPTIONAL{?f wdt:P577|wdt:P580 ?d}
 OPTIONAL{?f rdfs:label ?r. FILTER(LANG(?r)="ru")}
 OPTIONAL{?f rdfs:label ?e. FILTER(LANG(?e)="en")}
} GROUP BY ?s ?f LIMIT 400`

func wikidataSeries(ctx context.Context, item kinopubapi.Item) ([]seriesPart, error) {
	prop, value := "P345", formatImdbID(item.IMDB)
	if value == "" {
		if item.Kinopoisk <= 0 {
			return nil, nil
		}
		prop, value = "P2603", strconv.Itoa(item.Kinopoisk)
	}
	ask := func(link string) ([]wikidataPart, error) {
		var out wikidataAnswer
		q := url.Values{"format": {"json"}, "query": {fmt.Sprintf(wikidataQuery, prop, value, link)}}
		if err := getSeriesJSON(ctx, wikidataURL+"?"+q.Encode(), &out); err != nil {
			return nil, err
		}
		return out.parts(), nil
	}
	var chain, groups []wikidataPart
	var chainErr, groupErr error
	var wg sync.WaitGroup
	wg.Go(func() { chain, chainErr = ask(`?m (wdt:P155|wdt:P156)* ?f.`) })
	wg.Go(func() { groups, groupErr = ask(`?m wdt:P179 ?s. ?f wdt:P179 ?s.`) })
	wg.Wait()
	parts := joinSeries(chain, groups, item)
	if len(parts) < 2 {
		return nil, errors.Join(chainErr, groupErr)
	}
	return parts, nil
}

type wikidataAnswer struct {
	Results struct {
		Bindings []map[string]struct {
			Value string `json:"value"`
		} `json:"bindings"`
	} `json:"results"`
}

func (a wikidataAnswer) parts() []wikidataPart {
	var out []wikidataPart
next:
	for _, b := range a.Results.Bindings {
		serial := false
		for _, k := range strings.Split(b["kind"].Value, ",") {
			if notAPart[k] {
				continue next
			}
			switch k {
			case "Q5398426", "Q581714", "Q1259759", "Q63952888", "Q117467246":
				serial = true
			}
		}
		date, err := time.Parse(time.RFC3339, b["date"].Value)
		if err != nil {
			continue
		}
		p := wikidataPart{id: b["f"].Value, series: b["s"].Value}
		p.Title, p.Original, p.Date, p.Serial = b["ru"].Value, b["en"].Value, date, serial
		if p.Title == "" {
			p.Title = p.Original
		}
		if p.Title == "" {
			continue
		}
		p.KP, _ = strconv.Atoi(b["kp"].Value)
		p.IMDB, _ = strconv.Atoi(strings.TrimPrefix(b["imdb"].Value, "tt"))
		out = append(out, p)
	}
	return out
}

// joinSeries puts the chain "follows / followed by" together with one named
// series. A film may be in several ("Avengers", "MCU phase one", "The Infinity
// Saga"): the one whose parts share its name wins, then the smaller one.
func joinSeries(chain, groups []wikidataPart, item kinopubapi.Item) []seriesPart {
	title, _ := itemTitles(item)
	word := firstWord(title)
	bySeries := map[string][]wikidataPart{}
	for _, p := range groups {
		bySeries[p.series] = append(bySeries[p.series], p)
	}
	var best []wikidataPart
	bestShare, bestKey := -1.0, ""
	for key, list := range bySeries {
		if len(list) < 2 || len(list) > seriesMax {
			continue
		}
		same := 0
		for _, p := range list {
			if word != "" && firstWord(p.Title) == word {
				same++
			}
		}
		share := float64(same) / float64(len(list))
		if share > bestShare || share == bestShare && (len(list) < len(best) || len(list) == len(best) && key < bestKey) {
			best, bestShare, bestKey = list, share, key
		}
	}
	if len(chain) > seriesMax {
		chain = nil
	}
	seen := map[string]bool{}
	var out []seriesPart
	for _, p := range append(append([]wikidataPart{}, chain...), best...) {
		if !seen[p.id] {
			seen[p.id] = true
			out = append(out, p.seriesPart)
		}
	}
	return byDate(out)
}

// --- The catalog -----------------------------------------------------------

// matchSeries finds the parts in the catalog. whole is false when a request
// failed, so the answer should not be kept for long.
func matchSeries(ctx context.Context, client *kinopubapi.Client, item kinopubapi.Item, parts []seriesPart) (out []SeriesItem, whole bool) {
	out = []SeriesItem{}
	if len(parts) < 2 {
		return out, true
	}
	var mu sync.Mutex
	whole = true
	known := map[string]kinopubapi.Item{item.ID.String(): item}
	fail := func() { mu.Lock(); whole = false; mu.Unlock() }
	search := func(q string) {
		page, err := client.Search(ctx, q, 1)
		if err != nil {
			fail()
			return
		}
		mu.Lock()
		defer mu.Unlock()
		for _, it := range page.Items {
			if _, ok := known[it.ID.String()]; !ok {
				known[it.ID.String()] = it
			}
		}
	}
	match := func(p seriesPart) string {
		if partIs(p, item) {
			return item.ID.String()
		}
		best := ""
		for id, it := range known {
			if partIs(p, it) && (best == "" || id < best) {
				best = id
			}
		}
		return best
	}

	// One search by the common name usually brings the whole series.
	title, _ := itemTitles(item)
	search(baseName(title))
	var left []string
	for _, p := range parts {
		if match(p) == "" {
			left = append(left, p.Title)
		}
	}
	each(left, search)

	ids := make([]string, len(parts))
	inList := map[string]bool{}
	for i, p := range parts {
		if ids[i] = match(p); ids[i] != "" {
			inList[ids[i]] = true
		}
	}
	// The databases do not know the card itself under this number or year: then
	// the list may well be about something else.
	if !inList[item.ID.String()] {
		return out, whole
	}

	// The full cards know the seasons and what has been watched.
	var full []string
	for id := range inList {
		if id != item.ID.String() {
			full = append(full, id)
		}
	}
	each(full, func(id string) {
		it, err := client.Item(ctx, id)
		if err != nil {
			fail()
			return
		}
		mu.Lock()
		known[id] = it
		mu.Unlock()
	})

	shown := map[string]bool{}
	for i, p := range parts {
		id := ids[i]
		if id == "" {
			if p.Minor || !p.Anime && p.KP == 0 || seasonOf(p, known, inList) {
				continue
			}
			out = append(out, SeriesItem{Missing: true, DiscoverItem: DiscoverItem{
				Title: p.Title, OriginalTitle: p.Original, Year: p.Date.Year(), IsSerial: p.Serial,
				ImdbID: formatImdbID(p.IMDB), KinopoiskID: p.KP,
			}})
			continue
		}
		if shown[id] {
			continue
		}
		shown[id] = true
		it := known[id]
		out = append(out, SeriesItem{DiscoverItem: toDiscoverItem(it), Current: id == item.ID.String(), Watched: allWatched(it)})
	}
	if len(out) < 2 {
		return []SeriesItem{}, whole
	}
	return out, whole
}

func each(list []string, do func(string)) {
	sem := make(chan struct{}, seriesLookups)
	var wg sync.WaitGroup
	for _, v := range list {
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			do(v)
		})
	}
	wg.Wait()
}

// partIs tells whether the catalog item is this part. The numbers decide when
// both sides have them; otherwise the name, the year and film-or-series must agree.
func partIs(p seriesPart, it kinopubapi.Item) bool {
	if p.KP > 0 && it.Kinopoisk > 0 {
		return p.KP == it.Kinopoisk
	}
	if p.IMDB > 0 && it.IMDB > 0 {
		return p.IMDB == it.IMDB
	}
	title, original := itemTitles(it)
	if !sameName(p.Title, title) && !sameName(p.Original, original) {
		return false
	}
	film := it.Type == "movie" || it.Type == "3d" || it.Type == "documovie" || it.Type == "concert"
	// OVA and web releases are kept in the catalog either way.
	if film && p.Serial && !p.Anime || !film && !p.Serial {
		return false
	}
	return abs(p.Date.Year()-it.Year) <= 1
}

// seasonOf: Shikimori counts every season as a title of its own, the catalog
// keeps them in one. Such a season is in the catalog already.
func seasonOf(p seriesPart, known map[string]kinopubapi.Item, inList map[string]bool) bool {
	if !p.Anime || !p.Serial {
		return false
	}
	name, original := normalName(p.Title), normalName(p.Original)
	for id := range inList {
		it := known[id]
		if len(it.Seasons) < 2 || p.Date.Year() < it.Year {
			continue
		}
		t, o := itemTitles(it)
		if startsWithName(name, normalName(t)) || startsWithName(original, normalName(o)) {
			return true
		}
	}
	return false
}

func startsWithName(name, start string) bool {
	return start != "" && (name == start || strings.HasPrefix(name, start+" "))
}

func allWatched(it kinopubapi.Item) bool {
	n := 0
	for _, v := range it.Videos {
		if v.Watching.Status != 1 {
			return false
		}
		n++
	}
	for _, s := range it.Seasons {
		for _, e := range s.Episodes {
			if e.Watched != 1 && e.Watching.Status != 1 {
				return false
			}
			n++
		}
	}
	return n > 0
}

// --- Names -----------------------------------------------------------------

func itemTitles(it kinopubapi.Item) (title, original string) {
	title, original = splitTitle(it.Title)
	if it.Subname != "" {
		original = it.Subname
	}
	return title, original
}

// normalName leaves only small letters, digits and single spaces.
func normalName(s string) string {
	return strings.Join(strings.FieldsFunc(strings.ReplaceAll(strings.ToLower(s), "ё", "е"), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}), " ")
}

func sameName(a, b string) bool {
	a, b = normalName(a), normalName(b)
	return a != "" && a == b
}

func firstWord(s string) string {
	w, _, _ := strings.Cut(normalName(s), " ")
	return w
}

var trailingNumber = regexp.MustCompile(`\s+\d{1,2}$`)

// baseName is the name the parts have in common: "Дюна: Часть вторая" → "Дюна".
func baseName(title string) string {
	base, _, _ := strings.Cut(title, ":")
	base = strings.TrimSpace(trailingNumber.ReplaceAllString(strings.TrimSpace(base), ""))
	if len([]rune(base)) < 2 {
		return title
	}
	return base
}

func byDate(parts []seriesPart) []seriesPart {
	sort.SliceStable(parts, func(a, b int) bool { return parts[a].Date.Before(parts[b].Date) })
	return parts
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}
