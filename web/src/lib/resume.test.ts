import { expect, test } from "vitest";
import { episodeToContinue } from "./resume";

const season = (number: number, marks: string) => ({
  number,
  episodes: [...marks].map((m, i) => ({
    season: number,
    episode: i + 1,
    title: "",
    watched: m === "w",
    watchedTime: m === "p" ? 300 : 0,
  })),
});

test.each([
  ["nothing watched", [season(1, "...")], [1, 1]],
  ["half-way through an episode", [season(1, "www"), season(2, "wwp.")], [2, 3]],
  ["last one finished", [season(1, "ww"), season(2, "...")], [2, 1]],
  ["skipped episodes stay skipped", [season(1, "w..w.")], [1, 5]],
  ["everything watched", [season(1, "ww")], [1, 2]],
  ["specials are not the start", [season(0, "w"), season(1, "..")], [1, 1]],
] as const)("%s", (_name, seasons, [s, e]) => {
  expect(episodeToContinue(seasons as any)).toEqual({ season: s, episode: e });
});

test("a movie has nothing to pick", () => {
  expect(episodeToContinue(undefined)).toBeNull();
});
