package gui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSRTToWebVTT(t *testing.T) {
	srt := "\uFEFF1\r\n00:00:01,500 --> 00:00:04,250\r\nПривет, мир!\r\n\r\n2\r\n0:01:05,000 --> 0:01:08,100\r\nВторая строка\r\n"
	got := srtToWebVTT(srt)
	if !strings.HasPrefix(got, "WEBVTT\n\n") {
		t.Fatalf("expected WEBVTT header, got:\n%s", got)
	}
	if !strings.Contains(got, "00:00:01.500 --> 00:00:04.250") {
		t.Fatalf("comma timestamp not converted:\n%s", got)
	}
	if !strings.Contains(got, "00:01:05.000 --> 00:01:08.100") {
		t.Fatalf("single-digit hour timestamp not padded:\n%s", got)
	}
	if !strings.Contains(got, "Привет, мир!") {
		t.Fatalf("subtitle text lost:\n%s", got)
	}

	already := "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAlready VTT\n"
	if got2 := srtToWebVTT(already); got2 != already {
		t.Fatalf("existing WebVTT altered:\n%s", got2)
	}
}

func TestHandleSubtitleProxyRejectsInvalidToken(t *testing.T) {
	s := newTestServer(t)
	req := httptest.NewRequest(http.MethodGet, "/api/subtitle?u=https://example.com/sub.srt&s=bad", nil)
	w := httptest.NewRecorder()
	s.handleSubtitleProxy(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for bad signature, got %d", w.Code)
	}
}
