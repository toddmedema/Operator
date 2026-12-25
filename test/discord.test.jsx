// @vitest-environment jsdom
// A Discord server's channels say which server they're in, and wear its icon when they have none.
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { discordServer } from "../src/bridges";
import { buildChats, matches } from "../src/chats";
import { chatsIn, inLabel } from "../src/scope";
import { roomAvatar } from "../src/ui/Avatar";
import { ChatList } from "../src/ui/ChatList";
import { client } from "./preview/Preview";

// Before the preview is loaded, which reads it.
vi.hoisted(() => history.replaceState(null, "", "/?discord"));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const server = { displayname: "Example Makers", avatar_url: "mxc://test/makers" };

/** A room whose bridge says this, with its own picture and another person's to fall back on, if given. */
const room = (protocol, network, { own = null, other } = {}) => ({
  getMxcAvatarUrl: () => own,
  getAvatarFallbackMember: () => other && { getMxcAvatarUrl: () => other },
  getLiveTimeline: () => ({
    getState: () => ({
      getStateEvents: (type) => (type === "m.bridge" ? [{ getContent: () => ({ protocol: { id: protocol }, network }) }] : []),
    }),
  }),
});

test("only a Discord bridge's channel is in a server", () => {
  expect(discordServer(room("discordgo", server))).toEqual({ name: "Example Makers", icon: "mxc://test/makers" });
  expect(discordServer(room("discord", { displayname: "No icon" }))).toEqual({ name: "No icon", icon: undefined });
  expect(discordServer(room("discordgo", undefined))).toBeNull();
  expect(discordServer(room("slackgo", server))).toBeNull();
});

test("a channel's own icon comes first, then its server's, then the other person's", () => {
  const other = "mxc://test/other";
  expect(roomAvatar(room("discordgo", server, { own: "mxc://test/own", other }))).toBe("mxc://test/own");
  expect(roomAvatar(room("discordgo", server, { other }))).toBe("mxc://test/makers");
  expect(roomAvatar(room("discordgo", { displayname: "No icon" }, { other }))).toBe(other);
});

test("rows name the server after the channel, and search finds them by it", () => {
  const chats = buildChats(client);
  const channels = chats.filter((c) => c.name === "#general");
  expect(channels.map((c) => c.server)).toEqual(expect.arrayContaining(["Example Makers", expect.stringContaining("Sample")]));
  const [makers] = channels.filter((c) => c.server === "Example Makers");
  expect(matches(makers, "example makers")).toBe(true);

  // Two channels of one name are told apart by their servers.
  const label = inLabel(makers, chats);
  expect(label).toBe("#general (Example Makers)");
  expect(chatsIn(chats, [label]).chats).toEqual([makers]);

  render(<ChatList client={client} chats={[makers]} selected={null} onSelect={() => {}} onRenamed={() => {}} />);
  expect(screen.getByText("(Example Makers)", { selector: ".server" }).closest(".name").textContent).toBe(
    "#general (Example Makers)",
  );
});
