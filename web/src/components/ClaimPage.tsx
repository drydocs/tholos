import { useState } from "react";
import type { Account } from "../lib/account";
import {
  explain,
  formatLeft,
  formatTime,
  formatXlm,
  PHASE_LABEL,
  phaseOf,
  sourceLink,
  type Claim,
} from "../lib/claims";
import { CONTRACT_ID } from "../lib/config";
import type { Settings } from "../lib/ledger";
import { Recheck } from "./Recheck";
import { Ring } from "./Ring";

export type ClaimAction =
  | { type: "challenge" }
  | { type: "finalize" }
  | { type: "vote"; right: boolean };

export function ClaimPage({
  claim,
  settings,
  account,
  now,
  busy,
  onAct,
}: {
  claim: Claim;
  settings: Settings;
  account: Account | null;
  now: number;
  busy: boolean;
  onAct: (action: ClaimAction) => void;
}) {
  const phase = phaseOf(claim, now);
  const link = sourceLink(claim.source);
  const stake = formatXlm(claim.bond);
  const isJudge =
    phase === "disputed" && account !== null && claim.judges.includes(account.address);

  return (
    <article className="claim">
      <Ring claim={claim} phase={phase} now={now} />
      <div>
        <p className="phase" data-phase={phase}>
          {PHASE_LABEL[phase]}
          {phase === "open" ? ` · ${formatLeft(claim.endsAt - now)}` : null}
        </p>
        <h1 dir="auto">{claim.question}</h1>
        <p className="lead">{explain(claim, now)}</p>
        {phase === "disputed" ? (
          <p>
            Votes so far: {claim.votesFor} for the answer, {claim.votesAgainst} for the challenge.
          </p>
        ) : null}

        {claim.source ? (
          <p className="source">
            Check it yourself:{" "}
            {link ? (
              <a href={link.href} target="_blank" rel="noopener noreferrer nofollow">
                {link.site}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              <span dir="auto">{claim.source}</span>
            )}
          </p>
        ) : null}

        <Recheck claim={claim} />

        <div className="actions">
          {phase === "open" ? (
            account?.address === claim.asserter ? (
              <p className="muted">
                You posted this answer. Only someone else can challenge it: send them the link.
              </p>
            ) : (
              <button
                className="danger"
                disabled={busy}
                onClick={() => onAct({ type: "challenge" })}
              >
                This is wrong. Challenge it for {stake}
              </button>
            )
          ) : null}
          {phase === "ready" ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() => onAct({ type: "finalize" })}
            >
              Make it final
              {settings.rewardBps > 0
                ? ` and earn ${formatXlm((claim.bond * BigInt(settings.rewardBps)) / 10_000n)}`
                : ""}
            </button>
          ) : null}
          {isJudge && !claim.voted.includes(account.address) ? (
            <>
              <button disabled={busy} onClick={() => onAct({ type: "vote", right: true })}>
                The answer is right
              </button>
              <button disabled={busy} onClick={() => onAct({ type: "vote", right: false })}>
                The challenge is right
              </button>
            </>
          ) : null}
          <CopyLink />
        </div>

        <details>
          <summary>Use this answer in a contract</summary>
          <p>
            One call returns the question together with its answer, so a contract can check that it
            got the answer to the question it asked.
          </p>
          <pre tabIndex={0}>
            <code>{`let claim = tholos.get_answer(&${claim.id});
assert!(claim.question == my_question);
let happened: Option<bool> = claim.answer; // None until final`}</code>
          </pre>
        </details>
        <details>
          <summary>Technical details</summary>
          <dl>
            <dt>Question number</dt>
            <dd>{claim.id}</dd>
            <dt>Posted</dt>
            <dd>{formatTime(claim.askedAt)}</dd>
            <dt>Challenges closed</dt>
            <dd>{formatTime(claim.endsAt)}</dd>
            <dt>Answered by</dt>
            <dd className="mono">{claim.asserter}</dd>
            {claim.challenger ? (
              <>
                <dt>Challenged by</dt>
                <dd className="mono">{claim.challenger}</dd>
              </>
            ) : null}
            <dt>Contract</dt>
            <dd className="mono">{CONTRACT_ID}</dd>
          </dl>
          <p>
            This page reads the Stellar ledger directly. You can{" "}
            <a
              href={`https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              compare it with an independent record
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            .
          </p>
        </details>
      </div>
    </article>
  );
}

function CopyLink() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      onClick={() => {
        navigator.clipboard.writeText(location.href).then(
          () => setState("copied"),
          () => setState("failed"),
        );
      }}
    >
      <span aria-live="polite">
        {state === "idle" ? "Copy link" : state === "copied" ? "Link copied" : "Copy the address bar"}
      </span>
    </button>
  );
}
