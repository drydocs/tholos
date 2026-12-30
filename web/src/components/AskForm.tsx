import { useState, type FormEvent } from "react";
import { byteLength, formatXlm } from "../lib/claims";
import type { Settings } from "../lib/ledger";

/** Must match MAX_QUESTION_BYTES and MAX_SOURCE_BYTES in the contract. */
const MAX_QUESTION = 280;
const MAX_SOURCE = 200;

export function AskForm({
  settings,
  busy,
  onAsk,
}: {
  settings: Settings;
  busy: boolean;
  onAsk: (claim: { question: string; source: string; answer: boolean }) => void;
}) {
  const [question, setQuestion] = useState("");
  const [source, setSource] = useState("");
  const [answer, setAnswer] = useState<boolean | null>(null);
  const over = byteLength(question.trim()) - MAX_QUESTION;
  const sourceOver = byteLength(source.trim()) - MAX_SOURCE;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (answer === null || over > 0 || sourceOver > 0 || !question.trim()) return;
    onAsk({ question: question.trim(), source: source.trim(), answer });
  }

  return (
    <form className="ask" onSubmit={submit}>
      <h2>Post an answer</h2>
      <label>
        A yes or no question about something that already happened
        <textarea
          rows={3}
          required
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Did it rain in Lagos on 29 December 2026?"
          aria-describedby={over > 0 ? "question-error" : undefined}
          aria-invalid={over > 0}
        />
      </label>
      {over > 0 ? (
        <p id="question-error" className="error">
          Too long by {over} characters.
        </p>
      ) : null}
      <fieldset>
        <legend>Your answer</legend>
        {[true, false].map((value) => (
          <label key={String(value)}>
            <input
              type="radio"
              name="answer"
              required
              checked={answer === value}
              onChange={() => setAnswer(value)}
            />
            <span>{value ? "Yes" : "No"}</span>
          </label>
        ))}
      </fieldset>
      <label>
        Where can people check? (optional)
        <input
          type="text"
          inputMode="url"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="https://"
          aria-describedby={sourceOver > 0 ? "source-error" : undefined}
          aria-invalid={sourceOver > 0}
        />
      </label>
      {sourceOver > 0 ? (
        <p id="source-error" className="error">
          Too long by {sourceOver} characters.
        </p>
      ) : null}
      <button type="submit" className="primary" disabled={busy || settings.paused}>
        Stake {formatXlm(settings.bond)} on this answer
      </button>
    </form>
  );
}
