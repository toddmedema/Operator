// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Drafts } from "../src/drafts";
import { Main } from "../src/ui/Main";
import { client } from "./preview/Preview";
import { disk, keepSealed } from "../src/session";

// Stands in for the encrypted store, which needs a real browser.
vi.mock("../src/session", () => {
  const disk = new Map();
  return {
    disk,
    keepSealed: vi.fn(async (name, parts) => void disk.set(name, parts.map((part) => new Uint8Array(part).slice().buffer))),
    dropSealed: vi.fn(async (name) => void disk.delete(name)),
    readSealed: vi.fn(async (prefix) =>
      [...disk].filter(([name]) => name.startsWith(prefix)).map(([name, parts]) => ({ name, parts })),
    ),
  };
});

const { createObjectURL, revokeObjectURL } = URL;

beforeEach(() => {
  // jsdom has no canvas; the preview draws its pictures with one. Nor does it make blob URLs.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  disk.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const panes = () => [...document.querySelectorAll("[data-chat]")];
const names = () => panes().map((pane) => pane.querySelector("h2").textContent);
const row = (name) => screen.getByText(name, { selector: ".chats .name" }).closest("button");
const pane = (i) => within(panes()[i]);
const box = (i = 0) => pane(i).getByRole("textbox");
const type = (value, i = 0) => fireEvent.change(box(i), { target: { value } });
const press = (el, init) => act(async () => fireEvent.click(el, init));
const enter = (i = 0) => act(async () => fireEvent.keyDown(box(i), { key: "Enter" }));
const image = (name) => new File(["pixels"], name, { type: "image/png" });
const paste = (file, i = 0) =>
  fireEvent.paste(box(i), { clipboardData: { files: [file], getData: () => "" } });

let drafts;
const sendMessage = vi.fn(async () => {});
const uploadContent = vi.fn(async () => ({ content_uri: "mxc://test/up" }));

async function start() {
  drafts = await Drafts.load();
  render(<Main client={{ ...client, sendMessage, uploadContent }} drafts={drafts} />);
  await act(async () => {});
}

async function reload() {
  await act(() => drafts.saved());
  cleanup();
  await start();
}

test("a reload brings back the open chats, how they're arranged, the list's tab and search, and drafts", async () => {
  await start();
  await press(row("Weekend plans"), { altKey: true });
  await press(screen.getAllByRole("button", { name: "Stack" })[0]);
  type("for the left", 0);
  type("for the right", 1);
  paste(image("cat.png"), 1);
  await press(screen.getByRole("button", { name: "Unread" }));
  fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "plans" } });

  await reload();
  expect(names()).toEqual(["Alice Example", "Weekend plans"]);
  expect(document.activeElement).toBe(box(1));
  expect(screen.getAllByRole("button", { name: "Side by side" })).toHaveLength(2);
  expect([box(0).value, box(1).value]).toEqual(["for the left", "for the right"]);
  expect(pane(1).getByRole("img", { name: "cat.png" })).toBeTruthy();
  expect(screen.getByPlaceholderText("Search").value).toBe("plans");
  expect(screen.getByRole("button", { name: "Unread" }).className).toBe("on");

  await enter(1);
  expect(uploadContent).toHaveBeenCalledTimes(1);
  expect(sendMessage.mock.calls.map(([room, content]) => [room, content.body])).toEqual([
    ["!Weekend plans", "cat.png"],
    ["!Weekend plans", "for the right"],
  ]);
});

test("a reply and an edit come back as what they were", async () => {
  await start();
  await press(screen.getAllByRole("button", { name: "Reply" })[0]);
  type("yes");
  await reload();
  screen.getByText(/^Replying to: Are we still on/);
  await enter();
  const reply = sendMessage.mock.calls[0][1];
  expect(reply["m.relates_to"]["m.in_reply_to"].event_id).toBe("$1");
  expect(reply["m.mentions"].user_ids).toEqual(["@alice:test"]);

  await press(screen.getAllByRole("button", { name: "Edit" })[0]);
  type("fixed");
  await reload();
  screen.getByText("Editing your message");
  expect(box().value).toBe("fixed");
  await enter();
  const edit = sendMessage.mock.calls[1][1];
  expect(edit["m.relates_to"].rel_type).toBe("m.replace");
  expect(edit["m.relates_to"].event_id).toBeTruthy();
  expect(edit["m.new_content"].body).toBe("fixed");
});

test("typing doesn't rewrite the pictures, and sending removes what was saved", async () => {
  await start();
  paste(image("cat.png"));
  type("a");
  type("ab");
  await act(() => drafts.saved());
  type("abc");
  await act(() => drafts.saved());
  expect(keepSealed.mock.calls.filter(([name]) => name.startsWith("draft-images:"))).toHaveLength(1);
  expect([...disk.keys()].sort()).toEqual(["draft-images:!Alice Example", "draft:!Alice Example"]);
  await enter();
  await act(() => drafts.saved());
  expect([...disk.keys()]).toEqual([]);
});

test("an attached file comes back with its name and type, unless it's too big to copy", async () => {
  await start();
  const big = new File(["x"], "film.mp4", { type: "video/mp4" });
  Object.defineProperty(big, "size", { value: 60 * 1024 * 1024 });
  const report = new File(["pages"], "report.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("Attach files"), { target: { files: [report, big] } });
  screen.getByText("Won’t be kept on reload");

  await reload();
  screen.getByText("report.pdf");
  expect(screen.queryByText("film.mp4")).toBeNull();
  await enter();
  expect(sendMessage.mock.calls.map(([, content]) => [content.msgtype, content.body, content.info])).toEqual([
    ["m.file", "report.pdf", { mimetype: "application/pdf", size: 5 }],
  ]);
});

test("words handed back by a failed send are saved too", async () => {
  const first = await Drafts.load();
  first.giveBack("!room", { text: "unsent", files: [], error: "no" });
  await first.saved();
  expect((await Drafts.load()).get("!room")?.text).toBe("unsent");
});

test.each([
  ["closing every chat", [], []],
  ["a saved chat that's gone gives way to the top one", ["!gone"], ["Alice Example"]],
])("on reload: %s", async (_, saved, shown) => {
  localStorage.setItem("tm-split-view", JSON.stringify({ ids: saved, active: saved[0] ?? null }));
  await start();
  expect(names()).toEqual(shown);
});
