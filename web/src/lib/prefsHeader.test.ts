import { afterEach, expect, it } from "vitest";
import { readPrefs, writePrefs } from "./prefs";

const save = (prefs: object) => localStorage.setItem("kw.prefs.v1", JSON.stringify(prefs));
afterEach(() => localStorage.clear());

it("puts History in place of the old Watching tab, once", () => {
  save({ enabledTabs: ["tab_movies", "tab_watching", "tab_4k"] });
  expect(readPrefs().enabledTabs).toEqual(["tab_movies", "tab_history", "tab_4k"]);
  writePrefs({ enabledTabs: ["tab_movies", "tab_watching"] });
  expect(readPrefs().enabledTabs).toEqual(["tab_movies", "tab_watching"]);
});

it("leaves a header that already has History alone", () => {
  save({ enabledTabs: ["tab_watching", "tab_history"] });
  expect(readPrefs().enabledTabs).toEqual(["tab_watching", "tab_history"]);
});

it("forgets tabs that are gone", () => {
  save({ enabledTabs: ["tab_movies", "tab_tv", "tab_history"], historyInHeader: true });
  expect(readPrefs().enabledTabs).toEqual(["tab_movies", "tab_history"]);
});
