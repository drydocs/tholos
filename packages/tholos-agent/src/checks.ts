/** Everything that works without an AI model: run a check, or repeat the one
 * behind an answer that is already on the ledger. Safe to use in a browser. */
import { decodeCheck, encodeCheck } from "./code.js";
import { runEarthquake } from "./sources/earthquake.js";
import { runExchange } from "./sources/exchange.js";
import { findMatch, runFootball } from "./sources/football.js";
import { findPlace } from "./sources/places.js";
import { runWeather } from "./sources/weather.js";
import {
  defaultEnv,
  NeedsDetail,
  type Check,
  type Draft,
  type Env,
  type FootballDraft,
  type FootballOutcome,
  type Report,
  type SourceReport,
} from "./types.js";

export { decodeCheck, encodeCheck } from "./code.js";
export { LEAGUES } from "./sources/football.js";
export * from "./types.js";

/** The contract's own limits, in bytes. */
const MAX_QUESTION_BYTES = 280;
const MAX_SOURCE_BYTES = 200;

const bytes = (text: string) => new TextEncoder().encode(text).length;

function runSource(env: Env, check: Check): Promise<SourceReport> {
  switch (check.kind) {
    case "weather":
      return runWeather(env, check);
    case "football":
      return runFootball(env, check);
    case "earthquake":
      return runEarthquake(env, check);
    case "exchange":
      return runExchange(env, check);
  }
}

/** Asks the source, and writes the exact question its answer belongs to. */
export async function run(check: Check, env: Env = defaultEnv()): Promise<Report> {
  const code = encodeCheck(check);
  if (!decodeCheck(code)) {
    throw new NeedsDetail("That question has a number or date outside what the source covers.");
  }
  const { url, ...rest } = await runSource(env, check);
  const report: Report = { check, ...rest, source: `${url}#${code}` };
  if (bytes(report.question) > MAX_QUESTION_BYTES || bytes(report.source) > MAX_SOURCE_BYTES) {
    throw new NeedsDetail("That question is too long to store on the ledger.");
  }
  return report;
}

function outcomeOf(draft: FootballDraft, teamId: number): FootballOutcome {
  if (draft.outcome === "win") return { type: "win", teamId };
  if (draft.outcome === "draw") return { type: "draw" };
  if (!draft.atLeast) throw new NeedsDetail("How many goals do you want to ask about?");
  return draft.outcome === "goals"
    ? { type: "goals", atLeast: draft.atLeast }
    : { type: "teamGoals", teamId, atLeast: draft.atLeast };
}

/** Looks up the names in a draft and turns it into an exact check. */
export async function settle(draft: Draft, env: Env = defaultEnv()): Promise<Check> {
  switch (draft.kind) {
    case "weather": {
      const { place, ...rest } = draft;
      return { ...rest, placeId: (await findPlace(env, place)).id };
    }
    case "football": {
      const { matchId, teamId } = await findMatch(env, draft);
      return {
        kind: "football",
        league: draft.league,
        matchId,
        outcome: outcomeOf(draft, teamId),
      };
    }
    case "earthquake": {
      const { near, ...rest } = draft;
      return {
        ...rest,
        near: near ? { placeId: (await findPlace(env, near.place)).id, km: near.km } : null,
      };
    }
    case "exchange":
      return draft;
  }
}

export type Reply =
  /** `question` and `source` are what goes on the ledger with `answer`. */
  | ({ status: "answered"; answer: boolean; found: string } & Details)
  /** A good question, asked too early. Ask again after `after` (Unix seconds). */
  | ({ status: "wait"; message: string; after: number } & Details)
  /** The source will never settle it, for example a match that was abandoned. */
  | ({ status: "undecidable"; message: string } & Details)
  /** The question needs a detail, or no connected source covers it. */
  | { status: "clarify"; message: string }
  | { status: "unsupported"; message: string };

interface Details {
  question: string;
  source: string;
  site: string;
}

function toReply({ question, source, site, finding }: Report): Reply {
  const details = { question, source, site };
  switch (finding.state) {
    case "yes":
    case "no":
      return { status: "answered", answer: finding.state === "yes", found: finding.found, ...details };
    case "wait":
      return { status: "wait", message: finding.why, after: finding.after, ...details };
    case "none":
      return { status: "undecidable", message: finding.why, ...details };
  }
}

/** Settles a draft and asks its source. */
export async function answer(draft: Draft, env: Env = defaultEnv()): Promise<Reply> {
  try {
    return toReply(await run(await settle(draft, env), env));
  } catch (error) {
    if (error instanceof NeedsDetail) return { status: "clarify", message: error.message };
    throw error;
  }
}

export type Recheck =
  | { status: "agrees" | "contradicts"; report: Report }
  /** The source can't say yes or no right now. */
  | { status: "undecided"; report: Report }
  /** Written by hand, or altered, so it can't be repeated automatically. */
  | { status: "unknown" };

/** Repeats the check behind an answer on the ledger. The question and source
 * must be word for word what this package writes for that check. Otherwise the
 * text could name one city while the check looks at another. */
export async function recheck(
  claim: { question: string; source: string; answer: boolean },
  env: Env = defaultEnv(),
): Promise<Recheck> {
  const hash = claim.source.indexOf("#");
  const check = hash < 0 ? null : decodeCheck(claim.source.slice(hash + 1));
  if (!check) return { status: "unknown" };
  const report = await run(check, env);
  if (report.question !== claim.question || report.source !== claim.source) {
    return { status: "unknown" };
  }
  const { state } = report.finding;
  if (state !== "yes" && state !== "no") return { status: "undecided", report };
  return { status: (state === "yes") === claim.answer ? "agrees" : "contradicts", report };
}
