// @vitest-environment jsdom
// A muted chat keeps its place but doesn't look unread, unless it mentions you or you marked it unread.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Main } from "../src/ui/Main";
import { client as preview } from "./preview/Preview";

vi.mock("../src/session", () => import("./fake-session"));

const { createObjectURL, revokeObjectURL } = URL;
const rules = preview.pushRules;
const room = preview.getVisibleRooms().find((r) => r.name === "Weekend plans");
const counts = room.getUnreadNotificationCount;

beforeEach(() => {
  // jsdom has no canvas or blob URLs.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
});

afterEach(() => {
  cleanup();
  preview.pushRules = rules;
  room.getUnreadNotificationCount = counts;
  delete room.data["m.marked_unread"];
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const mute = () => (preview.pushRules = { global: { room: [{ enabled: true, rule_id: room.roomId, actions: [] }] } });

async function show() {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  render(<Main client={preview} />);
  await act(async () => {});
}

const names = () => [...document.querySelectorAll(".chats li .name")].map((n) => n.textContent);
const row = () => [...document.querySelectorAll(".chats li")].find((li) => li.querySelector(".name")?.textContent === room.name);
const badge = () => row().querySelector(".badge");
const inTitle = () => Number(/^\((\d+)\)/.exec(document.title)?.[1] ?? 0);
const onUnreadTab = () => {
  fireEvent.click(screen.getByRole("button", { name: "Unread" }));
  return names().includes(room.name);
};

test("muting a chat leaves it in place with only a grey dot, out of Unread and the tab count", async () => {
  await show();
  const [order, counted] = [names(), inTitle()];
  expect(row().classList).toContain("unread");
  expect(badge().textContent).toBe("3");

  mute();
  await show();
  expect(names()).toEqual(order);
  expect(row().classList).toContain("quiet");
  expect(row().classList).not.toContain("unread");
  expect(badge().classList).toContain("quiet");
  expect(badge().textContent).toBe("");
  expect(inTitle()).toBe(counted - 1);
  expect(onUnreadTab()).toBe(false);
});

test.each([
  ["a mention of you", () => (room.getUnreadNotificationCount = (kind) => (kind ? 1 : 3)), "hl", "3"],
  ["marking it unread", () => (room.data["m.marked_unread"] = { unread: true }), "badge", "3"],
])("%s makes a muted chat look unread", async (_, happen, badgeClass, number) => {
  await show();
  const counted = inTitle();
  mute();
  happen();
  await show();
  expect(row().classList).toContain("unread");
  expect(badge().classList).toContain(badgeClass);
  expect(badge().classList).not.toContain("quiet");
  expect(badge().textContent).toBe(number);
  expect(inTitle()).toBe(counted);
  expect(onUnreadTab()).toBe(true);
});
