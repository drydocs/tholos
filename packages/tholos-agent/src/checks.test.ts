import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeCheck,
  encodeCheck,
  NeedsDetail,
  recheck,
  run,
  settle,
  SourceUnavailable,
  type Check,
  type Draft,
  type Env,
  type FootballDraft,
} from "./checks.js";
import { endOfDay, isDate } from "./dates.js";

const LAGOS = {
  id: 2332459,
  name: "Lagos",
  latitude: 6.45407,
  longitude: 3.39467,
  timezone: "Africa/Lagos",
  population: 15388000,
  country: "Nigeria",
  country_code: "NG",
  admin1: "Lagos",
};
const at = (iso: string) => Date.parse(iso) / 1000;
const NOW = at("2026-12-30T12:00:00Z");

/** Answers each address by the first entry whose key it contains. */
function env(pages: Record<string, unknown>, now = NOW): Env & { asked: string[] } {
  const asked: string[] = [];
  const answer = (input: unknown) => {
    const url = String(input);
    asked.push(url);
    const page = Object.entries(pages).find(([part]) => url.includes(part))?.[1];
    if (page === undefined) throw new Error(`Unexpected request: ${url}`);
    return Promise.resolve(page instanceof Response ? page : Response.json(page));
  };
  return { fetch: answer as typeof fetch, now, asked };
}

const rainOn = (mm: number | null, date = "2026-12-29") => ({
  "geocoding-api.open-meteo.com/v1/get?id=2332459": LAGOS,
  "api.open-meteo.com/v1/forecast": { daily: { time: [date], rain_sum: [mm] } },
});
const RAIN: Check = {
  kind: "weather",
  placeId: 2332459,
  date: "2026-12-29",
  measure: "rain",
  compare: "gte",
  value: 0.1,
};

function side(homeAway: string, id: string, displayName: string, score: string, winner = false) {
  return { homeAway, winner, score, team: { id, displayName } };
}
function match(id: string, date: string, home: string, away: string, status = "STATUS_FULL_TIME") {
  const [homeId = "", homeName = "", homeScore = ""] = home.split("|");
  const [awayId = "", awayName = "", awayScore = ""] = away.split("|");
  const state = status === "STATUS_SCHEDULED" ? "pre" : "post";
  return {
    id,
    date,
    competitions: [
      {
        date,
        status: { type: { name: status, state } },
        competitors: [
          side("home", homeId, homeName, homeScore, Number(homeScore) > Number(awayScore)),
          side("away", awayId, awayName, awayScore, Number(awayScore) > Number(homeScore)),
        ],
      },
    ],
  };
}
const CHELSEA = match("11", "2026-12-27T14:00Z", "388|Coventry City|1", "363|Chelsea|3");
const UNITED = match("12", "2026-12-27T16:30Z", "360|Manchester United|2", "393|Nottingham Forest|0");
const CITY = match("13", "2026-12-27T19:00Z", "382|Manchester City|0", "359|Arsenal|0");
const football = (outcome: Extract<Check, { kind: "football" }>["outcome"], matchId = 11): Check => ({
  kind: "football",
  league: "eng.1",
  matchId,
  outcome,
});
const draft = (over: Partial<FootballDraft>): FootballDraft => ({
  kind: "football",
  league: "eng.1",
  team: "Chelsea",
  opponent: null,
  date: null,
  outcome: "win",
  atLeast: null,
  ...over,
});

test("every kind of check survives being written down and read back", () => {
  const checks: Check[] = [
    RAIN,
    { ...RAIN, measure: "low", compare: "lte", value: -10.5 },
    football({ type: "win", teamId: 363 }),
    football({ type: "draw" }),
    football({ type: "goals", atLeast: 3 }),
    football({ type: "teamGoals", teamId: 363, atLeast: 2 }),
    { kind: "earthquake", date: "2026-12-28", magnitude: 5, near: null },
    { kind: "earthquake", date: "2026-12-28", magnitude: 4.5, near: { placeId: 1, km: 300 } },
    { kind: "exchange", date: "2026-12-28", base: "USD", quote: "EUR", compare: "gte", value: 0.93 },
  ];
  for (const check of checks) assert.deepEqual(decodeCheck(encodeCheck(check)), check);
});

test("text that this package would not write is not a check", () => {
  const good = encodeCheck(RAIN);
  const bad = [
    "",
    "weather",
    `${good}/extra`,
    good.replace("0.1", "0.10"),
    good.replace("0.1", "1e-1"),
    good.replace("0.1", "NaN"),
    good.replace("2026-12-29", "2026-02-30"),
    good.replace("rain", "constructor"),
    "football/toString/11/draw",
    "football/eng.1/11/win",
    "football/eng.1/11/goals/0",
    "exchange/2026-12-28/USD/USD/gte/1",
    "exchange/2026-12-28/USD/EUR&x=1/gte/1",
    "earthquake/2026-12-28/5/184745",
  ];
  for (const text of bad) assert.equal(decodeCheck(text), null, text);
});

test("rain is a yes or no with the limit in the question", async () => {
  const wet = await run(RAIN, env(rainOn(0.4)));
  assert.equal(
    wet.question,
    "Did it rain in Lagos, Nigeria on 29 December 2026 (0.1 mm or more, according to Open-Meteo)?",
  );
  assert.deepEqual(wet.finding, { state: "yes", found: "Open-Meteo gives the total rainfall as 0.4 mm." });
  assert.equal((await run(RAIN, env(rainOn(0)))).finding.state, "no");
});

test("a day is over when it is over in that place, not in UTC", async () => {
  // Lagos is an hour ahead of UTC all year.
  const before = env(rainOn(0.4), at("2026-12-29T22:59:00Z"));
  assert.deepEqual((await run(RAIN, before)).finding, {
    state: "wait",
    why: "29 December 2026 is not over in Lagos yet.",
    after: at("2026-12-29T23:00:00Z"),
  });
  assert.equal(before.asked.filter((u) => u.includes("forecast")).length, 0);
  assert.equal((await run(RAIN, env(rainOn(0.4), at("2026-12-29T23:00:00Z")))).finding.state, "yes");
  assert.equal(endOfDay("2026-12-29", "Pacific/Kiritimati"), at("2026-12-29T10:00:00Z"));
  assert.equal(endOfDay("2026-12-29", "Etc/GMT+12"), at("2026-12-30T12:00:00Z"));
});

test("a forecast is never used as an answer, nor is a missing value", async () => {
  await assert.rejects(run(RAIN, env(rainOn(null))), SourceUnavailable);
  await assert.rejects(run(RAIN, env(rainOn(0.4, "2026-12-28"))), SourceUnavailable);
  const old = await run({ ...RAIN, date: "2026-05-01" }, env(rainOn(1)));
  assert.equal(old.finding.state, "none");
});

test("a source that fails is reported as a failure, not as a no", async () => {
  const down = env({ ...rainOn(1), "api.open-meteo.com/v1/forecast": undefined });
  await assert.rejects(run(RAIN, down), SourceUnavailable);
  const broken = env({
    "geocoding-api": LAGOS,
    "/v1/forecast": new Response("busy", { status: 503 }),
  });
  await assert.rejects(run(RAIN, broken), /error \(503\)/);
});

test("football results", async () => {
  const pages = { "summary?event=11": { header: CHELSEA }, "summary?event=13": { header: CITY } };
  const state = async (check: Check) => (await run(check, env(pages))).finding.state;
  assert.equal(await state(football({ type: "win", teamId: 363 })), "yes");
  assert.equal(await state(football({ type: "win", teamId: 388 })), "no");
  assert.equal(await state(football({ type: "draw" })), "no");
  assert.equal(await state(football({ type: "draw" }, 13)), "yes");
  assert.equal(await state(football({ type: "win", teamId: 359 }, 13)), "no");
  assert.equal(await state(football({ type: "goals", atLeast: 4 })), "yes");
  assert.equal(await state(football({ type: "goals", atLeast: 5 })), "no");
  assert.equal(await state(football({ type: "teamGoals", teamId: 388, atLeast: 2 })), "no");
  const { question } = await run(football({ type: "win", teamId: 363 }), env(pages));
  assert.equal(
    question,
    "Did Chelsea beat Coventry City (Premier League, 27 December 2026, according to ESPN)?",
  );
  await assert.rejects(run(football({ type: "win", teamId: 999 }), env(pages)), NeedsDetail);
});

test("a match that is not finished has no answer yet, or ever", async () => {
  const later = match("11", "2027-01-02T15:00Z", "388|Coventry City|0", "363|Chelsea|0", "STATUS_SCHEDULED");
  const waiting = await run(football({ type: "draw" }), env({ summary: { header: later } }));
  assert.equal(waiting.finding.state, "wait");
  const off = match("11", "2026-12-27T14:00Z", "388|Coventry City|0", "363|Chelsea|0", "STATUS_POSTPONED");
  const never = await run(football({ type: "draw" }), env({ summary: { header: off } }));
  assert.equal(never.finding.state, "none");
});

test("finds the match from ordinary names", async () => {
  const pages = { scoreboard: { events: [CHELSEA, UNITED, CITY] } };
  const find = (over: Partial<FootballDraft>) => settle(draft(over), env(pages));
  assert.deepEqual(await find({ opponent: "Coventry" }), football({ type: "win", teamId: 363 }));
  assert.deepEqual(await find({ team: "arsenal fc", outcome: "draw" }), football({ type: "draw" }, 13));
  await assert.rejects(find({ team: "Manchester" }), /More than one team/);
  await assert.rejects(find({ opponent: "Arsenal" }), /can't find/);
  await assert.rejects(find({ date: "2026-12-20" }), /can't find/);
  await assert.rejects(find({ outcome: "goals" }), /How many goals/);
});

test("the last match is the last one that ended, unless an opponent is named", async () => {
  const live = match("14", "2026-12-30T11:00Z", "363|Chelsea|1", "370|Fulham|0", "STATUS_FIRST_HALF");
  const find = (events: unknown[], over: Partial<FootballDraft>) =>
    settle(draft(over), env({ scoreboard: { events } }));
  assert.deepEqual(await find([CHELSEA, live], {}), football({ type: "win", teamId: 363 }));
  assert.deepEqual(await find([CHELSEA, live], { opponent: "Fulham" }), football({ type: "win", teamId: 363 }, 14));
  assert.deepEqual(await find([live], {}), football({ type: "win", teamId: 363 }, 14));
});

test("asks which place when two are about as big", async () => {
  const place = (id: number, admin1: string, population: number) => ({
    ...LAGOS, id, name: "Springfield", admin1, population, country: "United States", country_code: "US",
  });
  const pages = { "v1/search": { results: [place(1, "Missouri", 169000), place(2, "Illinois", 114000)] } };
  const rain = (country: string | null): Draft => ({
    kind: "weather",
    place: { name: "Springfield", country },
    date: "2026-12-29",
    measure: "rain",
    compare: "gte",
    value: 0.1,
  });
  await assert.rejects(settle(rain(null), env(pages)), /Springfield, Missouri.* or Springfield, Illinois/);
  assert.equal(((await settle(rain("Illinois"), env(pages))) as { placeId: number }).placeId, 2);
  await assert.rejects(settle(rain("France"), env(pages)), /can't find a place/);
});

test("exchange rates: a day without a rate is not answered with another day's", async () => {
  const check: Check = {
    kind: "exchange", date: "2026-12-27", base: "USD", quote: "EUR", compare: "gte", value: 0.9,
  };
  const page = { frankfurter: { date: "2026-12-24", rates: { EUR: 0.93 } } };
  assert.equal((await run(check, env(page))).finding.state, "none");
  const day = { frankfurter: { date: "2026-12-27", rates: { EUR: 0.93 } } };
  assert.equal((await run(check, env(day))).finding.state, "yes");
});

test("earthquakes: an empty list is a no", async () => {
  const check: Check = { kind: "earthquake", date: "2026-12-28", magnitude: 5, near: null };
  assert.equal((await run(check, env({ usgs: { features: [] } }))).finding.state, "no");
  const one = { features: [{ properties: { mag: 5.3, place: "El Salvador" } }] };
  assert.equal((await run(check, env({ usgs: one }))).finding.state, "yes");
});

test("repeats the check behind a posted answer", async () => {
  const { question, source } = await run(RAIN, env(rainOn(0.4)));
  const again = (claim: object, mm = 0.4) =>
    recheck({ question, source, answer: true, ...claim }, env(rainOn(mm)));
  assert.equal((await again({})).status, "agrees");
  assert.equal((await again({ answer: false })).status, "contradicts");
  assert.equal((await again({}, 0)).status, "contradicts");
  assert.equal((await again({ source: "I looked outside" })).status, "unknown");
});

test("a question that says something other than its check is never vouched for", async () => {
  const { question, source } = await run(RAIN, env(rainOn(0.4)));
  const swapped = [
    { question: question.replace("Lagos, Nigeria", "London, United Kingdom"), source },
    { question: question.replace("Did it rain", "Did it not rain"), source },
    { question, source: source.replace("api.open-meteo.com", "evil.example") },
    { question, source: source.replace("latitude=6.45", "latitude=51.5") },
  ];
  for (const claim of swapped) {
    const pages = env(rainOn(0.4));
    assert.equal((await recheck({ ...claim, answer: true }, pages)).status, "unknown");
    assert.ok(pages.asked.every((url) => new URL(url).hostname.endsWith("open-meteo.com")));
  }
});

test("only real days count as dates", () => {
  assert.ok(isDate("2028-02-29"));
  for (const text of ["2026-02-29", "2026-13-01", "2026-1-1", "yesterday"]) assert.ok(!isDate(text));
});
