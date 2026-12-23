// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Main } from "../src/ui/Main";
import { client } from "./preview/Preview";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The preview's client, with a sync state the test can move along. */
function syncing(state) {
  const listeners = new Set();
  return {
    ...client,
    on: (name, listener) => name === "sync" && listeners.add(listener),
    off: (name, listener) => listeners.delete(listener),
    getSyncState: () => state,
    reach(next) {
      state = next;
      listeners.forEach((listener) => listener(next));
    },
  };
}

const open = () => screen.queryByRole("heading", { level: 2 })?.textContent;
const settle = () => act(() => vi.advanceTimersByTimeAsync(200));

test("landing opens the top chat once the server has answered, and only then", async () => {
  vi.useFakeTimers();
  // jsdom has no canvas; the preview draws its pictures with one.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  const fake = syncing("PREPARED");
  render(<Main client={fake} />);
  await settle();
  expect(open()).toBeUndefined();

  fake.reach("SYNCING");
  await settle();
  expect(open()).toBe("Alice Example");

  // Going back to the list stays there.
  fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
  fake.reach("SYNCING");
  await settle();
  expect(open()).toBeUndefined();
});

test("a device sending under other names is marked in the list and named in the chat until it's known", async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  render(<Main client={syncing("SYNCING")} />);
  await settle();
  const chip = () => screen.queryByRole("img", { name: /New device/ });
  fireEvent.click(chip().closest("button"));
  await settle();
  expect(document.querySelector(".banner").textContent).toContain("@whatsappbot:test");
  expect(screen.queryByTitle(/does not match/)).toBeNull();
  fireEvent.click(screen.getByText("Mark as known"));
  await settle();
  expect(chip()).toBeNull();
  expect(document.querySelector(".device-note")).toBeNull();
  expect(screen.queryByTitle(/does not match/)).toBeNull();
});
