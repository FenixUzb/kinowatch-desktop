import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { ExtraSourcesModal } from "./ExtraSourcesModal";
import { SeriesRow } from "./SeriesRow";

const mocks = vi.hoisted(() => ({
  resolveSources: vi.fn(),
  openExternalPlayer: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("../api", async (original) => ({
  ...(await original<typeof import("../api")>()),
  api: {
    resolveSources: mocks.resolveSources,
    openExternalPlayer: mocks.openExternalPlayer,
  },
}));

vi.mock("../store", () => ({
  useApp: () => ({ toast: mocks.toast }),
}));

beforeEach(() => {
  mocks.resolveSources.mockReset();
  mocks.openExternalPlayer.mockReset();
  mocks.toast.mockReset();
});

it("resolves streams from extra servers and launches the built-in player", async () => {
  mocks.resolveSources.mockResolvedValue({
    configuredCount: 1,
    enabledCount: 1,
    results: [
      {
        serverId: "jf1",
        serverName: "Home Jellyfin",
        serverType: "jellyfin",
        ok: true,
        streams: [
          {
            id: "tok1",
            title: "Dune · Прямой поток",
            details: "MP4 · 4K · HEVC",
            playUrl: "/api/ext/stream/tok1",
            streamType: "direct",
            subtitles: [{ lang: "ru", label: "Русский", url: "/api/ext/sub/sub1" }],
          },
        ],
      },
    ],
  });

  const onPlayStream = vi.fn();
  render(
    <I18nProvider>
      <ExtraSourcesModal
        target={{ title: "Дюна", year: 2021, imdbId: "tt1160419", kinopoiskId: 409424, missing: true }}
        onClose={vi.fn()}
        onPlayStream={onPlayStream}
      />
    </I18nProvider>,
  );

  await act(async () => {});
  expect(screen.getByText("Home Jellyfin")).toBeInTheDocument();
  expect(screen.getByText("Dune · Прямой поток")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /Смотреть/i }));
  expect(onPlayStream).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "/api/ext/stream/tok1",
      streamType: "direct",
      subtitles: [{ lang: "ru", label: "Русский", url: "/api/ext/sub/sub1" }],
    }),
  );
});

it("shows setup hint when no extra servers are configured", async () => {
  mocks.resolveSources.mockResolvedValue({
    configuredCount: 0,
    enabledCount: 0,
    results: [],
  });

  render(
    <I18nProvider>
      <ExtraSourcesModal target={{ title: "Тест" }} onClose={vi.fn()} onPlayStream={vi.fn()} />
    </I18nProvider>,
  );

  await act(async () => {});
  expect(screen.getByText("Дополнительные серверы ещё не добавлены")).toBeInTheDocument();
});

it("makes missing series cards clickable when onPickMissing is provided", () => {
  const onPick = vi.fn();
  const onPickMissing = vi.fn();
  render(
    <I18nProvider>
      <SeriesRow
        items={[
          {
            id: "1",
            type: "movie",
            title: "Часть 1",
            year: 2021,
            poster: "",
            rating: 0,
            imdbRating: 0,
            kinopoiskRating: 0,
            isSerial: false,
            current: true,
          },
          {
            id: "",
            type: "movie",
            title: "Часть 2",
            year: 2024,
            poster: "",
            rating: 0,
            imdbRating: 0,
            kinopoiskRating: 0,
            isSerial: false,
            missing: true,
            imdbId: "tt15239678",
            kinopoiskId: 4540126,
          },
        ]}
        onPick={onPick}
        onPickMissing={onPickMissing}
      />
    </I18nProvider>,
  );

  const missingBtn = screen.getByRole("button", { name: /Часть 2/i });
  expect(missingBtn).not.toBeDisabled();
  fireEvent.click(missingBtn);
  expect(onPickMissing).toHaveBeenCalledTimes(1);
  expect(onPick).not.toHaveBeenCalled();
});
