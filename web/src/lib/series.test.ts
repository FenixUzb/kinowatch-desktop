import { expect, it } from "vitest";
import type { SeriesItem } from "../api";
import { nextPart } from "./series";

const part = (id: string, more: Partial<SeriesItem> = {}) => ({ id, title: id, ...more }) as SeriesItem;

it("skips parts the catalog does not have", () => {
  const list = [part("1"), part("2", { current: true }), part("", { missing: true }), part("4")];
  expect(nextPart(list)?.id).toBe("4");
});

it("has nothing after the last part or without the current one", () => {
  expect(nextPart([part("1"), part("2", { current: true })])).toBeNull();
  expect(nextPart([part("1"), part("2")])).toBeNull();
});
