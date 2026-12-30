import { useRef, useState, type FormEvent } from "react";
import type { Reply } from "tholos-agent/checks";
import { formatTime, formatXlm, type Claim } from "../lib/claims";
import { explainError } from "../lib/errors";
import { answerExample, answerQuestion, EXAMPLES } from "../lib/oracle";
import { ORACLE_URL } from "../lib/config";
import type { Settings } from "../lib/ledger";

type State =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "reply"; reply: Reply }
  | { type: "failed"; message: string };

/** Ask in your own words, see exactly what was checked, then stake on it. */
export function Ask({
  settings,
  claims,
  busy,
  onPost,
}: {
  settings: Settings;
  claims: Claim[];
  busy: boolean;
  onPost: (claim: { question: string; source: string; answer: boolean }) => void;
}) {
  const [question, setQuestion] = useState("");
  // Held in memory only, so it is gone when the page closes.
  const [key, setKey] = useState("");
  const [state, setState] = useState<State>({ type: "idle" });
  const turn = useRef(0);

  async function load(work: () => Promise<Reply>) {
    const mine = ++turn.current;
    setState({ type: "busy" });
    let next: State;
    try {
      next = { type: "reply", reply: await work() };
    } catch (error) {
      next = { type: "failed", message: explainError(error) };
    }
    if (mine === turn.current) setState(next);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (question.trim() && (key.trim() || ORACLE_URL)) void load(() => answerQuestion(question, key.trim()));
  }

  const waiting = state.type === "busy";
  const keyField = (
    <>
      <label>
        Your Claude API key
        <input
          type="password"
          required={!ORACLE_URL}
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="sk-ant-…"
          aria-describedby="key-note"
        />
      </label>
      <p id="key-note" className="muted small">
        Claude works out what to look up. The key goes from this page straight to Anthropic, and is
        forgotten when you close it.
      </p>
    </>
  );

  return (
    <div className="ask">
      <form onSubmit={submit}>
        <label>
          Ask a yes or no question
          <textarea
            rows={2}
            required
            maxLength={500}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Did Chelsea score more than two goals last weekend?"
          />
        </label>
        {ORACLE_URL ? null : keyField}
        <button type="submit" className="primary" disabled={waiting}>
          Find the answer
        </button>
        {ORACLE_URL ? (
          <details>
            <summary>Use your own Claude API key</summary>
            {keyField}
          </details>
        ) : null}
      </form>

      <div className="examples">
        <p className="small">Or try one of these{ORACLE_URL ? "" : ", no key needed"}:</p>
        {EXAMPLES.map((example) => (
          <button
            key={example.text}
            className="quiet"
            disabled={waiting}
            onClick={() => {
              setQuestion(example.text);
              void load(() => answerExample(example));
            }}
          >
            {example.text}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        {waiting ? <p className="muted">Looking it up…</p> : null}
        {state.type === "failed" ? <p className="error">{state.message}</p> : null}
        {state.type === "reply" ? (
          <Result
            reply={state.reply}
            settings={settings}
            posted={claims.find(
              (c) => "question" in state.reply && c.question === state.reply.question,
            )}
            busy={busy}
            onPost={onPost}
          />
        ) : null}
      </div>
    </div>
  );
}

function Result({
  reply,
  settings,
  posted,
  busy,
  onPost,
}: {
  reply: Reply;
  settings: Settings;
  posted: Claim | undefined;
  busy: boolean;
  onPost: (claim: { question: string; source: string; answer: boolean }) => void;
}) {
  if (reply.status === "clarify" || reply.status === "unsupported") {
    return (
      <div className="result">
        <p>{reply.message}</p>
        {reply.status === "clarify" ? (
          <p className="muted small">Add that to your question and ask again.</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="result">
      <p className="muted small">What was checked</p>
      <p className="exact">{reply.question}</p>
      {reply.status === "answered" ? (
        <p>
          <strong className="verdict">{reply.answer ? "Yes" : "No"}.</strong> {reply.found}
        </p>
      ) : (
        <p>
          {reply.message}
          {reply.status === "wait" ? ` Ask again after ${formatTime(reply.after)}.` : null}
        </p>
      )}
      <p className="small">
        <a href={reply.source} target="_blank" rel="noopener noreferrer">
          See the data from {reply.site}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </p>
      {posted ? (
        <a href={`#/${posted.id}`}>This question is already on the ledger. See it.</a>
      ) : reply.status === "answered" ? (
        <button className="primary" disabled={busy || settings.paused} onClick={() => onPost(reply)}>
          Put it on Stellar with {formatXlm(settings.bond)} behind it
        </button>
      ) : null}
    </div>
  );
}
