import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoomClient, type RoomState } from "./room";
import { passiveUrl, previewLevelUrl } from "./seekFrames";
import { outputSize } from "./enhance";

const base: RoomState = { rev: 5, openRev: 2, by: "other", members: ["ТВ", "ПК"], id: "42", season: 1, episode: 1, title: "", type: "serial", paused: false, position: 100, rate: 1 };
let answer: RoomState;
let posts: any[];

beforeEach(() => {
  answer = base;
  posts = [];
  let first = true;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ ...answer, ...posts[posts.length - 1], rev: 6, by: "me" }) };
    }
    if (init?.method === "DELETE" || first) {
      first = false;
      return { ok: true, json: async () => answer };
    }
    return new Promise(() => {}); // the long poll
  }));
});
afterEach(() => vi.unstubAllGlobals());

const joined = async () => {
  const room = new RoomClient();
  room.join("", "");
  await vi.waitFor(() => expect(room.get().state?.rev).toBe(5));
  return room;
};
const now = { id: "42", season: 1, episode: 1, title: "", type: "serial", paused: false, position: 100, rate: 1 };

it("does not echo what came from the room, only what the viewer did", async () => {
  const room = await joined();
  room.report({ ...now, position: 100.4 });
  expect(posts).toHaveLength(0);
  room.report({ ...now, paused: true, position: 100.4 });
  room.report({ ...now, paused: true, position: 100.4 }); // the same event once more
  expect(posts).toHaveLength(1);
  room.report({ ...now, paused: true, position: 600 });
  await vi.waitFor(() => expect(posts[posts.length - 1]).toMatchObject({ position: 600, paused: true }));
  expect(room.get().state?.position).toBe(600);
});

it("tells nobody anything after leaving", async () => {
  const room = await joined();
  room.leave();
  room.report({ ...now, position: 900 });
  expect(posts).toHaveLength(0);
  expect(room.plays("42", 1, 1)).toBe(false);
});

it("previews from the smallest usable quality without touching the read-ahead", () => {
  const levels = [
    { width: 1920, uri: "/api/hls?u=big&s=1", videoCodec: "avc1.64" },
    { width: 480, uri: "/api/hls?u=small&s=1", videoCodec: "avc1.42" },
    { width: 320, uri: "/api/hls?u=hevc&s=1", videoCodec: "hvc1.1" },
  ];
  expect(previewLevelUrl(levels)).toBe("/api/hls?u=small&s=1");
  expect(passiveUrl("http://h/api/hls?u=small&s=1")).toBe("http://h/api/hls?p=1&u=small&s=1");
  expect(passiveUrl(passiveUrl("/api/hls?u=x"))).toBe("/api/hls?p=1&u=x");
  expect(previewLevelUrl([])).toBe("");
});

it("draws at the size on screen, at most 4K and never below the source", () => {
  expect(outputSize(720, 576, 1920, 1080, 1)).toEqual({ w: 1920, h: 1536 });
  expect(outputSize(3840, 2160, 1920, 1080, 1)).toEqual({ w: 3840, h: 2160 });
  expect(outputSize(1280, 720, 3840, 2160, 2).w).toBe(3840);
});
