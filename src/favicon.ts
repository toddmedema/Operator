// The badge is drawn into the icon's own source, so there is still only one drawing of it.
import icon from "../public/favicon.svg?raw";

/** The tab icon, with the number of unread chats in its corner when there are any. */
export function faviconHref(unread: number): string {
  if (!unread) return "/favicon.svg";
  const label = unread > 99 ? "99+" : String(unread);
  // Tabs show the icon at about 16px, so the badge takes as much of it as it can.
  const width = [20, 26, 30][label.length - 1];
  const badge =
    `<rect x="${32 - width}" y="12" width="${width}" height="20" rx="10" fill="#d92d20"/>` +
    `<text x="${32 - width / 2}" y="${label.length < 3 ? 28 : 27}" fill="#fff" text-anchor="middle" ` +
    `font-family="system-ui, sans-serif" font-weight="700" font-size="${label.length < 3 ? 17 : 14}">${label}</text>`;
  return `data:image/svg+xml,${encodeURIComponent(icon.replace("</svg>", `${badge}</svg>`))}`;
}
