import { AutoDiscovery, createClient, type LoginRequest } from "matrix-js-sdk";
import type { Session } from "./session";

const DEVICE_NAME = "The Matrix (local web)";
export const SSO_KEY = "tm-sso-homeserver";

const isLoopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

function checkUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new Error("The homeserver must use HTTPS.");
  }
  return url.href.replace(/\/+$/, "");
}

/** Accepts "matrix.org", "https://matrix.example.com" or "@me:example.com". */
export async function resolveHomeserver(input: string): Promise<string> {
  let value = input.trim();
  if (value.startsWith("@")) value = value.slice(value.indexOf(":") + 1);
  if (!value) throw new Error("Enter your homeserver.");
  if (/^https?:\/\//.test(value)) return checkUrl(value);
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(value)) return checkUrl(`http://${value}`);
  const config = await AutoDiscovery.findClientConfig(value);
  const hs = config["m.homeserver"];
  if (hs.state === "SUCCESS" && hs.base_url) return checkUrl(hs.base_url);
  return checkUrl(`https://${value}`);
}

export async function loginFlows(baseUrl: string) {
  const { flows } = await createClient({ baseUrl }).loginFlows();
  return {
    password: flows.some((f) => f.type === "m.login.password"),
    sso: flows.some((f) => f.type === "m.login.sso"),
  };
}

async function finish(baseUrl: string, request: LoginRequest): Promise<Session> {
  const res = await createClient({ baseUrl }).loginRequest({
    ...request,
    initial_device_display_name: DEVICE_NAME,
  });
  return {
    baseUrl,
    userId: res.user_id,
    deviceId: res.device_id,
    accessToken: res.access_token,
    cryptoStorageKey: crypto.getRandomValues(new Uint8Array(32)),
  };
}

export function passwordLogin(baseUrl: string, user: string, password: string) {
  sessionStorage.removeItem(SSO_KEY);
  return finish(baseUrl, { type: "m.login.password", identifier: { type: "m.id.user", user }, password });
}

export function startSso(baseUrl: string) {
  const state = crypto.randomUUID();
  const redirect = new URL("/", window.location.origin);
  redirect.searchParams.set("state", state);
  sessionStorage.setItem(SSO_KEY, JSON.stringify({ baseUrl, state, expires: Date.now() + 600_000 }));
  window.location.assign(createClient({ baseUrl }).getSsoLoginUrl(redirect.href));
}

// Scrub the URL even if another tab owns the client lock or startup stalls.
export function takeSsoCallback() {
  const params = new URLSearchParams(window.location.search);
  if (params.has("loginToken") || params.has("state")) window.history.replaceState(null, "", "/");
  const pending = sessionStorage.getItem(SSO_KEY);
  sessionStorage.removeItem(SSO_KEY);
  return { params, pending };
}

export async function completeSso({ params, pending } = takeSsoCallback()): Promise<Session | null> {
  const token = params.get("loginToken");
  if (!pending || !token || params.getAll("state").length !== 1 || params.getAll("loginToken").length !== 1)
    return null;
  const { baseUrl, state, expires } = JSON.parse(pending);
  if (!state || state !== params.get("state") || !(expires > Date.now())) return null;
  return finish(checkUrl(baseUrl), { type: "m.login.token", token });
}
