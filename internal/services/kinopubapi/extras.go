package kinopubapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// TVChannel represents one live channel from GET /v1/tv.
type TVChannel struct {
	ID      json.Number `json:"id"`
	Title   string      `json:"title"`
	Name    string      `json:"name"`
	Stream  string      `json:"stream"`
	Embed   string      `json:"embed"`
	Current string      `json:"current"`
	Logos   struct {
		S string `json:"s"`
		M string `json:"m"`
	} `json:"logos"`
}

// Comment represents one user comment from GET /v1/items/comments.
type Comment struct {
	ID      json.Number `json:"id"`
	Depth   int         `json:"depth"`
	Deleted bool        `json:"deleted"`
	Message string      `json:"message"`
	Created int64       `json:"created"`
	Rating  json.Number `json:"rating"`
	User    struct {
		Name   string `json:"name"`
		Avatar string `json:"avatar"`
	} `json:"user"`
}

// VoteResult is returned by GET /v1/items/vote.
// kino.watch may encode `total` as a string ("148") or integer, and `voted` as
// bool or 0/1, so UnmarshalJSON accepts all variants safely.
type VoteResult struct {
	Status int  `json:"status"`
	Voted  bool `json:"voted"`
	Total  int  `json:"total"`
}

func (v *VoteResult) UnmarshalJSON(data []byte) error {
	var raw struct {
		Status json.RawMessage `json:"status"`
		Voted  json.RawMessage `json:"voted"`
		Total  json.RawMessage `json:"total"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	v.Status = parseFlexInt(raw.Status)
	v.Voted = parseFlexBool(raw.Voted)
	v.Total = parseFlexInt(raw.Total)
	return nil
}

func parseFlexInt(raw json.RawMessage) int {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return 0
	}
	s = strings.Trim(s, `"`)
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return int(f)
	}
	return 0
}

func parseFlexBool(raw json.RawMessage) bool {
	s := strings.ToLower(strings.Trim(strings.TrimSpace(string(raw)), `"`))
	return s == "true" || s == "1" || s == "yes"
}

// ServerLocationOption describes one CDN server option from GET /v1/device/info.
type ServerLocationOption struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Location string `json:"location"`
	Selected bool   `json:"selected"`
}

// DeviceSettingsSnapshot summarizes device CDN/streaming settings.
type DeviceSettingsSnapshot struct {
	DeviceID        string                 `json:"deviceId"`
	Title           string                 `json:"title"`
	Support4k       bool                   `json:"support4k"`
	SupportHevc     bool                   `json:"supportHevc"`
	SupportHdr      bool                   `json:"supportHdr"`
	SupportSsl      bool                   `json:"supportSsl"`
	MixedPlaylist   bool                   `json:"mixedPlaylist"`
	StreamingTypeID string                 `json:"streamingTypeId"`
	Locations       []ServerLocationOption `json:"locations"`
}

// TV returns the live / sports TV channel list (GET /v1/tv).
func (c *Client) TV(ctx context.Context) ([]TVChannel, error) {
	var out struct {
		Channels []TVChannel `json:"channels"`
	}
	err := c.get(ctx, "tv", nil, &out)
	return out.Channels, err
}

// Comments returns item comments (GET /v1/items/comments?id=...).
func (c *Client) Comments(ctx context.Context, id string) ([]Comment, error) {
	q := url.Values{}
	q.Set("id", id)
	var out struct {
		Comments []Comment `json:"comments"`
	}
	err := c.get(ctx, "items/comments", q, &out)
	return out.Comments, err
}

// Vote sends a like (1) or dislike (0) vote for an item (GET /v1/items/vote).
func (c *Client) Vote(ctx context.Context, id string, like int) (VoteResult, error) {
	q := url.Values{}
	q.Set("id", id)
	q.Set("like", strconv.Itoa(like))
	var out VoteResult
	err := c.getOnce(ctx, "items/vote", q, &out)
	return out, err
}

// ToggleWatchlist toggles "Я смотрю" subscription on a serial (GET /v1/watching/togglewatchlist).
func (c *Client) ToggleWatchlist(ctx context.Context, id string) (bool, error) {
	q := url.Values{}
	q.Set("id", id)
	var out struct {
		Status   json.RawMessage `json:"status"`
		Watching json.RawMessage `json:"watching"`
	}
	if err := c.getOnce(ctx, "watching/togglewatchlist", q, &out); err != nil {
		return false, err
	}
	return parseFlexBool(out.Watching), nil
}

// ClearItemHistory removes an item from watch history (POST /v1/history/clear-for-item).
// Used both for manual History cleanup and Incognito mode cleanup on player exit.
func (c *Client) ClearItemHistory(ctx context.Context, id string) error {
	return c.RawPost(ctx, "history/clear-for-item?id="+url.QueryEscape(id), nil, nil)
}

// TrailerURL resolves a direct video URL for a trailer session id (GET /v1/items/trailer?sid=...).
func (c *Client) TrailerURL(ctx context.Context, sid string) (string, error) {
	q := url.Values{}
	q.Set("sid", sid)
	var raw map[string]any
	if err := c.get(ctx, "items/trailer", q, &raw); err != nil {
		return "", err
	}
	if u, ok := raw["url"].(string); ok && u != "" {
		return u, nil
	}
	if tr, ok := raw["trailer"].(map[string]any); ok {
		if u, ok := tr["url"].(string); ok && u != "" {
			return u, nil
		}
	}
	return "", fmt.Errorf("trailer url not found")
}

// SearchPerson queries titles by actor or director name (GET /v1/items?actor=... / director=...).
func (c *Client) SearchPerson(ctx context.Context, role, name string, page int) (ItemsPage, error) {
	q := url.Values{}
	param := "actor"
	if strings.EqualFold(role, "director") {
		param = "director"
	}
	q.Set(param, strings.TrimSpace(name))
	q.Set("sort", "rating-")
	q.Set("perpage", "20")
	if page > 0 {
		q.Set("page", strconv.Itoa(page))
	}
	var out ItemsPage
	err := c.get(ctx, "items", q, &out)
	return out, err
}

// DeviceSettingsSnapshot fetches device info and CDN server location options.
func (c *Client) DeviceSettingsSnapshot(ctx context.Context) (DeviceSettingsSnapshot, error) {
	var raw struct {
		Device struct {
			ID       json.Number `json:"id"`
			Title    string      `json:"title"`
			Settings struct {
				SupportSsl     flagSetting `json:"supportSsl"`
				SupportHevc    flagSetting `json:"supportHevc"`
				SupportHdr     flagSetting `json:"supportHdr"`
				Support4k      flagSetting `json:"support4k"`
				MixedPlaylist  flagSetting `json:"mixedPlaylist"`
				StreamingType  listSetting `json:"streamingType"`
				ServerLocation struct {
					Value []struct {
						ID       json.Number `json:"id"`
						Label    string      `json:"label"`
						Location string      `json:"location"`
						Selected int         `json:"selected"`
					} `json:"value"`
				} `json:"serverLocation"`
			} `json:"settings"`
		} `json:"device"`
	}
	if err := c.get(ctx, "device/info", nil, &raw); err != nil {
		return DeviceSettingsSnapshot{}, err
	}
	snap := DeviceSettingsSnapshot{
		DeviceID:        raw.Device.ID.String(),
		Title:           raw.Device.Title,
		Support4k:       raw.Device.Settings.Support4k.Value == 1,
		SupportHevc:     raw.Device.Settings.SupportHevc.Value == 1,
		SupportHdr:      raw.Device.Settings.SupportHdr.Value == 1,
		SupportSsl:      raw.Device.Settings.SupportSsl.Value == 1,
		MixedPlaylist:   raw.Device.Settings.MixedPlaylist.Value == 1,
		StreamingTypeID: raw.Device.Settings.StreamingType.selectedID("4"),
	}
	for _, loc := range raw.Device.Settings.ServerLocation.Value {
		snap.Locations = append(snap.Locations, ServerLocationOption{
			ID:       loc.ID.String(),
			Label:    loc.Label,
			Location: loc.Location,
			Selected: loc.Selected == 1,
		})
	}
	return snap, nil
}

// SetDeviceServerLocation updates the account device's CDN serverLocation while preserving other flags.
func (c *Client) SetDeviceServerLocation(ctx context.Context, locationID string) error {
	snap, err := c.DeviceSettingsSnapshot(ctx)
	if err != nil {
		return err
	}
	if snap.DeviceID == "" {
		return fmt.Errorf("kino.watch: no device id")
	}
	boolInt := func(b bool) string {
		if b {
			return "1"
		}
		return "0"
	}
	form := url.Values{}
	form.Set("supportSsl", boolInt(snap.SupportSsl))
	form.Set("supportHevc", boolInt(snap.SupportHevc))
	form.Set("supportHdr", boolInt(snap.SupportHdr))
	form.Set("support4k", boolInt(snap.Support4k))
	form.Set("mixedPlaylist", boolInt(snap.MixedPlaylist))
	form.Set("streamingType", snap.StreamingTypeID)
	form.Set("serverLocation", locationID)
	return c.RawPost(ctx, "device/"+snap.DeviceID+"/settings", form, nil)
}
