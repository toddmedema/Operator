import { useState, type FormEvent } from "react";
import { loginFlows, passwordLogin, resolveHomeserver, startSso } from "../login";
import type { Session } from "../session";
import { Logo } from "./Logo";

export function Login({ onSession }: { onSession: (s: Session) => void }) {
  const [server, setServer] = useState("matrix.org");
  const [found, setFound] = useState<{ baseUrl: string; password: boolean; sso: boolean } | null>(null);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (e: FormEvent, work: () => Promise<void>) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err: any) {
      setError(err?.data?.error ?? err?.message ?? "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <Logo />
      <h1>Sign in to Matrix</h1>
      {!found ? (
        <form
          onSubmit={(e) =>
            run(e, async () => {
              const baseUrl = await resolveHomeserver(server);
              setFound({ baseUrl, ...(await loginFlows(baseUrl)) });
              if (server.trim().startsWith("@")) setUser(server.trim());
            })
          }
        >
          <label>
            Homeserver or Matrix ID
            <input value={server} onChange={(e) => setServer(e.target.value)} autoFocus />
          </label>
          <button disabled={busy}>Continue</button>
        </form>
      ) : (
        <>
          <p>
            Signing in to <strong>{found.baseUrl}</strong>{" "}
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                setPassword("");
                setUser("");
                setFound(null);
                setError("");
              }}
            >
              change
            </button>
          </p>
          {found.sso && (
            <button disabled={busy} onClick={() => startSso(found.baseUrl)}>
              Continue with single sign-on
            </button>
          )}
          {found.password && (
            <form onSubmit={(e) => run(e, async () => onSession(await passwordLogin(found.baseUrl, user, password)))}>
              <label>
                Username
                <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" required />
              </label>
              <label>
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </label>
              <button disabled={busy}>Sign in</button>
            </form>
          )}
          {!found.sso && !found.password && <p>This server offers no sign-in method that this app supports.</p>}
        </>
      )}
      <p className="error" role="alert">
        {error}
      </p>
    </div>
  );
}
