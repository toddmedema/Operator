import DOMPurify from "dompurify";
import type { MatrixEvent } from "matrix-js-sdk";

export const stripReplyFallback = (body: string) => body.replace(/^(> .*\n?)+\n?/, "");

/** Message content comes from other people, so it may not even be an object. */
export function contentOf(event: MatrixEvent): Record<string, any> {
  const content: unknown = event.getContent();
  return content && typeof content === "object" ? (content as Record<string, any>) : {};
}

export function plainBody(event: MatrixEvent): string {
  if (event.isDecryptionFailure()) return "Unable to decrypt";
  if (event.getType() === "m.room.encrypted") return "Encrypted message";
  const content = contentOf(event);
  const body = typeof content.body === "string" ? content.body : "";
  return content["m.relates_to"]?.["m.in_reply_to"] ? stripReplyFallback(body) : body;
}

const purify = DOMPurify(window);

purify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    const href = node.getAttribute("href") ?? "";
    if (!/^(https?:|mailto:|matrix:)/i.test(href)) node.removeAttribute("href");
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
    // Always show where a link really goes, since its text can say anything.
    node.setAttribute("title", href);
  }
});

/**
 * Sanitises message HTML. Images, styles, forms and ids are all dropped so that a
 * sender cannot track the reader or imitate the app's own interface.
 */
export function safeHtml(html: string): string {
  return purify.sanitize(html.replace(/<mx-reply>[\s\S]*<\/mx-reply>/i, ""), {
    ALLOWED_TAGS: [
      "a", "b", "blockquote", "br", "caption", "code", "del", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6",
      "hr", "i", "li", "ol", "p", "pre", "s", "span", "strike", "strong", "sub", "sup", "table", "tbody",
      "td", "th", "thead", "tr", "u", "ul",
    ],
    ALLOWED_ATTR: ["href", "start"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}
