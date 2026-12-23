import { expect, test } from "vitest";
import { faviconHref } from "../src/favicon";

const drawn = (unread) => decodeURIComponent(faviconHref(unread).replace("data:image/svg+xml,", ""));

test("the tab icon is the plain file until something is unread", () => {
  expect(faviconHref(0)).toBe("/favicon.svg");
});

test("the tab icon carries the number of unread chats, up to 99", () => {
  expect(drawn(3)).toMatch(/^<svg [\s\S]*>3<\/text><\/svg>\s*$/);
  expect(drawn(99)).toContain(">99</text>");
  expect(drawn(250)).toContain(">99+</text>");
});
