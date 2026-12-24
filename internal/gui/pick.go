package gui

import (
	"context"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// "What to watch": two answers, how long and what mood, turned into a handful of
// well-rated titles that are not in the watch history. The app shows three at a
// time and hides what the user's own content filters hide.

const (
	pickCount     = 12
	pickMinRating = 7.0
)

// Genre names as the catalog spells them, matched by their beginning.
var pickMoods = map[string][]string{
	"fun":    {"комеди"},
	"tense":  {"триллер", "ужас", "криминал", "детектив"},
	"deep":   {"драм", "биограф", "истори"},
	"escape": {"приключен", "фэнтези", "фантасти", "боевик"},
	"family": {"семейн", "мульт", "анимац"},
	"any":    nil,
}

type pickLength struct {
	typ      string
	from, to float64 // minutes, 0 = no bound
}

var pickLengths = map[string]pickLength{
	"short":   {typ: "movie", to: 100},
	"evening": {typ: "movie", from: 90, to: 140},
	"long":    {typ: "movie", from: 135},
	"episode": {typ: "serial", to: 40},
}

func (l pickLength) fits(it kinopubapi.Item) bool {
	min := it.Duration.Average / 60
	return min > 0 && (l.from == 0 || min >= l.from) && (l.to == 0 || min <= l.to)
}

func moodGenres(all []kinopubapi.NamedID, mood string) []string {
	var ids []string
	for _, g := range all {
		title := strings.ToLower(g.Title)
		if slices.ContainsFunc(pickMoods[mood], func(p string) bool { return strings.HasPrefix(title, p) }) {
			ids = append(ids, g.ID.String())
		}
	}
	return ids
}

func (s *Server) handlePick(w http.ResponseWriter, r *http.Request) {
	length, ok := pickLengths[r.URL.Query().Get("time")]
	mood := r.URL.Query().Get("mood")
	if _, known := pickMoods[mood]; !ok || !known {
		writeErr(w, http.StatusBadRequest, "unknown time or mood")
		return
	}
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	skip := map[string]bool{}
	for _, id := range strings.Split(r.URL.Query().Get("skip"), ",") {
		skip[id] = true
	}
	items, err := pickTitles(r.Context(), client, length, mood, skip)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type pickedItem struct {
	DiscoverItem
	DurationMin int `json:"durationMin"`
}

type pickSource interface {
	Genres(ctx context.Context, typ string) ([]kinopubapi.NamedID, error)
	Items(ctx context.Context, p kinopubapi.ItemsParams) (kinopubapi.ItemsPage, error)
	History(ctx context.Context, page int) (kinopubapi.ItemsPage, error)
	Item(ctx context.Context, id string) (kinopubapi.Item, error)
}

func pickTitles(ctx context.Context, src pickSource, length pickLength, mood string, skip map[string]bool) ([]pickedItem, error) {
	genres := []string{""}
	if pickMoods[mood] != nil {
		all, err := src.Genres(ctx, "movie")
		if err != nil {
			return nil, err
		}
		if genres = moodGenres(all, mood); len(genres) == 0 {
			genres = []string{""} // renamed upstream: better any mood than nothing
		}
	}
	rand.Shuffle(len(genres), func(i, j int) { genres[i], genres[j] = genres[j], genres[i] })
	genres = genres[:min(len(genres), 2)]

	// Seen titles are left out; without the history the choice still works.
	for page := 1; page <= 2; page++ {
		seen, err := src.History(ctx, page)
		if err != nil {
			break
		}
		for _, it := range seen.Items {
			skip[it.ID.String()] = true
		}
	}

	var found, unknown []kinopubapi.Item
	var firstErr error
	collect := func(genre string, page int) int {
		res, err := src.Items(ctx, kinopubapi.ItemsParams{
			Type: length.typ, Genre: genre, Sort: "views-", KpFrom: pickMinRating, Page: page, Perpage: 50,
		})
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			return 0
		}
		for _, it := range res.Items {
			id := it.ID.String()
			if skip[id] {
				continue
			}
			skip[id] = true
			if it.Duration.Average <= 0 {
				unknown = append(unknown, it)
			} else if length.fits(it) {
				found = append(found, it)
			}
		}
		return len(res.Items)
	}
	for _, g := range genres {
		// Not always the same hits: a random page of the most watched ones.
		if page := 1 + rand.IntN(4); collect(g, page) == 0 && page > 1 {
			collect(g, 1)
		}
	}
	if len(found) < 3 {
		for _, g := range genres {
			collect(g, 1)
			collect(g, 2)
		}
	}
	rand.Shuffle(len(found), func(i, j int) { found[i], found[j] = found[j], found[i] })
	if len(found) < 3 && len(unknown) > 0 {
		// The list came without running times: look a few titles up.
		rand.Shuffle(len(unknown), func(i, j int) { unknown[i], unknown[j] = unknown[j], unknown[i] })
		unknown = unknown[:min(len(unknown), pickCount)]
		full := make([]kinopubapi.Item, len(unknown))
		var wg sync.WaitGroup
		for i, it := range unknown {
			wg.Go(func() {
				if d, err := src.Item(ctx, it.ID.String()); err == nil {
					full[i] = d
				}
			})
		}
		wg.Wait()
		for _, it := range full {
			if length.fits(it) {
				found = append(found, it)
			}
		}
	}
	if len(found) == 0 && firstErr != nil {
		return nil, firstErr
	}
	out := make([]pickedItem, 0, pickCount)
	for _, it := range found[:min(len(found), pickCount)] {
		out = append(out, pickedItem{toDiscoverItem(it), int(it.Duration.Average) / 60})
	}
	return out, nil
}
