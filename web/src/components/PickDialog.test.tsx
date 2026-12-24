import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PickDialog } from "./PickDialog";

const mocks = vi.hoisted(() => ({ pick: vi.fn() }));
vi.mock("../api", async (original) => ({ ...(await original<typeof import("../api")>()), api: { pick: mocks.pick } }));

const film = (n: number) => ({ id: String(n), title: `Фильм ${n}`, type: "movie", year: 2020, poster: "", durationMin: 90 });

it("asks two questions, shows three titles and then three others", async () => {
  mocks.pick.mockResolvedValue({ items: [1, 2, 3, 4, 5, 6].map(film) });
  const onPick = vi.fn();
  render(<PickDialog onClose={vi.fn()} onPick={onPick} />);
  fireEvent.click(screen.getByText("До полутора часов"));
  expect(mocks.pick).not.toHaveBeenCalled();
  await act(async () => void fireEvent.click(screen.getByText("Посмеяться")));
  expect(mocks.pick).toHaveBeenCalledWith("short", "fun", []);
  expect(screen.getAllByText(/^Фильм/)).toHaveLength(3);
  await act(async () => void fireEvent.click(screen.getByText("Ещё три")));
  expect(mocks.pick).toHaveBeenCalledTimes(1);
  await act(async () => void fireEvent.click(screen.getByText("Фильм 4")));
  expect(onPick).toHaveBeenCalledWith("4");
  mocks.pick.mockResolvedValue({ items: [] });
  await act(async () => void fireEvent.click(screen.getByText("Ещё три")));
  expect(mocks.pick).toHaveBeenLastCalledWith("short", "fun", ["1", "2", "3", "4", "5", "6"]);
  expect(screen.getByText(/Больше ничего/)).toBeInTheDocument();
});
