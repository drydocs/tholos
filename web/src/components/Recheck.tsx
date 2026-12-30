import { useState } from "react";
import { decodeCheck, recheck, type Recheck as Outcome } from "tholos-agent/checks";
import type { Claim } from "../lib/claims";
import { explainError } from "../lib/errors";

/** Whether a source carries a check that this page can repeat. */
function repeatable(source: string): boolean {
  return decodeCheck(source.slice(source.indexOf("#") + 1)) !== null;
}

/** Repeats the check behind an answer, in the visitor's own browser. */
export function Recheck({ claim }: { claim: Claim }) {
  const [state, setState] = useState<"idle" | "busy" | Outcome | { error: string }>("idle");
  if (!repeatable(claim.source)) return null;

  async function check() {
    setState("busy");
    try {
      setState(await recheck({ ...claim, answer: claim.claimed }));
    } catch (error) {
      setState({ error: explainError(error) });
    }
  }

  return (
    <div className="recheck">
      <button disabled={state === "busy"} onClick={() => void check()}>
        {state === "busy" ? "Checking…" : "Check this answer now"}
      </button>
      <p aria-live="polite">
        {typeof state === "string" ? null : "error" in state ? (
          <span className="error">{state.error}</span>
        ) : (
          <Verdict outcome={state} claimed={claim.claimed} />
        )}
      </p>
    </div>
  );
}

function Verdict({ outcome, claimed }: { outcome: Outcome; claimed: boolean }) {
  if (outcome.status === "unknown") {
    return (
      <strong className="error">
        The question does not match the check behind it, so don't trust this one without looking.
      </strong>
    );
  }
  const { finding } = outcome.report;
  if (!("found" in finding)) return <>{finding.why}</>;
  const said = claimed ? "yes" : "no";
  return (
    <>
      {finding.found}{" "}
      <strong className={outcome.status === "agrees" ? undefined : "error"}>
        {outcome.status === "agrees"
          ? `The posted answer, ${said}, is right.`
          : `The posted answer, ${said}, is wrong.`}
      </strong>
    </>
  );
}
