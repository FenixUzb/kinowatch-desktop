package kinopubapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestBookmarksAndToggleWatched(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/bookmarks/get-item-folders":
			if r.URL.Query().Get("item") != "77" {
				t.Errorf("unexpected item query: %q", r.URL.Query().Get("item"))
			}
			_, _ = w.Write([]byte(`{"status":200,"folders":[{"id":12,"title":"Буду смотреть","count":5}]}`))
		case "/v1/bookmarks/toggle-item":
			if r.Method != http.MethodPost {
				t.Errorf("expected POST, got %s", r.Method)
			}
			_ = r.ParseForm()
			if r.Form.Get("item") != "77" || r.Form.Get("folder") != "12" {
				t.Errorf("unexpected form: %v", r.Form)
			}
			_, _ = w.Write([]byte(`{"status":200,"exists":true}`))
		case "/v1/watching/toggle":
			if r.URL.Query().Get("id") != "77" || r.URL.Query().Get("season") != "1" || r.URL.Query().Get("video") != "4" {
				t.Errorf("unexpected watching/toggle query: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"status":200,"watched":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := newTestClient(srv)

	folders, err := c.ItemBookmarkFolders(context.Background(), "77")
	if err != nil {
		t.Fatalf("ItemBookmarkFolders: %v", err)
	}
	if len(folders) != 1 || folders[0].ID.String() != "12" {
		t.Fatalf("unexpected folders: %+v", folders)
	}

	exists, err := c.ToggleBookmarkItem(context.Background(), "77", "12")
	if err != nil || !exists {
		t.Fatalf("ToggleBookmarkItem: exists=%v err=%v", exists, err)
	}

	watched, err := c.ToggleWatched(context.Background(), "77", 1, 4)
	if err != nil || !watched {
		t.Fatalf("ToggleWatched: watched=%v err=%v", watched, err)
	}
}
