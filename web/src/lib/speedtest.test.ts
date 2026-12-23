import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ probe: vi.fn(), info: vi.fn(), set: vi.fn() }));
vi.mock("../api", () => ({ api: { speedtestProbe: mocks.probe, deviceInfo: mocks.info, setDeviceServer: mocks.set } }));

import { readPrefs, writePrefs } from "./prefs";
import { dailyTestDue, loadsNetwork, runDailyTest } from "./speedtest";

const speeds: Record<string, number> = { ams: 40, fra: 90, msk: 0, usa: 10 };

beforeEach(() => {
  localStorage.clear();
  mocks.set.mockReset().mockResolvedValue({ ok: true });
  mocks.info.mockReset().mockResolvedValue({
    locations: [
      { id: "1", location: "nl", label: "Нидерланды", selected: true },
      { id: "2", location: "de", label: "Германия", selected: false },
    ],
  });
  mocks.probe.mockReset().mockImplementation(async (loc: string) => {
    if (loc === "msk") throw new Error("timeout");
    return { loc, ok: true, mbps: speeds[loc], ttfbMs: 20 };
  });
});

const due = (o = {}) => dailyTestDue({ signedIn: true, downloading: false, host: "127.0.0.1", ...o });

test("sets the fastest server once a day", async () => {
  expect(due()).toBe(true);
  const progress: number[] = [];
  await runDailyTest(new AbortController().signal, (p) => progress.push(p));
  expect(mocks.set).toHaveBeenCalledExactlyOnceWith("2");
  expect(readPrefs()).toMatchObject({ cdnPrimaryId: "2", cdnBackupId: "1" });
  expect(progress).toEqual([0.25, 0.5, 0.75, 1]);
  expect(due()).toBe(false);
});

test("skipping changes nothing", async () => {
  const stop = new AbortController();
  await runDailyTest(stop.signal, () => stop.abort());
  expect(mocks.set).not.toHaveBeenCalled();
  expect(readPrefs().cdnPrimaryId).toBe("");
});

test("does not run when it would be wrong to", () => {
  expect(due({ downloading: true })).toBe(false);
  expect(due({ signedIn: false })).toBe(false);
  expect(due({ host: "192.168.1.5" })).toBe(false);
  writePrefs({ speedtestDaily: false });
  expect(due()).toBe(false);
});

test("a paused download does not hold up the test", () => {
  expect(["running", "resolving", "queued", "paused", "failed", "completed"].filter(loadsNetwork)).toEqual([
    "running",
    "resolving",
    "queued",
  ]);
});
