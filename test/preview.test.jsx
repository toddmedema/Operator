// @vitest-environment jsdom
// Keeps the fake-data preview in step with the components it renders.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { buildChats } from "../src/chats";
import { RoomView } from "../src/ui/RoomView";
import { client, Preview } from "./preview/Preview";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

test("the preview renders the list and every chat without errors", async () => {
  // jsdom has no canvas; the preview draws its pictures with one.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  const errors = vi.spyOn(console, "error");
  const warnings = vi.spyOn(console, "warn");
  render(<Preview />);
  await screen.findByText("Weekend plans");
  cleanup();

  // Each chat is rendered directly, so this doesn't depend on how the list is laid out.
  const chats = buildChats(client);
  expect(chats).toHaveLength(6);
  for (const chat of chats) {
    const view = render(<RoomView client={client} chat={chat} version={0} onBack={() => {}} />);
    await act(async () => {});
    expect(view.container.textContent).not.toContain("couldn’t be displayed");
    cleanup();
  }
  expect(errors).not.toHaveBeenCalled();
  expect(warnings).not.toHaveBeenCalled();
});
