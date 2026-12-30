/** An exact, repeatable check. It holds ids rather than names, so it means the
 * same thing to everyone who runs it. */
export type Check = WeatherCheck | FootballCheck | EarthquakeCheck | ExchangeCheck;

export type Compare = "gte" | "lte";
export type Measure = "rain" | "snow" | "high" | "low" | "wind";

export interface WeatherCheck {
  kind: "weather";
  /** GeoNames id, as Open-Meteo's place search returns it. */
  placeId: number;
  date: string;
  measure: Measure;
  compare: Compare;
  value: number;
}

export type FootballOutcome =
  | { type: "win"; teamId: number }
  | { type: "draw" }
  | { type: "goals"; atLeast: number }
  | { type: "teamGoals"; teamId: number; atLeast: number };

export interface FootballCheck {
  kind: "football";
  league: string;
  matchId: number;
  outcome: FootballOutcome;
}

export interface EarthquakeCheck {
  kind: "earthquake";
  date: string;
  magnitude: number;
  near: { placeId: number; km: number } | null;
}

export interface ExchangeCheck {
  kind: "exchange";
  date: string;
  base: string;
  quote: string;
  compare: Compare;
  value: number;
}

export interface PlaceName {
  name: string;
  country: string | null;
}

export interface FootballDraft {
  kind: "football";
  league: string;
  /** The team the question is about, or either team for a draw or a total. */
  team: string;
  opponent: string | null;
  /** Null means the most recent match. */
  date: string | null;
  outcome: FootballOutcome["type"];
  atLeast: number | null;
}

/** A check in the asker's words: names that still need looking up. */
export type Draft =
  | (Omit<WeatherCheck, "placeId"> & { place: PlaceName })
  | FootballDraft
  | (Omit<EarthquakeCheck, "near"> & { near: { place: PlaceName; km: number } | null })
  | ExchangeCheck;

/** What a source says right now. */
export type Finding =
  | { state: "yes" | "no"; found: string }
  /** The event is not over, or the source has not published it yet. */
  | { state: "wait"; why: string; after: number }
  /** The source will never settle this, for example a cancelled match. */
  | { state: "none"; why: string };

export interface Report {
  check: Check;
  /** The exact wording that goes on the ledger, written by code. */
  question: string;
  /** The address of the data, with the check after the `#`. */
  source: string;
  site: string;
  finding: Finding;
}

/** What one source returns. `run` adds the check to it. */
export type SourceReport = Omit<Report, "check" | "source"> & { url: string };

/** The question can't be checked as asked. The message says what to change. */
export class NeedsDetail extends Error {
  override name = "NeedsDetail";
}

/** The source failed. The same question may work later. */
export class SourceUnavailable extends Error {
  override name = "SourceUnavailable";
}

export interface Env {
  fetch: typeof fetch;
  /** Unix seconds. */
  now: number;
}

export function defaultEnv(): Env {
  return { fetch: globalThis.fetch.bind(globalThis), now: Math.floor(Date.now() / 1000) };
}
