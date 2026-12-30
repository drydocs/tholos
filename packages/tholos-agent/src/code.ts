import { isDate } from "./dates.js";
import { LEAGUES } from "./sources/football.js";
import type { Check, Compare, FootballOutcome, Measure } from "./types.js";

/** A check as a short piece of text. It goes after the `#` of the source
 * address on the ledger, so anyone can read it back and run it again. */
export function encodeCheck(check: Check): string {
  switch (check.kind) {
    case "weather":
      return [
        "weather",
        check.placeId,
        check.date,
        check.measure,
        check.compare,
        check.value,
      ].join("/");
    case "football":
      return ["football", check.league, check.matchId, ...encodeOutcome(check.outcome)].join("/");
    case "earthquake": {
      const near = check.near ? [check.near.placeId, check.near.km] : [];
      return ["earthquake", check.date, check.magnitude, ...near].join("/");
    }
    case "exchange":
      return ["exchange", check.date, check.base, check.quote, check.compare, check.value].join("/");
  }
}

function encodeOutcome(outcome: FootballOutcome): (string | number)[] {
  switch (outcome.type) {
    case "win":
      return ["win", outcome.teamId];
    case "draw":
      return ["draw"];
    case "goals":
      return ["goals", outcome.atLeast];
    case "teamGoals":
      return ["teamGoals", outcome.teamId, outcome.atLeast];
  }
}

const MAX_ID = 1e12;
const COMPARE: readonly Compare[] = ["gte", "lte"];
const MEASURE: readonly Measure[] = ["rain", "snow", "high", "low", "wind"];
const OUTCOME: readonly FootballOutcome["type"][] = ["win", "draw", "goals", "teamGoals"];

class Malformed extends Error {}

function number(text: string | undefined, min: number, max: number): number {
  const value = Number(text);
  // Plain decimals only, with at most four places.
  if (!text || !/^-?\d+(\.\d{1,4})?$/.test(text) || value < min || value > max) {
    throw new Malformed();
  }
  return value;
}
function whole(text: string | undefined, min: number, max: number): number {
  const value = number(text, min, max);
  if (!Number.isInteger(value)) throw new Malformed();
  return value;
}
function oneOf<T extends string>(text: string | undefined, options: readonly T[]): T {
  const option = options.find((o) => o === text);
  if (option === undefined) throw new Malformed();
  return option;
}
function date(text: string | undefined): string {
  if (!text || !isDate(text)) throw new Malformed();
  return text;
}
function currency(text: string | undefined): string {
  if (!text || !/^[A-Z]{3}$/.test(text)) throw new Malformed();
  return text;
}

function parseOutcome([type, a, b]: string[]): FootballOutcome {
  switch (oneOf(type, OUTCOME)) {
    case "win":
      return { type: "win", teamId: whole(a, 1, MAX_ID) };
    case "draw":
      return { type: "draw" };
    case "goals":
      return { type: "goals", atLeast: whole(a, 1, 30) };
    case "teamGoals":
      return { type: "teamGoals", teamId: whole(a, 1, MAX_ID), atLeast: whole(b, 1, 30) };
  }
}

function parse([kind, ...rest]: string[]): Check {
  const [a, b, c, d, e] = rest;
  switch (kind) {
    case "weather":
      return {
        kind,
        placeId: whole(a, 1, MAX_ID),
        date: date(b),
        measure: oneOf(c, MEASURE),
        compare: oneOf(d, COMPARE),
        value: number(e, -100, 5000),
      };
    case "football":
      return {
        kind,
        league: oneOf(a, Object.keys(LEAGUES)),
        matchId: whole(b, 1, MAX_ID),
        outcome: parseOutcome(rest.slice(2)),
      };
    case "earthquake":
      return {
        kind,
        date: date(a),
        magnitude: number(b, 2.5, 10),
        near: c === undefined ? null : { placeId: whole(c, 1, MAX_ID), km: whole(d, 1, 5000) },
      };
    case "exchange":
      if (b === c) throw new Malformed();
      return {
        kind,
        date: date(a),
        base: currency(b),
        quote: currency(c),
        compare: oneOf(d, COMPARE),
        value: number(e, 0, 1e9),
      };
    default:
      throw new Malformed();
  }
}

/** Reads a check back, or returns null for anything `encodeCheck` would not
 * have written itself, so one check has exactly one text. */
export function decodeCheck(text: string): Check | null {
  try {
    const check = parse(text.split("/"));
    return encodeCheck(check) === text ? check : null;
  } catch (error) {
    if (error instanceof Malformed) return null;
    throw error;
  }
}
