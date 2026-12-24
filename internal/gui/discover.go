package gui

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// ---------------------------------------------------------------------------
// Normalized DTOs (stable contract for the frontend, decoupled from the raw
// kino.watch schema).
// ---------------------------------------------------------------------------

// DiscoverItem is a catalog card.
type DiscoverItem struct {
	ID              string   `json:"id"`
	Type            string   `json:"type"`
	Title           string   `json:"title"`
	OriginalTitle   string   `json:"originalTitle,omitempty"`
	Year            int      `json:"year"`
	Poster          string   `json:"poster"`
	WidePoster      string   `json:"widePoster,omitempty"`
	Director        string   `json:"director,omitempty"`
	Rating          float64  `json:"rating"` // kino.watch local rating
	ImdbRating      float64  `json:"imdbRating"`
	KinopoiskRating float64  `json:"kinopoiskRating"`
	ImdbID          string   `json:"imdbId,omitempty"`
	KinopoiskID     int      `json:"kinopoiskId,omitempty"`
	Quality         int      `json:"quality,omitempty"`
	Voice           string   `json:"voice,omitempty"`
	AgeRating       int      `json:"ageRating,omitempty"`
	Finished        bool     `json:"finished,omitempty"`
	InWatchlist     bool     `json:"inWatchlist,omitempty"`
	Subscribed      bool     `json:"subscribed,omitempty"`
	TrailerID       string   `json:"trailerId,omitempty"`
	TrailerURL      string   `json:"trailerUrl,omitempty"`
	Genres          []string `json:"genres,omitempty"`
	GenreIDs        []int    `json:"genreIds,omitempty"`
	CountryIDs      []int    `json:"countryIds,omitempty"`
	Plot            string   `json:"plot,omitempty"`
	IsSerial        bool     `json:"isSerial"`
	Subtitle        string   `json:"subtitle,omitempty"`    // watching progress label
	NewCount        int      `json:"newCount,omitempty"`    // unread/new episodes count
	WatchedAt       int64    `json:"watchedAt,omitempty"`   // history last_seen (unix), for date grouping
	WatchedTime     int      `json:"watchedTime,omitempty"` // history only: stopped here, seconds
	Duration        int      `json:"duration,omitempty"`    // history only: length of what was watched, seconds
	Season          int      `json:"season,omitempty"`      // history last-watched season (0 = n/a)
	Episode         int      `json:"episode,omitempty"`     // history last-watched episode
}

// splitTitle separates a kino.watch combined "Русское / Original" title.
func splitTitle(s string) (title, original string) {
	if i := strings.Index(s, " / "); i > 0 {
		return strings.TrimSpace(s[:i]), strings.TrimSpace(s[i+3:])
	}
	return s, ""
}

// DiscoverPage is a paginated list of items.
type DiscoverPage struct {
	Items   []DiscoverItem `json:"items"`
	Page    int            `json:"page"`
	HasMore bool           `json:"hasMore"`
	Total   int            `json:"total"`
}

// DiscoverAudio is one озвучка the user can pick before downloading.
type DiscoverAudio struct {
	EpisodeKeys []string `json:"episodeKeys,omitempty"`
	Index       int      `json:"index"`
	Lang        string   `json:"lang"`
	Type        string   `json:"type"`
	Author      string   `json:"author"`
	Label       string   `json:"label"`
	// Filter is the substring the download audio-preference should match
	// against the HLS track name (author when present, else type/lang).
	Filter string `json:"filter"`
	// Codec is the audio codec ("ac3", "aac", …) and Channels the channel count.
	// Surround variants (e.g. AC3 5.1) are listed as SEPARATE picker entries from
	// the plain stereo dub so the user can pick exactly one; the frontend uses
	// Surround to build a precise selection that distinguishes them.
	Codec    string `json:"codec,omitempty"`
	Channels int    `json:"channels,omitempty"`
	Surround bool   `json:"surround"`
}

// DiscoverEpisode is a single selectable episode.
type DiscoverEpisode struct {
	ID          int    `json:"id,omitempty"`
	Season      int    `json:"season"`
	Episode     int    `json:"episode"`
	Title       string `json:"title"`
	Thumbnail   string `json:"thumbnail,omitempty"`
	Duration    int    `json:"duration,omitempty"`
	WatchedTime int    `json:"watchedTime,omitempty"`
	Watched     bool   `json:"watched"`
}

// DiscoverSeason groups episodes.
type DiscoverSeason struct {
	Number   int               `json:"number"`
	Episodes []DiscoverEpisode `json:"episodes"`
	Audios   []DiscoverAudio   `json:"audios"`
}

// DiscoverDetail is the full title view.
type DiscoverDetail struct {
	DiscoverItem
	Plot         string           `json:"plot,omitempty"`
	Cast         string           `json:"cast,omitempty"`
	Countries    []string         `json:"countries,omitempty"`
	DurationMin  int              `json:"durationMin,omitempty"`
	Audios       []DiscoverAudio  `json:"audios"`
	Seasons      []DiscoverSeason `json:"seasons,omitempty"`
	EpisodeCount int              `json:"episodeCount"`
	ItemURL      string           `json:"itemUrl"`
	// Qualities are the distinct downloadable resolutions actually available for
	// this title (highest first), so the download menu shows real options instead
	// of a hardcoded list.
	Qualities []string `json:"qualities,omitempty"`
}

// DiscoverCollection is a подборка card.
type DiscoverCollection struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Poster string `json:"poster"`
}

// DiscoverBookmark is a bookmark-folder card (закладки).
type DiscoverBookmark struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Count int    `json:"count"`
}

// NamedRef is a generic {id,title} for genres etc.
type NamedRef struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// ---------------------------------------------------------------------------
// Conversion helpers
// ---------------------------------------------------------------------------

func titleNames(ns []kinopubapi.NamedID) []string {
	out := make([]string, 0, len(ns))
	for _, n := range ns {
		if n.Title != "" {
			out = append(out, n.Title)
		}
	}
	return out
}

func titleIDs(ns []kinopubapi.NamedID) []int {
	out := make([]int, 0, len(ns))
	for _, n := range ns {
		if v, err := strconv.Atoi(n.ID.String()); err == nil && v > 0 {
			out = append(out, v)
		}
	}
	return out
}

func formatImdbID(n int) string {
	if n <= 0 {
		return ""
	}
	return fmt.Sprintf("tt%07d", n)
}

func toDiscoverItem(it kinopubapi.Item) DiscoverItem {
	title, original := splitTitle(it.Title)
	if it.Subname != "" {
		original = it.Subname
	}
	trID, trURL := "", ""
	if it.Trailer != nil {
		trID = it.Trailer.ID.String()
		trURL = it.Trailer.URL
	}
	return DiscoverItem{
		ID:              it.ID.String(),
		Type:            it.Type,
		Title:           title,
		OriginalTitle:   original,
		Year:            it.Year,
		Poster:          it.Posters.Best(),
		WidePoster:      it.Posters.Wide,
		Director:        it.Director,
		Rating:          float64(it.RatingPercent) / 10, // kino.watch liked% → 0–10 score
		ImdbRating:      it.IMDBRating,
		KinopoiskRating: it.KinopoiskRate,
		ImdbID:          formatImdbID(it.IMDB),
		KinopoiskID:     it.Kinopoisk,
		Quality:         it.Quality,
		Voice:           it.Voice,
		AgeRating:       it.AgeRating,
		Finished:        it.Finished,
		InWatchlist:     it.InWatchlist,
		Subscribed:      it.Subscribed,
		TrailerID:       trID,
		TrailerURL:      trURL,
		Genres:          titleNames(it.Genres),
		GenreIDs:        titleIDs(it.Genres),
		CountryIDs:      titleIDs(it.Countries),
		Plot:            it.Plot,
		IsSerial:        len(it.Seasons) > 0 || strings.Contains(it.Type, "serial") || strings.Contains(it.Type, "show"),
		Subtitle:        it.Note,
		NewCount:        it.New,
		WatchedAt:       it.WatchedAt,
		Season:          it.HistSeason,
		Episode:         it.HistEpisode,
		WatchedTime:     it.HistTime,
		Duration:        it.HistDuration,
	}
}

func toDiscoverItems(items []kinopubapi.Item) []DiscoverItem {
	out := make([]DiscoverItem, 0, len(items))
	for _, it := range items {
		out = append(out, toDiscoverItem(it))
	}
	return out
}

func audioLabel(a kinopubapi.Audio) (label, filter string) {
	var parts []string
	if a.Type.Title != "" {
		parts = append(parts, a.Type.Title)
	}
	if a.Author.Title != "" {
		parts = append(parts, a.Author.Title)
	}
	label = strings.Join(parts, " · ")
	// The HLS track NAME most reliably contains the author/studio; fall back to
	// the type, then language.
	switch {
	case a.Author.Title != "":
		filter = a.Author.Title
	case a.Type.Title != "":
		filter = a.Type.Title
	default:
		filter = a.Lang
	}
	if label == "" {
		if a.Lang != "" {
			label = a.Lang
		} else {
			label = fmt.Sprintf("Дорожка %d", a.Index)
		}
	}
	// Tag surround/codec variants so the plain stereo dub and its AC3/5.1 sibling
	// are distinct picker entries (and distinct dedupe keys) rather than collapsed.
	if sfx := audioCodecSuffix(a); sfx != "" {
		label += " · " + sfx
	}
	return label, filter
}

// surroundCodecs are codecs that indicate a separate surround variant of a dub.
var surroundCodecs = map[string]bool{
	"ac3": true, "eac3": true, "e-ac3": true, "dts": true, "dts-hd": true,
	"truehd": true, "true-hd": true,
}

// audioIsSurround reports whether an audio track is a surround/codec variant
// (e.g. AC3 5.1) as opposed to the plain stereo dub.
func audioIsSurround(a kinopubapi.Audio) bool {
	if surroundCodecs[strings.ToLower(strings.TrimSpace(a.Codec))] {
		return true
	}
	return a.Channels >= 6
}

// audioCodecSuffix returns a short human suffix for a surround variant, e.g.
// "AC3 5.1", or "" for a plain stereo track.
func audioCodecSuffix(a kinopubapi.Audio) string {
	if !audioIsSurround(a) {
		return ""
	}
	codec := strings.ToUpper(strings.TrimSpace(a.Codec))
	if codec == "" {
		codec = "Surround"
	}
	switch {
	case a.Channels >= 8:
		return codec + " 7.1"
	case a.Channels >= 6:
		return codec + " 5.1"
	default:
		return codec
	}
}

// collectAudios returns the distinct voiceovers across all episodes/videos.
// Studios can change between seasons, so the first episode is not representative.
func collectAudios(it kinopubapi.Item) []DiscoverAudio {
	var src []kinopubapi.Audio
	add := func(audios []kinopubapi.Audio) {
		for i, audio := range audios {
			if audio.Index == 0 {
				audio.Index = i
			}
			src = append(src, audio)
		}
	}
	switch {
	case len(it.Seasons) > 0:
		for _, sea := range it.Seasons {
			for _, ep := range sea.Episodes {
				add(ep.Audios)
			}
		}
	case len(it.Videos) > 0:
		for _, v := range it.Videos {
			add(v.Audios)
		}
	}

	seen := map[catalogAudioKey]bool{}
	seenUnnamed := map[string]bool{}
	labelCounts := map[string]int{}
	labelLanguages := map[string]map[string]bool{}
	for _, audio := range src {
		label, _ := audioLabel(audio)
		if labelLanguages[label] == nil {
			labelLanguages[label] = map[string]bool{}
		}
		labelLanguages[label][audio.Lang] = true
	}
	out := make([]DiscoverAudio, 0, len(src))
	for _, a := range src {
		label, filter := audioLabel(a)
		if len(labelLanguages[label]) > 1 {
			label += " · " + strings.ToUpper(a.Lang)
		}
		identity := catalogAudioIdentity(a.Lang, a.Type.Title, a.Author.Title, a.Codec, a.Channels)
		duplicate := seen[identity]
		if identity.language == "" && identity.kind == "" && identity.author == "" {
			// With no source metadata, keep the numbered fallback entries distinct.
			duplicate = seenUnnamed[label]
			seenUnnamed[label] = true
		}
		if duplicate {
			continue
		}
		seen[identity] = true
		labelCounts[label]++
		out = append(out, DiscoverAudio{
			Index:    a.Index,
			Lang:     a.Lang,
			Type:     a.Type.Title,
			Author:   a.Author.Title,
			Label:    label,
			Filter:   filter,
			Codec:    a.Codec,
			Channels: a.Channels,
			Surround: audioIsSurround(a),
		})
	}
	// Labels are presentation, not identity: mono/stereo and stereo codecs can
	// share a name. Give colliding renditions separate picker labels as well.
	for i := range out {
		if labelCounts[out[i].Label] > 1 {
			codec := strings.ToUpper(strings.TrimSpace(out[i].Codec))
			if codec == "" {
				codec = "Audio"
			}
			out[i].Label += fmt.Sprintf(" · %s %dch", codec, out[i].Channels)
		}
	}
	return out
}

type catalogAudioKey struct {
	language, kind, author, codec string
	channels                      int
}

func catalogAudioIdentity(language, kind, author, codec string, channels int) catalogAudioKey {
	norm := func(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
	return catalogAudioKey{norm(language), norm(kind), norm(author), strings.ReplaceAll(norm(codec), "-", ""), channels}
}

func collectSeasons(it kinopubapi.Item) ([]DiscoverSeason, int) {
	var seasons []DiscoverSeason
	count := 0
	if len(it.Seasons) > 0 {
		for _, sea := range it.Seasons {
			ds := DiscoverSeason{Number: sea.Number, Audios: collectSeasonAudios(sea.Number, sea.Episodes)}
			for _, ep := range sea.Episodes {
				title := ep.Title
				if title == "" {
					title = fmt.Sprintf("Серия %d", ep.Number)
				}
				epID, _ := strconv.Atoi(ep.ID.String())
				ds.Episodes = append(ds.Episodes, DiscoverEpisode{
					ID:          epID,
					Season:      sea.Number,
					Episode:     ep.Number,
					Title:       title,
					Thumbnail:   ep.Thumbnail,
					Duration:    int(ep.Duration),
					WatchedTime: int(ep.Watching.Time),
					Watched:     ep.Watched > 0,
				})
				count++
			}
			seasons = append(seasons, ds)
		}
		sort.Slice(seasons, func(a, b int) bool { return seasons[a].Number < seasons[b].Number })
	} else {
		count = len(it.Videos)
	}
	return seasons, count
}

// collectQualities returns the distinct downloadable quality labels available
// for an item (e.g. ["2160p","1080p","720p","480p"]), highest first.
// For multi-season series, newer seasons often have higher quality than season 1
// (e.g. S1 in 720p, S2 in 4K/2160p), so we sample both the first and last
// episode with files in EVERY season.
func collectQualities(it kinopubapi.Item) []string {
	maxH := map[string]int{}
	add := func(files []kinopubapi.File) {
		for _, f := range files {
			if f.Quality == "" {
				continue
			}
			if h, ok := maxH[f.Quality]; !ok || f.H > h {
				maxH[f.Quality] = f.H
			}
		}
	}
	if len(it.Seasons) > 0 {
		for _, s := range it.Seasons {
			firstIdx := -1
			lastIdx := -1
			for idx, e := range s.Episodes {
				if len(e.Files) > 0 {
					if firstIdx < 0 {
						firstIdx = idx
					}
					lastIdx = idx
				}
			}
			if firstIdx >= 0 {
				add(s.Episodes[firstIdx].Files)
				if lastIdx > firstIdx {
					add(s.Episodes[lastIdx].Files)
				}
			}
		}
	} else {
		for _, v := range it.Videos {
			if len(v.Files) > 0 {
				add(v.Files)
			}
		}
	}
	labels := make([]string, 0, len(maxH))
	for label := range maxH {
		labels = append(labels, label)
	}
	sort.Slice(labels, func(a, b int) bool { return maxH[labels[a]] > maxH[labels[b]] })
	return labels
}

func toDiscoverDetail(it kinopubapi.Item) DiscoverDetail {
	seasons, count := collectSeasons(it)
	quals := collectQualities(it)
	base := toDiscoverItem(it)
	// Keep base.Quality consistent with the actual highest stream/file available
	// across all seasons (e.g. S2 uploaded in 4K/2160p while legacy metadata says 720).
	for _, q := range quals {
		var qh int
		switch {
		case strings.Contains(strings.ToLower(q), "2160"), strings.Contains(strings.ToLower(q), "4k"):
			qh = 2160
		case strings.Contains(q, "1440"):
			qh = 1440
		case strings.Contains(q, "1080"):
			qh = 1080
		case strings.Contains(q, "720"):
			qh = 720
		case strings.Contains(q, "480"):
			qh = 480
		}
		if qh > base.Quality {
			base.Quality = qh
		}
	}
	d := DiscoverDetail{
		DiscoverItem: base,
		Plot:         it.Plot,
		Cast:         it.Cast,
		Countries:    titleNames(it.Countries),
		DurationMin:  int(it.Duration.Average) / 60,
		Audios:       collectAudios(it),
		Seasons:      seasons,
		EpisodeCount: count,
		ItemURL:      kinopubapi.ItemURL(it.ID.String()),
		Qualities:    quals,
	}
	return d
}

func pageOf(p kinopubapi.ItemsPage) DiscoverPage {
	cur := p.Pagination.Current
	if cur == 0 {
		cur = 1
	}
	return DiscoverPage{
		Items:   toDiscoverItems(p.Items),
		Page:    cur,
		HasMore: p.Pagination.Total > cur,
		Total:   p.Pagination.TotalItems,
	}
}

func queryInt(r *http.Request, key string, def int) int {
	if v := r.URL.Query().Get(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func queryFloat(r *http.Request, key string, def float64) float64 {
	if v := r.URL.Query().Get(key); v != "" {
		if n, err := strconv.ParseFloat(v, 64); err == nil {
			return n
		}
	}
	return def
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

func (s *Server) handleDiscoverSearch(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeErr(w, http.StatusBadRequest, "q is required")
		return
	}
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("search:%s:%d", strings.ToLower(q), page), 2*time.Minute, func() (any, error) {
		res, err := client.Search(r.Context(), q, page)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

func (s *Server) handleDiscoverItems(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	s.ensureUHD(r.Context(), client)
	q := r.URL.Query()
	var conditions []string
	if q.Get("ac3") == "1" {
		conditions = append(conditions, "ac3=1")
	}
	if q.Get("subtitles") == "1" {
		conditions = append(conditions, "subtitles>=1")
	}
	params := kinopubapi.ItemsParams{
		Type:       q.Get("type"),
		Sort:       q.Get("sort"),
		Genre:      q.Get("genre"),
		Country:    q.Get("country"),
		YearFrom:   queryInt(r, "yearFrom", 0),
		YearTo:     queryInt(r, "yearTo", 0),
		ImdbFrom:   queryFloat(r, "imdbFrom", 0),
		ImdbTo:     queryFloat(r, "imdbTo", 0),
		KpFrom:     queryFloat(r, "kpFrom", 0),
		KpTo:       queryFloat(r, "kpTo", 0),
		Conditions: conditions,
		Page:       queryInt(r, "page", 1),
		Perpage:    queryInt(r, "perpage", 0),
	}
	s.writeCachedJSON(w, "items:"+q.Encode(), 2*time.Minute, func() (any, error) {
		res, err := client.Items(r.Context(), params)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

// handleDiscoverTop serves one of kino.watch's own top lists (свежее / горячее /
// популярное). These are separate endpoints rather than a sort over the whole
// catalog, so they match what the site shows — at the cost of taking only a
// content type: genre, country, year and rating filters do not apply.
func (s *Server) handleDiscoverTop(w http.ResponseWriter, r *http.Request) {
	// Validate before resolving the client: both inputs are mandatory upstream,
	// and a bad kind would otherwise be pasted into the API's URL path.
	kind, ok := kinopubapi.ParseTopKind(r.URL.Query().Get("kind"))
	if !ok {
		writeErr(w, http.StatusBadRequest, "kind must be one of fresh, hot, popular")
		return
	}
	// The API rejects a top list without a type ("Отсутствуют обязательные
	// параметры: type"); catch it here so it reads as a bad request instead of
	// surfacing as an upstream 502.
	typ := strings.TrimSpace(r.URL.Query().Get("type"))
	if typ == "" {
		writeErr(w, http.StatusBadRequest, "type is required for a top list")
		return
	}
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	s.ensureUHD(r.Context(), client)
	page := queryInt(r, "page", 1)
	perpage := queryInt(r, "perpage", 0)
	s.writeCachedJSON(w, fmt.Sprintf("top:%s:%s:%d:%d", kind, typ, page, perpage), 2*time.Minute, func() (any, error) {
		res, err := client.Top(r.Context(), kind, typ, page, perpage)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

func (s *Server) handleDiscoverCollections(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	sortKey := r.URL.Query().Get("sort")
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("collections:%s:%d", sortKey, page), 5*time.Minute, func() (any, error) {
		cols, err := client.Collections(r.Context(), sortKey, page)
		if err != nil {
			return nil, err
		}
		out := make([]DiscoverCollection, 0, len(cols))
		for _, c := range cols {
			out = append(out, DiscoverCollection{ID: c.ID.String(), Title: c.Title, Poster: c.Posters.Best()})
		}
		return map[string]any{"items": out}, nil
	})
}

func (s *Server) handleDiscoverCountries(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	s.writeCachedJSON(w, "countries", time.Hour, func() (any, error) {
		cs, err := client.Countries(r.Context())
		if err != nil {
			return nil, err
		}
		out := make([]NamedRef, 0, len(cs))
		for _, c := range cs {
			out = append(out, NamedRef{ID: c.ID.String(), Title: c.Title})
		}
		return map[string]any{"items": out}, nil
	})
}

func (s *Server) handleDiscoverHistory(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("history:%d", page), 45*time.Second, func() (any, error) {
		res, err := client.History(r.Context(), page)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

func (s *Server) handleDiscoverWatching(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	typ := r.URL.Query().Get("type")
	if typ == "" {
		typ = "serials"
	}
	sub := r.URL.Query().Get("subscribed") == "1"
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("watching:%s:%v:%d", typ, sub, page), 45*time.Second, func() (any, error) {
		res, err := client.Watching(r.Context(), typ, sub, page)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

func (s *Server) handleDiscoverCollection(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("collection:%s:%d", id, page), 5*time.Minute, func() (any, error) {
		res, err := client.CollectionItems(r.Context(), id, page)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

func (s *Server) handleDiscoverBookmarks(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	s.writeCachedJSON(w, "bookmarks:list", 45*time.Second, func() (any, error) {
		folders, err := client.Bookmarks(r.Context())
		if err != nil {
			return nil, err
		}
		out := make([]DiscoverBookmark, 0, len(folders))
		for _, f := range folders {
			out = append(out, DiscoverBookmark{ID: f.ID.String(), Title: f.Title, Count: f.Count})
		}
		return map[string]any{"items": out}, nil
	})
}

func (s *Server) handleDiscoverBookmark(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("bookmarks:folder:%s:%d", id, page), 45*time.Second, func() (any, error) {
		res, err := client.BookmarkItems(r.Context(), id, page)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

func (s *Server) handleDiscoverGenres(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	typ := r.URL.Query().Get("type")
	s.writeCachedJSON(w, "genres:"+typ, time.Hour, func() (any, error) {
		gs, err := client.Genres(r.Context(), typ)
		if err != nil {
			return nil, err
		}
		out := make([]NamedRef, 0, len(gs))
		for _, g := range gs {
			out = append(out, NamedRef{ID: g.ID.String(), Title: g.Title})
		}
		return map[string]any{"items": out}, nil
	})
}

func (s *Server) handleDiscoverItem(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	// Ensure 4K/HEVC is enabled on the device before fetching item details so
	// card quality badges match the streams actually available in the player.
	s.ensureUHD(r.Context(), client)
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	s.writeCachedJSON(w, "item:"+id, 5*time.Minute, func() (any, error) {
		item, err := client.Item(r.Context(), id)
		if err != nil {
			return nil, err
		}
		return toDiscoverDetail(item), nil
	})
}

// ensureUHD enables 4K/HEVC for this device once (best-effort) so item
// responses include 2160p files. Cheap after the first success.
func (s *Server) ensureUHD(ctx context.Context, client *kinopubapi.Client) {
	s.uhdMu.Lock()
	done := s.uhdOK
	s.uhdMu.Unlock()
	if done {
		return
	}
	if err := client.EnableUHD(ctx); err == nil {
		s.uhdMu.Lock()
		s.uhdOK = true
		s.uhdMu.Unlock()
	}
}

// handleDiscoverStream resolves a playable HLS master-manifest URL for an item
// (optionally a specific season/episode of a serial), for the in-app player.
func (s *Server) handleDiscoverStream(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	s.ensureUHD(r.Context(), client)
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	item, err := client.Item(r.Context(), id)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	pl, err := kinopubapi.BuildPagePlaylist(item)
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	season := queryInt(r, "season", 0)
	episode := queryInt(r, "episode", 0)

	manifest := ""
	title := item.Title
	var matchedSubtitles []map[string]string
	buildSubs := func(src []domain.SubtitleSource) []map[string]string {
		if len(src) == 0 {
			return nil
		}
		out := make([]map[string]string, 0, len(src))
		for _, sub := range src {
			if strings.TrimSpace(sub.URL) == "" || !hlsTargetAllowed(sub.URL) {
				continue
			}
			label := strings.TrimSpace(sub.Name)
			if label == "" {
				label = strings.TrimSpace(sub.Language)
			}
			if label == "" {
				label = "Subtitles"
			}
			out = append(out, map[string]string{
				"lang":  strings.TrimSpace(sub.Language),
				"label": label,
				"url":   s.proxiedSubtitleURL(sub.URL),
			})
		}
		return out
	}
	for _, ep := range pl.Episodes {
		if ep.Season == season && ep.Episode == episode {
			manifest = ep.ManifestURL
			if ep.EpisodeTitle != "" {
				title = ep.EpisodeTitle
			}
			matchedSubtitles = buildSubs(ep.Subtitles)
			break
		}
	}
	// No exact match (e.g. a movie, or season/episode omitted): fall back to the
	// first playable episode.
	if manifest == "" && len(pl.Episodes) > 0 {
		manifest = pl.Episodes[0].ManifestURL
		matchedSubtitles = buildSubs(pl.Episodes[0].Subtitles)
	}
	if manifest == "" {
		writeErr(w, http.StatusNotFound, "no playable stream for this item")
		return
	}
	resumeTime, duration := watchProgress(item, season, episode)
	if s.unsent != nil {
		if m, ok := s.unsent.get(id, season, episode); ok && m.Time > resumeTime && m.Time > 10 &&
			(duration <= 0 || m.Time < duration-60) {
			resumeTime = m.Time
		}
	}
	mediaID := 0
	if len(item.Seasons) > 0 {
		for _, sea := range item.Seasons {
			if sea.Number == season {
				for _, ep := range sea.Episodes {
					if ep.Number == episode {
						mediaID, _ = strconv.Atoi(ep.ID.String())
					}
				}
			}
		}
	} else if len(item.Videos) > 0 {
		mediaID, _ = strconv.Atoi(item.Videos[0].ID.String())
	}
	resp := map[string]any{
		"manifestUrl": manifest,
		"playUrl":     s.proxiedHLSURL(manifest),
		"title":       title,
		"resumeTime":  resumeTime, // seconds; 0 when there's nothing to resume
		"duration":    duration,   // seconds; 0 when unknown
		"imdbId":      formatImdbID(item.IMDB),
		"mediaId":     mediaID,
	}
	if len(matchedSubtitles) > 0 {
		resp["subtitles"] = matchedSubtitles
	}
	writeJSON(w, http.StatusOK, resp)
}

// watchProgress returns the saved resume position and duration (both seconds)
// for the targeted video/episode. It returns 0 for the resume position when
// there's nothing worth resuming: unseen, fully watched, only a few seconds in,
// or already within the last minute.
func findWatching(item kinopubapi.Item, season, episode int) (kinopubapi.Watching, float64) {
	var w kinopubapi.Watching
	var dur float64
	switch {
	case len(item.Seasons) > 0:
		for _, sea := range item.Seasons {
			if sea.Number != season {
				continue
			}
			for _, ep := range sea.Episodes {
				if ep.Number == episode {
					w, dur = ep.Watching, ep.Duration
				}
			}
		}
	case len(item.Videos) > 0:
		// Movie (season/episode usually omitted): the first video, or a specific
		// numbered part when one was requested.
		v := item.Videos[0]
		if episode > 0 {
			for _, vv := range item.Videos {
				if vv.Number == episode {
					v = vv
				}
			}
		}
		w, dur = v.Watching, v.Duration
	}
	return w, dur
}

// rawWatching is what the account has for this episode: seconds, and whether it
// was watched to the end.
func rawWatching(item kinopubapi.Item, season, episode int) (int, bool) {
	w, _ := findWatching(item, season, episode)
	return int(w.Time), w.Status == 1
}

func watchProgress(item kinopubapi.Item, season, episode int) (int, int) {
	w, dur := findWatching(item, season, episode)
	t, d := int(w.Time), int(dur)
	switch {
	case w.Status == 1: // fully watched
		return 0, d
	case t <= 10: // nothing meaningful to resume
		return 0, d
	case d > 0 && t > d-60: // basically finished
		return 0, d
	default:
		return t, d
	}
}

// handleDiscoverMarkTime records playback progress (so the title lands in
// History / continue-watching and can be resumed). The frontend player calls it
// periodically and on close.
func (s *Server) handleDiscoverMarkTime(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		ID      string `json:"id"`
		Season  int    `json:"season"`
		Episode int    `json:"episode"`
		Time    int    `json:"time"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	if strings.TrimSpace(body.ID) == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	mark := unsentMark{ID: body.ID, Season: body.Season, Episode: body.Episode, Time: body.Time}
	// video number = episode for serials, 1 for movies (MarkTime clamps ≤0 to 1).
	// Not tied to the request: the last mark of a closing window must still go.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	if err := client.MarkTime(ctx, body.ID, body.Episode, body.Season, body.Time); err != nil {
		if s.unsent != nil && transientError(err) {
			s.unsent.put(mark)
			writeJSON(w, http.StatusOK, map[string]any{"ok": false, "queued": true})
			return
		}
		s.kpFail(w, err)
		return
	}
	if s.unsent != nil {
		s.unsent.forget(mark.key(), nil)
	}
	s.forgetProgressCaches(body.ID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDiscoverSimilar(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	s.writeCachedJSON(w, "similar:"+id, 10*time.Minute, func() (any, error) {
		items, err := client.Similar(r.Context(), id)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": toDiscoverItems(items)}, nil
	})
}

func (s *Server) handleDiscoverItemBookmarks(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	folders, err := client.Bookmarks(r.Context())
	if err != nil {
		s.kpFail(w, err)
		return
	}
	member, err := client.ItemBookmarkFolders(r.Context(), id)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	all := make([]DiscoverBookmark, 0, len(folders))
	for _, f := range folders {
		all = append(all, DiscoverBookmark{ID: f.ID.String(), Title: f.Title, Count: f.Count})
	}
	memberIDs := make([]string, 0, len(member))
	for _, f := range member {
		if fid := f.ID.String(); fid != "" {
			memberIDs = append(memberIDs, fid)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"folders":   all,
		"memberIds": memberIDs,
	})
}

func (s *Server) handleDiscoverToggleBookmark(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		ID       string `json:"id"`
		FolderID string `json:"folderId"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	body.ID = strings.TrimSpace(body.ID)
	body.FolderID = strings.TrimSpace(body.FolderID)
	if body.ID == "" || body.FolderID == "" {
		writeErr(w, http.StatusBadRequest, "id and folderId are required")
		return
	}
	exists, err := client.ToggleBookmarkItem(r.Context(), body.ID, body.FolderID)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	s.apiCache.invalidatePrefix("bookmarks:")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "exists": exists})
}

func (s *Server) handleDiscoverToggleWatched(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		ID      string `json:"id"`
		Season  int    `json:"season"`
		Episode int    `json:"episode"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	body.ID = strings.TrimSpace(body.ID)
	if body.ID == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	watched, err := client.ToggleWatched(r.Context(), body.ID, body.Season, body.Episode)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	s.apiCache.invalidatePrefix("item:" + body.ID)
	s.apiCache.invalidatePrefix("watching:")
	s.apiCache.invalidatePrefix("history:")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "watched": watched})
}
