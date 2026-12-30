import { answerOf, formatLeft, PHASE_LABEL, phaseOf, type Claim } from "../lib/claims";
import { Ring } from "./Ring";

export function ClaimList({ claims, now }: { claims: Claim[]; now: number }) {
  if (claims.length === 0) {
    return <p className="muted">Nobody has asked anything yet. Yours can be the first question.</p>;
  }
  return (
    <ul className="claims">
      {claims.map((claim) => {
        const phase = phaseOf(claim, now);
        return (
          <li key={claim.id}>
            <a href={`#/${claim.id}`}>
              <Ring claim={claim} phase={phase} now={now} />
              <span className="claim-text">
                <strong dir="auto">{claim.question}</strong>
                <span className="muted">
                  <span className="sr-only">
                    {phase === "void" ? "" : `Answer so far: ${answerOf(claim)}. `}
                  </span>
                  <span className="phase" data-phase={phase}>
                    {PHASE_LABEL[phase]}
                  </span>
                  {phase === "open" ? ` · ${formatLeft(claim.endsAt - now)}` : null}
                </span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
