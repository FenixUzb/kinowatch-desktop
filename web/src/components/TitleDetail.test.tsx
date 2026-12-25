import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { JobView } from "../api";
import { audioSelectionSpecs } from "../lib/audio";
import { I18nProvider } from "../i18n";
import { TitleDetail } from "./TitleDetail";

const mocks = vi.hoisted(() => ({detail: vi.fn(), downloaded: vi.fn(), start: vi.fn(), jobs: [] as JobView[]}));
vi.mock("../api", async (original) => ({
  ...(await original<typeof import("../api")>()),
  api: { startJob: mocks.start, discoverItem: mocks.detail, libraryDownloaded: mocks.downloaded, discoverSeries: async () => ({ items: [] }), discoverSimilar: async () => ({items: []}) },
}));
vi.mock("./Player", () => ({Player: (p: {season?: number; episode?: number}) => <div data-testid="player">{`S${p.season}E${p.episode}`}</div>}));
vi.mock("../store", () => ({useApp: () => ({
  settings: {quality: "1080p", container: "mkv", outputPath: "/downloads"},
  ffmpeg: {ffmpegFound: true}, jobs: mocks.jobs, toast: vi.fn(),
})}));

beforeEach(() => {
  localStorage.clear();
  mocks.jobs = [];
  mocks.start.mockClear();
  mocks.detail.mockResolvedValue({id: "77890",title: "Severance",year: 2022,poster: "",isSerial: true,
    rating: 0,imdbRating: 0,kinopoiskRating: 0,episodeCount: 8,itemUrl: "https://kino.watch/item/view/77890",
    audios: [{label: "Studio A",filter: "Studio A",codec: "aac"}, {label: "Studio B",filter: "Studio B",codec: "aac"}],
    seasons: [{number: 1,episodes: Array.from({length: 8}, (_, i) => ({season: 1,episode: i+1,title: `Episode ${i+1}`,watched: false}))}],
  });
  mocks.downloaded.mockResolvedValue({episodes: Array.from({length: 8},(_, i) => ({key: `S1E${i+1}`,season: 1,episode: i+1,
    exists: true,path: `/downloads/${i}.mkv`,resolution: "1920x800",audio: i===7 ? ["Studio B"] : []}))});
});

it("counts all eight files when only one has recorded audio, regardless of the picker", async () => {
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(screen.getByText("8 of 8 downloaded")).toBeInTheDocument();
  expect(screen.getByText("1 of 8 downloaded episodes match the selected quality and voiceover")).toBeInTheDocument();
  expect(screen.getAllByText(/Voiceover not recorded/)).toHaveLength(7);
  fireEvent.click(screen.getByRole("button",{name: "Studio A"}));
  expect(screen.getByText("8 of 8 downloaded")).toBeInTheDocument();
  expect(screen.getByText("0 of 8 downloaded episodes match the selected quality and voiceover")).toBeInTheDocument();
});

it("starts with the most common existing voiceover rather than requesting a union of different dubs", async () => {
  mocks.downloaded.mockResolvedValue({episodes: Array.from({length: 8},(_, i) => ({key: `S1E${i+1}`,season: 1,episode: i+1,
    exists: true,path: `/downloads/${i}.mkv`,resolution: "1920x800",audio: [i<7 ? "Studio A" : "Studio B"]}))});
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(screen.getByText("8 of 8 downloaded")).toBeInTheDocument();
  expect(screen.getByRole("button",{name: "Studio A"})).toHaveAttribute("aria-pressed","true");
  expect(screen.getByRole("button",{name: "Studio B"})).toHaveAttribute("aria-pressed","false");
  expect(screen.getByText("7 of 8 downloaded episodes match the selected quality and voiceover")).toBeInTheDocument();
});

it("clearing all voiceovers keeps existing video unchecked and explains why downloading is disabled", async () => {
  const detail = await mocks.detail();
  detail.seasons[0].episodes.push({season: 1,episode: 9,title: "Episode 9",watched: false});
  detail.episodeCount = 9;
  mocks.detail.mockResolvedValue(detail);
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  // Studio B was seeded from the one recording with audio metadata.
  fireEvent.click(screen.getByRole("button",{name: "Studio B"}));
  expect(screen.getByRole("button",{name: "Choose a voiceover"})).toBeDisabled();
  expect(screen.getByText("8 of 9 downloaded")).toBeInTheDocument();
  for (let number = 1; number <= 8; number++) {
    expect(screen.getByRole("checkbox",{name: `Select episode S1E${number}`}))
      .toHaveAttribute("aria-checked","false");
  }
  expect(screen.getByRole("checkbox",{name: "Select episode S1E9"})).toHaveAttribute("aria-checked","true");
  expect(screen.queryByText(/downloaded episodes match the selected quality and voiceover/)).not.toBeInTheDocument();
});


it.each([false, true])("sends an original-only selection even when commentary is not listed (%s)", async (listCommentary) => {
  const detail = await mocks.detail();
  detail.audios = [
    {type: "Оригинал",lang: "eng",author: "",label: "Оригинал · AAC 5.1",filter: "Оригинал",codec: "aac"},
    {type: "Оригинал",lang: "eng",author: "Комментарии",label: "Оригинал · Комментарии",filter: "Комментарии",codec: "aac"},
  ];
  if (!listCommentary) detail.audios = detail.audios.slice(0,1);
  mocks.detail.mockResolvedValue(detail);
  mocks.downloaded.mockResolvedValue({episodes: []});
  mocks.start.mockResolvedValue({id: "test-job"});
  render(<I18nProvider><TitleDetail id="409" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button",{name: "Оригинал · AAC 5.1"}));
  await act(async () => {fireEvent.click(screen.getByRole("button",{name: "Download (8)"}));});
  const request = mocks.start.mock.calls[0][0];
  expect(request.audioSpecs).toHaveLength(1);
  expect(request.audioSpecs[0].require).toEqual(["Оригинал"]);
  expect(request.audioSpecs[0].forbid).toContain("комментар");
  expect(request.audioSpecs[0].forbid).toContain("commentar");
});


it.each([false, true])("allows adding another voiceover or quality while the same title is queued (serial=%s)", async (serial) => {
  const detail = await mocks.detail();
  if (!serial) { detail.seasons = []; detail.isSerial = false; }
  mocks.detail.mockResolvedValue(detail);
  mocks.downloaded.mockResolvedValue({episodes: []});
  localStorage.setItem("kp.download.audioPrefByItem", JSON.stringify([["77890", ["studio a|aac|"]]]));
  mocks.jobs = [{id: "existing",url: detail.itemUrl,status: "running",title: detail.title,outputPath: "/downloads",
    quality: "1080p",container: "mkv",dryRun: false,createdAt: "",episodes: [],logs: [],
    audioSpecs: audioSelectionSpecs([detail.audios[0]])}];
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(screen.getByRole("button", {name: "In the queue — open"})).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: "Studio A"}));
  fireEvent.click(screen.getByRole("button", {name: "Studio B"}));
  const button = () => screen.getByRole("button", {name: serial ? "Download (8)" : "Download movie"});
  expect(button()).toBeEnabled();
  await act(async () => {fireEvent.click(button());});
  expect(mocks.start.mock.calls[0][0].audioSpecs[0].require).toContain("Studio B");
  fireEvent.click(screen.getByRole("button", {name: "Studio B"}));
  fireEvent.click(screen.getByRole("button", {name: "Studio A"}));
  expect(screen.getByRole("button", {name: "In the queue — open"})).toBeInTheDocument();
  fireEvent.change(screen.getByTitle("Quality"), {target: {value: "720p"}});
  expect(button()).toBeEnabled();
  await act(async () => {fireEvent.click(button());});
  expect(mocks.start.mock.calls[1][0].quality).toBe("720p");
});

it("refreshes the inventory while the open title finishes downloading", async () => {
  mocks.downloaded.mockResolvedValue({episodes: []});
  const props = {id: "77890",onClose: vi.fn(),onPick: vi.fn()};
  const rendered = render(<I18nProvider><TitleDetail {...props} /></I18nProvider>);
  await act(async () => {});
  expect(screen.queryByText("8 of 8 downloaded")).not.toBeInTheDocument();
  mocks.downloaded.mockResolvedValue({episodes: Array.from({length: 8}, (_, i) => ({key: `S1E${i+1}`,season: 1,episode: i+1,
    exists: true,path: `/downloads/${i}.mkv`,resolution: "1920x800",audio: ["Studio A"]}))});
  mocks.jobs = [{id: "fresh",url: "https://kino.watch/item/view/77890",status: "completed",episodes: [],quality: "1080p",logs: [],createdAt: "",title: "Test",outputPath: "/downloads",dryRun: false}];
  rendered.rerender(<I18nProvider><TitleDetail {...props} /></I18nProvider>);
  await act(async () => {});
  expect(screen.getByText("8 of 8 downloaded")).toBeInTheDocument();
});


async function useSeasonCatalog() {
  const detail = await mocks.detail();
  const dub = {index: 1,lang: "rus",type: "Дубляж",author: "",label: "Дубляж",filter: "Дубляж",codec: "aac",channels: 2,surround: false,episodeKeys: ["S1E1"]};
  const rentv = {...dub,author: "РенТВ",label: "Дубляж · РенТВ",filter: "РенТВ",episodeKeys: ["S6E1"]};
  detail.audios = [dub, rentv];
  detail.episodeCount = 2;
  detail.seasons = [
    {number: 1,audios: [dub],episodes: [{season: 1,episode: 1,title: "Pilot",watched: false}]},
    {number: 6,audios: [rentv],episodes: [{season: 6,episode: 1,title: "Family",watched: false}]},
  ];
  mocks.detail.mockResolvedValue(detail);
  mocks.downloaded.mockResolvedValue({episodes: []});
  mocks.start.mockResolvedValue({id: "test-job"});
  return detail;
}

it("scopes each season's voiceover and submits separate exact requests", async () => {
  await useSeasonCatalog();
  render(<I18nProvider><TitleDetail id="8867" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const first = screen.getByLabelText("Season 1 voiceovers");
  const sixth = screen.getByLabelText("Season 6 voiceovers");
  expect(within(first).queryByRole("button", {name: "Дубляж · РенТВ",hidden: true})).not.toBeInTheDocument();
  fireEvent.click(within(first).getByRole("button", {name: "Дубляж"}));
  expect(screen.getByRole("button", {name: "Choose a voiceover"})).toBeDisabled();
  fireEvent.click(within(sixth).getByRole("button", {name: "Дубляж · РенТВ",hidden: true}));
  await act(async () => {fireEvent.click(screen.getByRole("button", {name: "Download (2)"}));});
  expect(mocks.start).toHaveBeenCalledTimes(2);
  expect(mocks.start.mock.calls[0][0]).toMatchObject({seasons: "1",episodeKeys: ["S1E1"],audioSpecs: [{source: {author: ""}}]});
  expect(mocks.start.mock.calls[1][0]).toMatchObject({seasons: "6",episodeKeys: ["S6E1"],audioSpecs: [{source: {author: "РенТВ"}}]});
});

it("preserves an explicitly selected season when its voiceover is chosen", async () => {
  await useSeasonCatalog();
  render(<I18nProvider><TitleDetail id="8867" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("checkbox", {name: "Deselect all"}));
  fireEvent.click(screen.getAllByTitle("Toggle season")[1]);
  fireEvent.click(within(screen.getByLabelText("Season 6 voiceovers")).getByRole("button", {name: "Дубляж · РенТВ",hidden: true}));
  await act(async () => {fireEvent.click(screen.getByRole("button", {name: "Download (1)"}));});
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.start.mock.calls[0][0]).toMatchObject({seasons: "6",episodeKeys: ["S6E1"]});
});

it("blocks a seasonal track missing from a selected episode instead of substituting it", async () => {
  const detail = await useSeasonCatalog();
  detail.seasons[1].episodes.push({season: 6,episode: 2,title: "Other",watched: false});
  mocks.detail.mockResolvedValue(detail);
  render(<I18nProvider><TitleDetail id="8867" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const sixth = screen.getByLabelText("Season 6 voiceovers");
  fireEvent.click(within(sixth).getByRole("button", {name: "Дубляж · РенТВ",hidden: true}));
  expect(within(sixth).getByText(/This voiceover is missing/)).toBeInTheDocument();
  expect(screen.getByRole("button", {name: "Choose a voiceover"})).toBeDisabled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it.each(["season", "episode", "all"])("hides voiceovers after deselecting %s and restores the choice on reselection", async (mode) => {
  await useSeasonCatalog();
  render(<I18nProvider><TitleDetail id="8867" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  fireEvent.click(within(screen.getByLabelText("Season 1 voiceovers")).getByRole("button", {name: "Дубляж"}));
  if (mode === "season") fireEvent.click(screen.getAllByTitle("Toggle season")[0]);
  else if (mode === "episode") fireEvent.click(screen.getByRole("checkbox", {name: "Select episode S1E1"}));
  else fireEvent.click(screen.getByRole("checkbox", {name: "Deselect all"}));
  expect(screen.queryByLabelText("Season 1 voiceovers")).not.toBeInTheDocument();
  if (mode === "all") expect(screen.queryByRole("heading", {name: "Voiceover"})).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByTitle("Toggle season")[0]);
  expect(within(screen.getByLabelText("Season 1 voiceovers")).getByRole("button", {name: "Дубляж"})).toHaveAttribute("aria-pressed", "true");
});

it("submits only the explicitly chosen movie rendition and never creates season controls", async () => {
  const detail = await mocks.detail();
  const aac = { index: 1, lang: "rus", type: "Дубляж", author: "", label: "Дубляж", filter: "Дубляж", codec: "aac", channels: 2, surround: false };
  const surround = { ...aac, index: 2, label: "Дубляж · AC3 5.1", codec: "ac3", channels: 6, surround: true };
  detail.seasons = []; detail.isSerial = false; detail.audios = [aac, surround];
  mocks.detail.mockResolvedValue(detail); mocks.downloaded.mockResolvedValue({episodes: []});
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(screen.queryByLabelText(/Season .* voiceovers/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", {name: "Choose a voiceover"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button", {name: surround.label}));
  await act(async () => { fireEvent.click(screen.getByRole("button", {name: "Download movie"})); });
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.start.mock.calls[0][0].audioSpecs).toEqual(audioSelectionSpecs([surround]));
  expect(mocks.start.mock.calls[0][0].episodeKeys).toBeUndefined();
});

it("closes when clicking the top-right close button above the hero", async () => {
  const onClose = vi.fn();
  render(<I18nProvider><TitleDetail id="77890" onClose={onClose} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const closeBtn = screen.getByRole("button", { name: "Close" });
  expect(closeBtn.className).toContain("z-40");
  fireEvent.click(closeBtn);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("remembers unchecked seasons and selected voiceover across reopens and supports single-episode download", async () => {
  await useSeasonCatalog();
  const firstRender = render(<I18nProvider><TitleDetail id="8867" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  // Uncheck Season 1 and select Season 6 voiceover without starting a download yet
  fireEvent.click(screen.getAllByTitle("Toggle season")[0]);
  fireEvent.click(within(screen.getByLabelText("Season 6 voiceovers")).getByRole("button", { name: "Дубляж · РенТВ", hidden: true }));
  firstRender.unmount();

  // Reopen the same title: Season 1 must stay unchecked and Season 6 voiceover must stay selected!
  render(<I18nProvider><TitleDetail id="8867" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  expect(screen.queryByLabelText("Season 1 voiceovers")).not.toBeInTheDocument();
  expect(within(screen.getByLabelText("Season 6 voiceovers")).getByRole("button", { name: "Дубляж · РенТВ", hidden: true }))
    .toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Download (1)" })).toBeEnabled();

  // Clicking the per-episode Download button queues that single episode immediately
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Скачать S6E1" }));
  });
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.start.mock.calls[0][0]).toMatchObject({ seasons: "6", episodes: "1", episodeKeys: ["S6E1"] });
});

it("plays an episode when its row is clicked and keeps the selection untouched", async () => {
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const before = screen.getByRole("checkbox", {name: "Select episode S1E3"}).getAttribute("aria-checked");
  fireEvent.click(screen.getByRole("button", {name: /^3\s*Episode 3/}));
  expect(screen.getByTestId("player")).toHaveTextContent("S1E3");
  expect(screen.getByRole("checkbox", {name: "Select episode S1E3"})).toHaveAttribute("aria-checked", before!);
});

it("selects with the left checkboxes: master toggle, single box and Shift range", async () => {
  mocks.downloaded.mockResolvedValue({episodes: []});
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  const box = (n: number) => screen.getByRole("checkbox", {name: `Select episode S1E${n}`});
  fireEvent.click(screen.getByRole("checkbox", {name: "Deselect all"}));
  for (let n = 1; n <= 8; n++) expect(box(n)).toHaveAttribute("aria-checked", "false");
  expect(screen.getByRole("checkbox", {name: "Select all"})).toHaveAttribute("aria-checked", "false");
  fireEvent.click(box(2));
  expect(screen.getByRole("checkbox", {name: "Select all"})).toHaveAttribute("aria-checked", "mixed");
  fireEvent.click(box(5), {shiftKey: true});
  for (let n = 1; n <= 8; n++) expect(box(n)).toHaveAttribute("aria-checked", String(n >= 2 && n <= 5));
  expect(screen.queryByTestId("player")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", {name: "Select all"}));
  for (let n = 1; n <= 8; n++) expect(box(n)).toHaveAttribute("aria-checked", "true");
});

it("Ctrl+click on a row toggles selection instead of playing", async () => {
  mocks.downloaded.mockResolvedValue({episodes: []});
  render(<I18nProvider><TitleDetail id="77890" onClose={vi.fn()} onPick={vi.fn()} /></I18nProvider>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("checkbox", {name: "Deselect all"}));
  fireEvent.click(screen.getByRole("button", {name: /^4\s*Episode 4/}), {ctrlKey: true});
  expect(screen.getByRole("checkbox", {name: "Select episode S1E4"})).toHaveAttribute("aria-checked", "true");
  expect(screen.queryByTestId("player")).not.toBeInTheDocument();
});