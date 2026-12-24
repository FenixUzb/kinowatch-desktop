import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { Player } from "./Player";

const mocks = vi.hoisted(() => ({stream: vi.fn(),mark: vi.fn(),lease: vi.fn(),openPath: vi.fn(),getSettings: vi.fn(),startJob: vi.fn(),saveScreenshot: vi.fn(),instances: [] as any[]}));
vi.mock("../api", async (original) => ({...(await original<typeof import("../api")>()),api: {stream: mocks.stream,markTime: mocks.mark,playbackLease: mocks.lease,openPath: mocks.openPath,getSettings: mocks.getSettings,startJob: mocks.startJob,saveScreenshot: mocks.saveScreenshot}}));
vi.mock("hls.js", () => {
  class MockHls {
    static isSupported = () => true;
    static Events = {MANIFEST_PARSED: "manifest",AUDIO_TRACKS_UPDATED: "audio",AUDIO_TRACK_SWITCHED: "switch",LEVEL_SWITCHED: "level",ERROR: "error"};
    static ErrorTypes = {NETWORK_ERROR: "network",MEDIA_ERROR: "media"};
    handlers = new Map<string, (...args: any[]) => void>();
    audioTracks = [];
    levels = [];
    audioTrack = -1;
    currentLevel = -1;
    autoLevelEnabled = true;
    destroy = vi.fn();
    startLoad = vi.fn();
    recoverMediaError = vi.fn();
    attachMedia() {}
    loadSource() {}
    on(event: string, callback: (...args: any[]) => void) { this.handlers.set(event, callback); }
    constructor() { mocks.instances.push(this); }
  }
  return {default: MockHls};
});

beforeEach(() => {
  mocks.instances = [];
  mocks.stream.mockReset().mockResolvedValue({title: "Fixture episode",playUrl: "/fixture.m3u8",resumeTime: 0});
  mocks.mark.mockReset().mockResolvedValue({ok: true});
  mocks.lease.mockReset().mockResolvedValue({ok: true});
  mocks.openPath.mockReset().mockResolvedValue({ok: true});
  mocks.getSettings.mockReset().mockResolvedValue({
    outputPath: "D:\\Video",
    workDir: "D:\\Temp",
    quality: "",
    container: "mkv",
    proxy: "",
    verbosity: "normal",
    ramBuffer: true,
    ramBufferLimitMb: 8192,
  });
  mocks.startJob.mockReset().mockResolvedValue({id: "job-1"});
  mocks.saveScreenshot.mockReset().mockResolvedValue({ok: true, path: "D:\\Video\\Screenshots\\frame.png", dir: "D:\\Video\\Screenshots", filename: "frame.png"});
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(() => {});
});
afterEach(async () => { cleanup(); await act(async () => {}); vi.useRealTimers(); vi.restoreAllMocks(); });

it("saves the old episode on navigation and does not assign its playback position to the new one", async () => {
  const props = {id: "42",season: 1,episode: 1,onClose: vi.fn()};
  const rendered = render(<I18nProvider><Player {...props} /></I18nProvider>);
  await act(async () => {});
  act(() => mocks.instances[0].handlers.get("manifest")());
  const video = rendered.container.querySelector("video")!;
  video.currentTime = 75.8;
  rendered.rerender(<I18nProvider><Player {...props} episode={2} /></I18nProvider>);
  await act(async () => {});
  expect(mocks.mark).toHaveBeenCalledWith("42",75,1,1);
  expect(mocks.mark).not.toHaveBeenCalledWith("42",75,1,2);
  fireEvent.timeUpdate(video); // stale media events while the next stream loads
  expect(mocks.mark).not.toHaveBeenCalledWith("42",75,1,2);
  video.currentTime = 4;
  act(() => mocks.instances[1].handlers.get("manifest")());
  fireEvent.timeUpdate(video);
  expect(mocks.mark).toHaveBeenCalledWith("42",4,1,2);
  rendered.unmount();
  expect(mocks.instances.every((hls) => hls.destroy.mock.calls.length === 1)).toBe(true);
});

it("shows an unavailable stream error without leaving an infinite loader", async () => {
  mocks.stream.mockRejectedValue(new Error("upstream unavailable"));
  render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(screen.getByText("upstream unavailable")).toBeInTheDocument();
});

it("keeps playback working when browser storage is blocked", async () => {
  vi.spyOn(Storage.prototype,"getItem").mockImplementation(() => {throw new Error("blocked");});
  render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(() => act(() => mocks.instances[0].handlers.get("manifest")())).not.toThrow();
});

it("renews playback priority and releases it on pause, end, and close", async () => {
  vi.useFakeTimers();
  const rendered = render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const video = rendered.container.querySelector("video")!;
  await act(async () => {
    mocks.instances[0].handlers.get("manifest")();
    fireEvent.play(video);
  });
  const lease = mocks.lease.mock.calls[0][0];
  expect(mocks.lease).toHaveBeenCalledWith(lease,true);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(mocks.lease.mock.calls.filter(([id, active]) => id===lease && active)).toHaveLength(2);
  await act(async () => { fireEvent.pause(video); });
  expect(mocks.lease).toHaveBeenLastCalledWith(lease,false);
  const calls = mocks.lease.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(mocks.lease).toHaveBeenCalledTimes(calls);
  await act(async () => { fireEvent.play(video); });
  const nextLease = mocks.lease.mock.calls[mocks.lease.mock.calls.length-1][0];
  expect(nextLease).not.toBe(lease);
  await act(async () => { fireEvent.ended(video); });
  expect(mocks.lease).toHaveBeenLastCalledWith(nextLease,false);
  await act(async () => { fireEvent.play(video); });
  const closingLease = mocks.lease.mock.calls[mocks.lease.mock.calls.length-1][0];
  await act(async () => { rendered.unmount(); });
  expect(mocks.lease).toHaveBeenLastCalledWith(closingLease,false);
});

it("waits for a pending heartbeat before releasing a closed player", async () => {
  let finish!: (value: unknown) => void;
  mocks.lease.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
  const rendered = render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const lease=mocks.lease.mock.calls[0][0];
  rendered.unmount();
  await act(async () => {});
  expect(mocks.lease).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ok:true}); });
  expect(mocks.lease).toHaveBeenLastCalledWith(lease,false);
});

it("releases playback priority when stream loading fails", async () => {
  mocks.stream.mockRejectedValue(new Error("unavailable"));
  render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const lease=mocks.lease.mock.calls[0][0];
  expect(mocks.lease).toHaveBeenLastCalledWith(lease,false);
});

it("adjusts volume with mouse wheel and saves progress on pause", async () => {
  const rendered = render(<I18nProvider><Player id="42" season={1} episode={3} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  act(() => mocks.instances[0].handlers.get("manifest")());
  const video = rendered.container.querySelector("video")!;
  const playerWrap = video.parentElement!;
  expect(video.volume).toBe(1);

  act(() => {
    playerWrap.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
  });
  expect(video.volume).toBeCloseTo(0.95, 2);
  expect(screen.getByText("95%")).toBeInTheDocument();

  act(() => {
    playerWrap.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }));
  });
  expect(video.volume).toBeCloseTo(1, 2);

  video.currentTime = 123.4;
  act(() => {
    fireEvent.pause(video);
  });
  expect(mocks.mark).toHaveBeenCalledWith("42", 123, 1, 3);
});

it("shows time tooltip when hovering and dragging the seek bar", async () => {
  const rendered = render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  act(() => mocks.instances[0].handlers.get("manifest")());
  const video = rendered.container.querySelector("video")!;
  Object.defineProperty(video, "duration", { value: 600, configurable: true });
  act(() => {
    fireEvent.durationChange(video);
  });

  const slider = screen.getByLabelText("Seek") as HTMLInputElement;
  const trackWrap = slider.parentElement!;
  vi.spyOn(trackWrap, "getBoundingClientRect").mockReturnValue({
    left: 100,
    right: 500,
    width: 400,
    top: 0,
    bottom: 20,
    height: 20,
    x: 100,
    y: 0,
    toJSON: () => ({}),
  });

  // Hover at 25% of 600s -> 150s = 2:30
  act(() => {
    fireEvent.mouseMove(trackWrap, { clientX: 200 });
  });
  expect(screen.getByTestId("seek-tooltip")).toHaveTextContent("2:30");

  // Leave hides hover tooltip
  act(() => {
    fireEvent.mouseLeave(trackWrap);
  });
  expect(screen.queryByTestId("seek-tooltip")).not.toBeInTheDocument();

  // Dragging keeps tooltip visible even outside the track and tracks dragged time
  act(() => {
    fireEvent.mouseDown(slider, { clientX: 200 });
    fireEvent.change(slider, { target: { value: "425" } });
  });
  expect(screen.getByTestId("seek-tooltip")).toHaveTextContent("7:05");
  expect(video.currentTime).toBe(425);

  act(() => {
    fireEvent.mouseUp(window);
  });
  expect(screen.queryByTestId("seek-tooltip")).not.toBeInTheDocument();
});

it("supports skip intro (+85s), playback speed, digit jump, subtitles, next-episode overlay and local file open", async () => {
  mocks.stream.mockResolvedValue({
    title: "Anime Ep 1",
    playUrl: "/ep1.m3u8",
    resumeTime: 0,
    subtitles: [
      { lang: "rus", label: "rus", url: "/api/subtitle?u=ru&s=sig" },
      { lang: "eng", label: "eng", url: "/api/subtitle?u=en&s=sig" },
    ],
  });
  const onChange = vi.fn();
  const episodes = [
    { season: 1, episode: 1, title: "Pilot" },
    { season: 1, episode: 2, title: "Second" },
  ];
  const rendered = render(
    <I18nProvider>
      <Player
        id="99"
        season={1}
        episode={1}
        episodes={episodes}
        localPath={"D:\\Video\\Show\\Season 01\\S01E01.mkv"}
        localInfo="1080p · MKV"
        onChangeEpisode={onChange}
        onClose={vi.fn()}
      />
    </I18nProvider>,
  );
  await act(async () => {});
  act(() => mocks.instances[0].handlers.get("manifest")());
  const video = rendered.container.querySelector("video")!;
  Object.defineProperty(video, "duration", { value: 1400, configurable: true });
  video.currentTime = 40;
  act(() => {
    fireEvent.durationChange(video);
    fireEvent.timeUpdate(video);
  });

  // Floating skip intro button visible in opening window and skips +85s
  const skipBtn = screen.getByTestId("skip-intro-floating");
  act(() => {
    fireEvent.click(skipBtn);
  });
  expect(video.currentTime).toBe(125);

  // Playback speed menu updates video.playbackRate
  const speedBtn = screen.getByLabelText("Playback speed");
  act(() => {
    fireEvent.click(speedBtn);
  });
  act(() => {
    fireEvent.click(screen.getByText("1,5×"));
  });
  expect(video.playbackRate).toBe(1.5);

  // Digit "5" jumps to 50% (700s)
  act(() => {
    fireEvent.keyDown(window, { code: "Digit5", key: "5" });
  });
  expect(video.currentTime).toBe(700);

  // Subtitle menu renders external tracks and lets user pick Russian
  const subBtn = screen.getByLabelText("Subtitles");
  act(() => {
    fireEvent.click(subBtn);
  });
  expect(screen.getByText("Русский")).toBeInTheDocument();
  expect(rendered.container.querySelectorAll("track")).toHaveLength(2);

  // Next episode overlay appears in last 20 seconds and "Cancel" suppresses auto-advance
  video.currentTime = 1388;
  act(() => {
    fireEvent.timeUpdate(video);
  });
  expect(screen.getByTestId("next-episode-overlay")).toBeInTheDocument();
  act(() => {
    fireEvent.click(screen.getByText("Cancel"));
  });
  expect(screen.queryByTestId("next-episode-overlay")).not.toBeInTheDocument();
  act(() => {
    fireEvent.ended(video);
  });
  expect(onChange).not.toHaveBeenCalled();

  // "Play from disk" opens local file via api.openPath
  act(() => {
    fireEvent.click(screen.getByText("Play from disk"));
  });
  expect(mocks.openPath).toHaveBeenCalledWith("D:\\Video\\Show\\Season 01\\S01E01.mkv");

  // Episode drawer opens on button click and switches episode
  act(() => {
    fireEvent.click(screen.getByLabelText("Episodes list"));
  });
  expect(screen.getByTestId("episode-drawer")).toBeInTheDocument();
  act(() => {
    fireEvent.click(screen.getByText("Second"));
  });
  expect(onChange).toHaveBeenCalledWith(1, 2);

  // Volume boost enables >100% range up to 200%
  const boostBtn = screen.getByLabelText("Volume boost (up to 200%)");
  act(() => {
    fireEvent.click(boostBtn);
  });
  expect(boostBtn).toHaveAttribute("aria-pressed", "true");
  const volSlider = screen.getByLabelText("Volume") as HTMLInputElement;
  expect(volSlider.max).toBe("2");

  // In-player Download button queues current episode into configured settings outputPath (via RAM buffer)
  const dlBtn = screen.getByLabelText("Скачать в папку из настроек");
  await act(async () => {
    fireEvent.click(dlBtn);
  });
  expect(mocks.startJob).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://kino.watch/item/view/99",
      outputPath: "D:\\Video",
      seasons: "1",
      episodes: "1",
      episodeKeys: ["S1E1"],
    }),
  );
});

it("uses native desktop fullscreen bridge, exits fullscreen before closing on Escape, and handles 21:9 zoom modes cleanly", async () => {
  const nativeSetFs = vi.fn(async (enter: boolean) => enter);
  (window as any).__kwSetFullscreen = nativeSetFs;
  (window as any).__kwIsFullscreen = vi.fn(async () => false);
  const onClose = vi.fn();

  try {
    const rendered = render(<I18nProvider><Player id="77" onClose={onClose} /></I18nProvider>);
    await act(async () => {});
    act(() => mocks.instances[0].handlers.get("manifest")());
    const video = rendered.container.querySelector("video")!;

    // Toggle fullscreen via button -> invokes native Win32 fullscreen bridge
    const fsBtn = screen.getByLabelText("Fullscreen");
    await act(async () => {
      fireEvent.click(fsBtn);
    });
    expect(nativeSetFs).toHaveBeenCalledWith(true);

    // First Escape exits fullscreen without closing the player
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    });
    expect(nativeSetFs).toHaveBeenLastCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();

    // Second Escape closes the player
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 21:9 Zoom popover: native 3840x1600 video in "Кроп 2.39:1" must NOT over-zoom with scale(1.33)
    Object.defineProperty(video, "videoWidth", { value: 3840, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1600, configurable: true });
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    const zoomBtn = screen.getByLabelText("Масштаб и формат 21:9");
    act(() => {
      fireEvent.click(zoomBtn);
    });
    act(() => {
      fireEvent.click(screen.getByText("Кроп 2.39:1"));
    });
    expect(video.className).toContain("object-cover");
    expect(video.style.transform).toBe("");

    // 16:9 (1920x1080) letterboxed video in "Кроп 2.39:1" applies exact 2.39/1.778 scale (~1.344)
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    expect(video.style.transform).toContain("scale(1.344");
  } finally {
    delete (window as any).__kwSetFullscreen;
    delete (window as any).__kwIsFullscreen;
    delete (window as any).__kwFullscreenState;
  }
});

it("captures full-resolution PNG frame screenshots via button and Shift+S and keeps quality/OSD bitrate synchronized", async () => {
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as any);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,iVBORw0KGgo=");

  const rendered = render(<I18nProvider><Player id="55" title="Black Clover" season={2} episode={1} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const hls = mocks.instances[0];
  hls.levels = [
    { width: 3840, height: 2160, bitrate: 15_100_000, videoCodec: "avc1.640033" },
    { width: 720, height: 406, bitrate: 1_400_000, videoCodec: "avc1.4d401e" },
  ];
  hls.currentLevel = 1; // simulate ABR probing 480p while buffered frame is 4K
  act(() => hls.handlers.get("manifest")());

  const video = rendered.container.querySelector("video")!;
  Object.defineProperty(video, "videoWidth", { value: 3840, configurable: true });
  Object.defineProperty(video, "videoHeight", { value: 2160, configurable: true });
  video.currentTime = 453;
  act(() => {
    fireEvent.loadedMetadata(video);
  });

  // Quality chip must reflect actual rendered 3840x2160 frame ("4K"), never stale "480p"
  expect(screen.getByLabelText("Quality")).toHaveTextContent("4K");

  // Click Screenshot button -> draws full 3840x2160 frame and saves via backend API
  const shotBtn = screen.getByLabelText("Снимок кадра");
  await act(async () => {
    fireEvent.click(shotBtn);
  });
  expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 3840, 2160);
  expect(mocks.saveScreenshot).toHaveBeenCalledWith(
    "data:image/png;base64,iVBORw0KGgo=",
    expect.stringMatching(/Black Clover_S02E01_7-33_3840x2160\.png$/),
  );

  // Shift+S triggers screenshot without skipping intro
  mocks.saveScreenshot.mockClear();
  await act(async () => {
    fireEvent.keyDown(window, { code: "KeyS", key: "S", shiftKey: true });
  });
  expect(mocks.saveScreenshot).toHaveBeenCalledTimes(1);
});

it("saves the final position when the player closes", async () => {
  const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchSpy);
  const rendered = render(<I18nProvider><Player id="42" onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  act(() => mocks.instances[0].handlers.get("manifest")());
  rendered.container.querySelector("video")!.currentTime = 120.4;
  rendered.unmount();
  const sent = fetchSpy.mock.calls.find((c) => c[0] === "/api/discover/marktime");
  expect(sent && JSON.parse(sent[1].body).time).toBe(120);
  vi.unstubAllGlobals();
});

it("keeps fullscreen when the episode changes", async () => {
  const setFullscreen = vi.fn().mockResolvedValue(true);
  (window as any).__kwSetFullscreen = setFullscreen;
  const rendered = render(<I18nProvider><Player id="42" season={1} episode={1} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  await act(async () => { fireEvent.keyDown(window, { key: "f", code: "KeyF" }); });
  expect(setFullscreen).toHaveBeenLastCalledWith(true);
  rendered.rerender(<I18nProvider><Player id="42" season={1} episode={2} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(setFullscreen).not.toHaveBeenCalledWith(false);
  rendered.unmount();
  delete (window as any).__kwSetFullscreen;
  delete (window as any).__kwFullscreenState;
});

it("does not go on to the next episode when told to stop after this one", async () => {
  const onChange = vi.fn();
  const episodes = [{ season: 1, episode: 1, title: "One" }, { season: 1, episode: 2, title: "Two" }];
  const rendered = render(<I18nProvider><Player id="42" season={1} episode={1} episodes={episodes} onChangeEpisode={onChange} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const video = rendered.container.querySelector("video")!;
  fireEvent.ended(video);
  expect(onChange).toHaveBeenCalledTimes(1);
  fireEvent.click(rendered.getByLabelText("Дополнительно"));
  fireEvent.click(rendered.getByText("Остановиться после серии"));
  fireEvent.ended(video);
  expect(onChange).toHaveBeenCalledTimes(1);
  // Going on by hand starts afresh.
  rendered.rerender(<I18nProvider><Player id="42" season={1} episode={2} episodes={episodes} onChangeEpisode={onChange} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  rendered.rerender(<I18nProvider><Player id="42" season={1} episode={1} episodes={episodes} onChangeEpisode={onChange} onClose={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  fireEvent.ended(video);
  expect(onChange).toHaveBeenCalledTimes(2);
});
