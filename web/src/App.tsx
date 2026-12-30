import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectFreighter,
  createTestAccount,
  savedTestAccount,
  type Account,
} from "./lib/account";
import { formatDuration, formatXlm, shortAddress, type Claim } from "./lib/claims";
import { CONTRACT_ID } from "./lib/config";
import { explainError } from "./lib/errors";
import { latestIds, readClaims, readSettings, type Settings } from "./lib/ledger";
import { Ask } from "./components/Ask";
import { AskForm } from "./components/AskForm";
import { ClaimList } from "./components/ClaimList";
import { ClaimPage, type ClaimAction } from "./components/ClaimPage";

const REFRESH_MS = 8000;

type Notice = { tone: "busy" | "done" | "error"; text: string } | null;
type Todo = (account: Account) => Promise<void>;

function useRoute(): number | null {
  const read = () => {
    const match = /^#\/(\d{1,15})$/.exec(location.hash);
    return match ? Number(match[1]) : null;
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => {
      setRoute(read());
      scrollTo(0, 0);
    };
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export default function App() {
  const route = useRoute();
  const now = useNow();
  const [settings, setSettings] = useState<Settings | null>(null);
  // Kept with the page it was read for, so another page never shows it.
  const [loaded, setLoaded] = useState<{ route: number | null; claims: Claim[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [account, setAccount] = useState<Account | null>(savedTestAccount);
  const [notice, setNotice] = useState<Notice>(null);
  const claims = loaded?.route === route ? loaded.claims : null;
  // An action the visitor chose before having an account. It runs once they do.
  const [todo, setTodo] = useState<{
    route: number | null;
    label: string;
    run: Todo;
  } | null>(null);
  const todoHere = todo?.route === route ? todo : null;
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const next = await readSettings();
      const ids = route === null ? latestIds(next.count) : route < next.count ? [route] : [];
      const read = await readClaims(ids, next);
      // A slow answer must not replace a newer one.
      if (turn !== latest.current) return;
      setSettings(next);
      setLoaded({ route, claims: read });
      setLoadError(null);
    } catch (error) {
      if (turn === latest.current) setLoadError(explainError(error));
    }
  }, [route]);

  useEffect(() => {
    if (!CONTRACT_ID) return;
    // oxlint-disable-next-line react/set-state-in-effect -- it sets state after its request, not here
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (notice?.tone !== "done") return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  const busy = notice?.tone === "busy";

  async function run(who: Account, action: Todo) {
    setTodo(null);
    setNotice({
      tone: "busy",
      text:
        who.kind === "freighter"
          ? "Approve it in Freighter, then wait for Stellar to confirm…"
          : "Waiting for Stellar to confirm…",
    });
    try {
      await action(who);
      await refresh();
    } catch (error) {
      setNotice({ tone: "error", text: explainError(error) });
    }
  }

  function start(label: string, action: Todo) {
    if (account) void run(account, action);
    else {
      setNotice(null);
      setTodo({ route, label, run: action });
    }
  }

  async function signIn(connect: () => Promise<Account>, waiting: string) {
    const next = todoHere;
    setNotice({ tone: "busy", text: waiting });
    try {
      const who = await connect();
      setAccount(who);
      setNotice(null);
      if (next) await run(who, next.run);
    } catch (error) {
      setNotice({ tone: "error", text: explainError(error) });
    }
  }

  function act(id: number, action: ClaimAction) {
    const label = action.type === "challenge" ? "To challenge this answer" : "To do this";
    start(label, async (who) => {
      const actions = await import("./lib/actions");
      if (action.type === "challenge") await actions.challenge(who, id);
      else if (action.type === "finalize") await actions.finalize(who, id);
      else await actions.vote(who, id, action.right);
      setNotice({
        tone: "done",
        text:
          action.type === "challenge"
            ? "Challenge posted. The judges decide from here."
            : action.type === "finalize"
              ? "Done. This answer is final."
              : "Your vote is in.",
      });
    });
  }

  function post(claim: { question: string; source: string; answer: boolean }) {
    start("To put an answer on Stellar", async (who) => {
      const actions = await import("./lib/actions");
      const id = await actions.ask(who, claim);
      setNotice({ tone: "done", text: "Posted. Share this page so people can check the answer." });
      location.hash = `#/${id}`;
    });
  }

  if (!CONTRACT_ID) {
    return <p className="fatal">Set VITE_THOLOS_CONTRACT_ID and build again. See web/README.md.</p>;
  }

  const claim = route === null ? undefined : claims?.find((c) => c.id === route);
  const testAccount = () => signIn(createTestAccount, "Creating a test account with test XLM…");

  return (
    <>
      <aside className="testnet">Test network. All money here is play money.</aside>
      <header>
        <a href="#/" className="brand">
          <img src="./favicon.svg" alt="" width="28" height="28" />
          Tholos
        </a>
        {account ? (
          <div className="account">
            <span>
              {account.kind === "test" ? "Test account " : "Freighter "}
              <span className="mono">{shortAddress(account.address)}</span>
            </span>
            {account.kind === "test" ? (
              <button className="quiet" disabled={busy} onClick={testAccount}>
                Use a new one
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      <main>
        <div aria-live="polite" className="notices">
          {notice ? (
            <p className="notice" data-tone={notice.tone}>
              {notice.text}
            </p>
          ) : null}
          {todoHere && !busy ? (
            <div className="notice sign-in">
              <p>{todoHere.label}, you need an account on the test network.</p>
              <button className="primary" onClick={testAccount}>
                Use a free test account
              </button>
              <button onClick={() => signIn(connectFreighter, "Waiting for Freighter…")}>
                Connect Freighter
              </button>
            </div>
          ) : null}
          {loadError ? (
            <p className="notice" data-tone="error">
              {claims ? "This page may be out of date. " : ""}
              {loadError}
            </p>
          ) : null}
        </div>

        {route === null ? (
          <>
            <section className="hero">
              <div>
                <h1>Ask what happened in the real world</h1>
                <p className="lead">
                  Tholos looks it up at a source you can check, then puts the answer on Stellar with{" "}
                  {settings ? formatXlm(settings.bond) : "money"} behind it.
                </p>
                <p className="lead">
                  Anyone who can show it is wrong wins that stake. If nobody does
                  {settings ? ` within ${formatDuration(settings.windowSecs)}` : " in time"}, the
                  answer is final, and any contract on Stellar can act on it.
                </p>
                {settings ? (
                  <details>
                    <summary>Answer a question yourself</summary>
                    <AskForm settings={settings} busy={busy} onAsk={post} />
                  </details>
                ) : null}
              </div>
              {settings ? (
                <Ask settings={settings} claims={claims ?? []} busy={busy} onPost={post} />
              ) : null}
            </section>
            <section>
              <h2>Latest questions</h2>
              {claims ? (
                <ClaimList claims={claims} now={now} />
              ) : loadError ? null : (
                <p className="muted">Reading the Stellar ledger…</p>
              )}
            </section>
          </>
        ) : (
          <>
            <a href="#/" className="back">
              All questions
            </a>
            {claim && settings ? (
              <ClaimPage
                key={claim.id}
                claim={claim}
                settings={settings}
                account={account}
                now={now}
                busy={busy}
                onAct={(action) => act(claim.id, action)}
              />
            ) : claims ? (
              <div className="missing">
                <h1>There is no question {route} here</h1>
                <p className="muted">It was never posted, or it is too old to be on the live ledger.</p>
              </div>
            ) : loadError ? null : (
              <p className="muted">Reading the Stellar ledger…</p>
            )}
          </>
        )}
      </main>

      <footer>
        <a href="https://drydocs.github.io/tholos/">How it works</a>
        <a href="https://github.com/drydocs/tholos">Source code</a>
      </footer>
    </>
  );
}
