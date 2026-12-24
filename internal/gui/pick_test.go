package gui

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

type fakeCatalog struct {
	noDurations bool
	asked       []kinopubapi.ItemsParams
}

func catalogItem(id int, minutes float64) kinopubapi.Item {
	return kinopubapi.Item{ID: json.Number(fmt.Sprint(id)), Type: "movie", Title: fmt.Sprint("T", id),
		Duration: kinopubapi.Duration{Average: minutes * 60}}
}

func (f *fakeCatalog) Genres(context.Context, string) ([]kinopubapi.NamedID, error) {
	return []kinopubapi.NamedID{{ID: "1", Title: "Комедия"}, {ID: "2", Title: "Ужасы"}}, nil
}
func (f *fakeCatalog) Items(_ context.Context, p kinopubapi.ItemsParams) (kinopubapi.ItemsPage, error) {
	f.asked = append(f.asked, p)
	if p.Page > 1 {
		return kinopubapi.ItemsPage{}, nil
	}
	var out kinopubapi.ItemsPage
	for i := 1; i <= 10; i++ {
		it := catalogItem(i, float64(i*20)) // 20 … 200 minutes
		if f.noDurations {
			it.Duration.Average = 0
		}
		out.Items = append(out.Items, it)
	}
	return out, nil
}
func (f *fakeCatalog) History(_ context.Context, page int) (kinopubapi.ItemsPage, error) {
	return kinopubapi.ItemsPage{Items: []kinopubapi.Item{catalogItem(1, 20)}}, nil
}
func (f *fakeCatalog) Item(_ context.Context, id string) (kinopubapi.Item, error) {
	var n int
	_, _ = fmt.Sscan(id, &n)
	return catalogItem(n, float64(n*20)), nil
}

func TestPickFitsTimeAndSkipsWhatWasSeen(t *testing.T) {
	for _, noDurations := range []bool{false, true} {
		f := &fakeCatalog{noDurations: noDurations}
		got, err := pickTitles(context.Background(), f, pickLengths["short"], "fun", map[string]bool{"2": true})
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 3 { // 3, 4 and 5: up to 100 minutes, not seen, not shown before
			t.Fatalf("noDurations=%v: %d titles: %+v", noDurations, len(got), got)
		}
		for _, it := range got {
			if it.DurationMin > 100 || it.ID == "1" || it.ID == "2" {
				t.Fatalf("unwanted %s, %d min", it.ID, it.DurationMin)
			}
		}
		for _, p := range f.asked {
			if p.Genre != "1" || p.KpFrom != pickMinRating {
				t.Fatalf("asked for %+v", p)
			}
		}
	}
}
