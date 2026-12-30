/** What a claim means to a reader. Pure, so the wording is tested without a
 * network. Amounts stay bigint until they are printed. */

export interface Claim {
  id: number;
  question: string;
  source: string;
  /** The asserter's answer, not necessarily the final one. */
  claimed: boolean;
  final: boolean | null;
  status: "Pending" | "Disputed" | "Resolved";
  asserter: string;
  challenger: string | null;
  bond: bigint;
  askedAt: number;
  endsAt: number;
  judges: string[];
  voted: string[];
  votesFor: number;
  votesAgainst: number;
}

export type Phase = "open" | "ready" | "disputed" | "final" | "void";

export function phaseOf(claim: Claim, now: number): Phase {
  if (claim.status === "Disputed") return "disputed";
  if (claim.status === "Resolved") return claim.final === null ? "void" : "final";
  // The contract accepts a challenge up to and including the last second.
  return now <= claim.endsAt ? "open" : "ready";
}

/** The answer to print: the final one, or the one still being tested. */
export function answerOf(claim: Claim): "Yes" | "No" {
  return (claim.final ?? claim.claimed) ? "Yes" : "No";
}

/** How far through the challenge window a claim is, from 0 to 1. */
export function elapsed(claim: Claim, now: number): number {
  if (claim.status !== "Pending") return 1;
  const window = claim.endsAt - claim.askedAt;
  return window <= 0 ? 1 : Math.min(1, Math.max(0, (now - claim.askedAt) / window));
}

export const PHASE_LABEL: Record<Phase, string> = {
  open: "Open to challenge",
  ready: "Ready to be made final",
  disputed: "Challenged, judges deciding",
  final: "Final answer",
  void: "No answer",
};

export function majority(judges: number): number {
  return Math.floor(judges / 2) + 1;
}

/** One or two sentences that say where the claim stands and why. */
export function explain(claim: Claim, now: number): string {
  const stake = formatXlm(claim.bond);
  const said = claim.claimed ? "yes" : "no";
  const asserter = shortAddress(claim.asserter);
  const challenger = claim.challenger ? shortAddress(claim.challenger) : "";

  switch (phaseOf(claim, now)) {
    case "open":
      return `${asserter} says ${said} and staked ${stake} on it. If nobody challenges that by ${formatTime(claim.endsAt)}, it becomes the final answer.`;
    case "ready":
      return `${asserter} says ${said}, and nobody challenged it in time. Anyone can now make it final.`;
    case "disputed": {
      const needed = majority(claim.judges.length);
      return `${asserter} says ${said}. ${challenger} staked ${stake} against it. ${needed} of ${claim.judges.length} judges have to agree on who is right, and the winner takes both stakes.`;
    }
    case "void":
      return `${asserter} said ${said} and ${challenger} challenged it, but the judges did not decide in time. Both stakes were returned.`;
    case "final":
      if (!claim.challenger) {
        return `${asserter} said ${said} and staked ${stake} on it. Nobody challenged it, so it is final.`;
      }
      return claim.final === claim.claimed
        ? `${challenger} challenged this answer. The judges sided with ${asserter}, ${claim.votesFor} to ${claim.votesAgainst}.`
        : `${asserter} said ${said}. ${challenger} challenged it, and the judges agreed with the challenge, ${claim.votesAgainst} to ${claim.votesFor}.`;
  }
}

/** Stroops to XLM, exactly: "5 XLM", "0.05 XLM". */
export function formatXlm(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const part = (stroops % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${whole}${part ? `.${part}` : ""} XLM`;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export function formatTime(seconds: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(seconds * 1000));
}

/** "9:05 left", "3 h 10 min left", "2 days left". */
export function formatLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left`;
  if (s < 172_800) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min left`;
  return `${Math.floor(s / 86_400)} days left`;
}

export function formatDuration(seconds: number): string {
  const [n, unit] =
    seconds % 86_400 === 0
      ? [seconds / 86_400, "day"]
      : seconds % 3600 === 0
        ? [seconds / 3600, "hour"]
        : [Math.round(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** Anyone can write a source, so only plain web links become clickable, and
 * they show the site they lead to. */
export function sourceLink(source: string): { href: string; site: string } | null {
  try {
    const url = new URL(source);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return { href: url.href, site: url.hostname };
  } catch {
    return null;
  }
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
