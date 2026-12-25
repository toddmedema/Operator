import { useEffect, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { Drafts } from "../drafts";
import { completeSso, takeSsoCallback } from "../login";
import { finishLogout, firstSync, logout, startClient, wipeLocalData } from "../matrix";
import { dropOldStorage, moveOldStorage } from "../oldStorage";
import { loadSession, saveSession, type Session } from "../session";
import { keepSavedHistory } from "../transcript";
import { Login } from "./Login";
import { Logo } from "./Logo";
import { Main } from "./Main";

type State =
  | { view: "loading"; note: string }
  | { view: "login"; note?: string }
  | { view: "ready"; client: MatrixClient; drafts: Drafts }
  | { view: "error"; note: string }
  | { view: "elsewhere" };

/** Takes a lock and keeps it for as long as the tab is open. False if another tab has it. */
const hold = (name: string) =>
  new Promise<boolean>((resolve) => {
    void navigator.locks.request(name, { ifAvailable: true }, (held) => {
      resolve(!!held);
      return held ? new Promise<never>(() => {}) : undefined;
    });
  });

// Two tabs sharing one encryption database would corrupt it. A tab left open since the app was called
// The Matrix holds only the old name, so that one is asked for too, and first.
const lock = hold("thematrix").then((free) => free && hold("operator"));

let booting: Promise<State> | null = null;

// The screen may not be listening yet when the first problem happens, so keep it.
let problem = "";
let showProblem: (text: string) => void = () => {};

function reportProblem(text: string) {
  problem = text;
  showProblem(text);
}

async function connect(session: Session): Promise<State> {
  problem = "";
  // Covers startup too, which can stall before any sync begins.
  const slow = setTimeout(() => reportProblem("Starting is taking longer than usual. Still trying…"), 60_000);
  try {
    const client = await startClient(session, () => {
      void logout(null, true);
    });
    keepSavedHistory(client);
    await firstSync(client, reportProblem);
    return { view: "ready", client, drafts: await Drafts.load() };
  } finally {
    clearTimeout(slow);
  }
}

async function boot(): Promise<State> {
  try {
    const callback = takeSsoCallback();
    if (!(await lock)) return { view: "elsewhere" };
    await moveOldStorage();
    await finishLogout();
    const fresh = await completeSso(callback);
    if (fresh) {
      await wipeLocalData();
      await saveSession(fresh);
    }
    const session = fresh ?? (await loadSession());
    const state: State = session ? await connect(session) : { view: "login" };
    // It started on the new names, so the old ones can go.
    void dropOldStorage().catch((e) => console.warn("Couldn’t delete old storage", e));
    return state;
  } catch (e: any) {
    console.error(e);
    return { view: "error", note: e?.message ?? String(e) };
  }
}

export function App() {
  const [state, setState] = useState<State>({ view: "loading", note: "Loading your messages…" });

  const [stuck, setStuck] = useState(problem);

  useEffect(() => {
    showProblem = setStuck;
    setStuck(problem);
    void (booting ??= boot()).then(setState);
  }, []);

  const signedIn = async (session: Session) => {
    setState({ view: "loading", note: "Signing in. The first sync can take a minute…" });
    try {
      await wipeLocalData();
      await saveSession(session);
      setState(await connect(session));
    } catch (e: any) {
      console.error(e);
      setState({ view: "error", note: e?.message ?? String(e) });
    }
  };

  switch (state.view) {
    case "loading":
      return (
        <div className="center">
          <Logo />
          <p>{state.note}</p>
          {stuck && (
            <>
              <p className="error" role="alert">
                {stuck}
              </p>
              <button onClick={() => window.location.reload()}>Retry</button>
              <button onClick={() => void logout(null)}>Sign out and clear this browser</button>
            </>
          )}
        </div>
      );
    case "elsewhere":
      return (
        <div className="center">
          <Logo />
          The app is already open in another tab. Close it, then reload this one.
        </div>
      );
    case "login":
      return <Login onSession={signedIn} />;
    case "ready":
      return <Main client={state.client} drafts={state.drafts} />;
    case "error":
      return (
        <div className="center">
          <Logo />
          <p className="error">{state.note}</p>
          <button onClick={() => window.location.reload()}>Retry</button>
          <button onClick={() => void logout(null)}>Sign out and clear this browser</button>
        </div>
      );
  }
}
