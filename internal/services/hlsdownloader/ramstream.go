package hlsdownloader

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// ramBudget caps the RAM held by downloaded segments. Once it is used up, tracks
// spill seamlessly to disk so large 4K films never run the machine out of memory.
type ramBudget struct {
	limit int64
	used  *atomic.Int64
}

func newRamBudget(limitBytes int64) *ramBudget {
	return &ramBudget{limit: limitBytes, used: new(atomic.Int64)}
}

// ramInUse counts buffered bytes across the whole process. The limit in Settings
// is what the app may take from the machine, and several episodes (of several
// titles) download at once, so they all draw from one budget.
var ramInUse atomic.Int64

func sharedRamBudget(limitBytes int64) *ramBudget {
	return &ramBudget{limit: limitBytes, used: &ramInUse}
}

func (b *ramBudget) tryReserve(n int64) bool {
	if b == nil || b.limit <= 0 {
		return false
	}
	for {
		cur := b.used.Load()
		if cur+n > b.limit {
			return false
		}
		if b.used.CompareAndSwap(cur, cur+n) {
			return true
		}
	}
}

func (b *ramBudget) release(n int64) {
	if b == nil || n <= 0 {
		return
	}
	b.used.Add(-n)
}

// trackChunk is one piece of a track: bytes in RAM, or a segment file on disk.
type trackChunk struct {
	data []byte
	path string
	size int64
}

// mediaTrack is an ordered sequence of downloaded chunks (optional init segment
// followed by media segments) served as one seekable stream. Joining the bytes
// keeps the timestamps the CDN put into them, so audio and video stay in step
// however differently the two were cut into segments.
type mediaTrack struct {
	chunks  []trackChunk
	offsets []int64
	total   int64
}

func (t *mediaTrack) add(c trackChunk) {
	if c.size == 0 {
		return
	}
	t.chunks = append(t.chunks, c)
	t.offsets = append(t.offsets, t.total)
	t.total += c.size
}

func newRamTrack(initSeg []byte, segments [][]byte) *mediaTrack {
	t := &mediaTrack{}
	t.add(trackChunk{data: initSeg, size: int64(len(initSeg))})
	for _, s := range segments {
		t.add(trackChunk{data: s, size: int64(len(s))})
	}
	return t
}

// newFileTrack builds a track over segment files, so ffmpeg reads them in place
// instead of from a multi-gigabyte joined copy.
func newFileTrack(paths []string) (*mediaTrack, error) {
	t := &mediaTrack{}
	for _, p := range paths {
		info, err := os.Stat(p)
		if err != nil {
			return nil, err
		}
		if info.Size() == 0 {
			return nil, fmt.Errorf("segment %s is empty", filepath.Base(p))
		}
		t.add(trackChunk{path: p, size: info.Size()})
	}
	return t, nil
}

type trackReader struct {
	track   *mediaTrack
	pos     int64
	file    *os.File
	fileIdx int
}

func (t *mediaTrack) reader() *trackReader {
	return &trackReader{track: t}
}

// Close releases the segment file the reader was last positioned in.
func (r *trackReader) Close() error {
	if r.file == nil {
		return nil
	}
	err := r.file.Close()
	r.file = nil
	return err
}

func (r *trackReader) Read(p []byte) (int, error) {
	if r.pos >= r.track.total {
		return 0, io.EOF
	}
	// Binary search for the chunk containing r.pos.
	idx := sort.Search(len(r.track.offsets), func(i int) bool {
		return r.track.offsets[i] > r.pos
	}) - 1
	if idx < 0 {
		idx = 0
	}
	c := r.track.chunks[idx]
	off := r.pos - r.track.offsets[idx]
	if c.path == "" {
		n := copy(p, c.data[off:])
		r.pos += int64(n)
		return n, nil
	}
	if r.file == nil || r.fileIdx != idx {
		_ = r.Close()
		f, err := os.Open(c.path)
		if err != nil {
			return 0, err
		}
		r.file, r.fileIdx = f, idx
	}
	if left := c.size - off; int64(len(p)) > left {
		p = p[:left]
	}
	n, err := r.file.ReadAt(p, off)
	r.pos += int64(n)
	if n > 0 {
		return n, nil
	}
	if err == io.EOF {
		err = io.ErrUnexpectedEOF // the segment shrank under us
	}
	return 0, err
}

func (r *trackReader) Seek(offset int64, whence int) (int64, error) {
	var next int64
	switch whence {
	case io.SeekStart:
		next = offset
	case io.SeekCurrent:
		next = r.pos + offset
	case io.SeekEnd:
		next = r.track.total + offset
	default:
		return 0, fmt.Errorf("invalid seek whence %d", whence)
	}
	if next < 0 {
		return 0, fmt.Errorf("negative seek position %d", next)
	}
	r.pos = next
	return next, nil
}

// trackServer exposes downloaded HLS tracks over a single-use loopback HTTP
// listener so ffmpeg/ffprobe can mux them with Range/Seek support and without an
// intermediate joined copy.
type trackServer struct {
	mu     sync.RWMutex
	ln     net.Listener
	srv    *http.Server
	token  string
	tracks map[string]*mediaTrack
	closed atomic.Bool
	active sync.WaitGroup // requests being served; they may hold segment files open
}

func newTrackServer() (*trackServer, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		ln.Close()
		return nil, err
	}
	s := &trackServer{
		ln:     ln,
		token:  hex.EncodeToString(raw[:]),
		tracks: make(map[string]*mediaTrack),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.serve)
	s.srv = &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = s.srv.Serve(ln) }()
	return s, nil
}

func (s *trackServer) addTrack(name string, track *mediaTrack) string {
	s.mu.Lock()
	s.tracks[name] = track
	s.mu.Unlock()
	return fmt.Sprintf("http://%s/%s/%s", s.ln.Addr().String(), s.token, name)
}

func (s *trackServer) serve(w http.ResponseWriter, r *http.Request) {
	prefix := "/" + s.token + "/"
	if !strings.HasPrefix(r.URL.Path, prefix) {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, prefix)
	s.mu.RLock()
	track := s.tracks[name]
	if track != nil {
		s.active.Add(1)
	}
	s.mu.RUnlock()
	if track == nil {
		http.NotFound(w, r)
		return
	}
	defer s.active.Done()
	reader := track.reader()
	defer reader.Close()
	http.ServeContent(w, r, name, time.Time{}, reader)
}

func (s *trackServer) Close() {
	if !s.closed.CompareAndSwap(false, true) {
		return
	}
	s.mu.Lock()
	s.tracks = nil
	s.mu.Unlock()
	_ = s.srv.Close()
	_ = s.ln.Close()
	// The caller deletes the segment folder next, which Windows refuses while a
	// request still has a file open.
	s.active.Wait()
}

// heldTrack is a track whose segments are only in RAM so far.
type heldTrack struct {
	dir      string
	playlist *MediaPlaylist
	init     []byte
	segments [][]byte // by position in the playlist; nil where not downloaded
}

// save writes the buffered segments into the track's cache folder, where the next
// attempt finds them exactly as if it had been downloading to disk all along.
func (h *heldTrack) save() error {
	if err := prepareTrackCache(h.dir, h.playlist); err != nil {
		return err
	}
	if len(h.init) > 0 {
		if err := writeSegmentFile(filepath.Join(h.dir, "init.mp4"), h.init); err != nil {
			return err
		}
	}
	for i, data := range h.segments {
		if len(data) == 0 {
			continue
		}
		if err := writeSegmentFile(segmentPath(h.dir, h.playlist.Segments[i]), data); err != nil {
			return err
		}
		h.segments[i] = nil
	}
	return nil
}

func segmentPath(dir string, seg Segment) string {
	return filepath.Join(dir, fmt.Sprintf("seg_%05d.ts", seg.Index))
}

// writeSegmentFile puts data at path via a rename: a resume takes any non-empty
// segment file for a finished one, so a half-written file must never get the name.
func writeSegmentFile(path string, data []byte) error {
	part := path + ".part"
	if err := os.WriteFile(part, data, 0644); err != nil {
		os.Remove(part)
		return err
	}
	if err := os.Rename(part, path); err != nil {
		os.Remove(part)
		return err
	}
	return nil
}
