import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// Applied to the built app (`npm start`). The dev server needs inline scripts for
// hot reload, so only use `npm run dev` while working on the code.
const csp = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "media-src blob:",
  "font-src 'self'",
  // The homeserver is chosen at sign-in, so any HTTPS origin must be allowed.
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

const headers = {
  "Content-Security-Policy": `${csp}; frame-ancestors 'none'`,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const cspMeta = (): Plugin => ({
  name: "csp-meta",
  apply: "build",
  transformIndexHtml: () => [
    { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: csp }, injectTo: "head-prepend" },
  ],
});

// Loopback only. The port is fixed because browser storage (keys, session) is per origin.
const server = { host: "localhost", port: 5180, strictPort: true };

export default defineConfig({
  plugins: [react(), cspMeta()],
  server,
  preview: { ...server, headers },
  build: { target: "es2022", assetsInlineLimit: 0, chunkSizeWarningLimit: 4000 },
  optimizeDeps: { exclude: ["@matrix-org/matrix-sdk-crypto-wasm"] },
});
