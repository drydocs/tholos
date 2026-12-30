import { answerOf, elapsed, type Claim, type Phase } from "../lib/claims";

const COLUMNS = 36;

/** A tholos seen from above: a ring of columns around one answer. Columns fill
 * as the time to challenge runs out, and the ring closes when the answer is
 * final. Decorative; the same facts are always in the text beside it. */
export function Ring({ claim, phase, now }: { claim: Claim; phase: Phase; now: number }) {
  const filled = Math.round(elapsed(claim, now) * COLUMNS);
  return (
    <div className="ring" data-phase={phase} aria-hidden="true">
      <svg viewBox="0 0 200 200">
        {Array.from({ length: COLUMNS }, (_, i) => (
          <rect
            key={i}
            x="97.5"
            y="6"
            width="5"
            height="22"
            rx="2.5"
            transform={`rotate(${(i * 360) / COLUMNS} 100 100)`}
            data-filled={i < filled}
          />
        ))}
      </svg>
      <span>{phase === "void" ? "–" : answerOf(claim)}</span>
    </div>
  );
}
