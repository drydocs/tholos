import { addDays, daysApart, longDate } from "../dates.js";
import { getJson } from "../http.js";
import {
  NeedsDetail,
  SourceUnavailable,
  type Env,
  type FootballCheck,
  type FootballDraft,
  type SourceReport,
} from "../types.js";
import { plain } from "./places.js";

const SITE = "ESPN";
const API = "https://site.api.espn.com/apis/site/v2/sports/soccer";

/** The competitions a question can be about, by ESPN's own code. */
export const LEAGUES: Record<string, string> = {
  "eng.1": "Premier League",
  "eng.2": "Championship",
  "eng.fa": "FA Cup",
  "esp.1": "La Liga",
  "ger.1": "Bundesliga",
  "ita.1": "Serie A",
  "fra.1": "Ligue 1",
  "uefa.champions": "Champions League",
  "caf.nations": "Africa Cup of Nations",
  "usa.1": "MLS",
};

/** Only these mean the match was played to the end. */
const FINISHED = new Set([
  "STATUS_FULL_TIME",
  "STATUS_FINAL",
  "STATUS_FINAL_AET",
  "STATUS_FINAL_PEN",
]);

/** Kick-off to final whistle, with half-time, extra time and penalties. */
const MATCH_SECONDS = 3 * 3600;

interface Side {
  homeAway: "home" | "away";
  winner?: boolean;
  score?: string;
  team: { id: string; displayName: string; shortDisplayName?: string; abbreviation?: string };
}
interface Competition {
  date: string;
  competitors: Side[];
  status: { type: { name: string; state: string } };
}
interface Match {
  id: string;
  date: string;
  competitions: Competition[];
}

export async function runFootball(env: Env, check: FootballCheck): Promise<SourceReport> {
  const url = `${API}/${check.league}/summary?event=${check.matchId}`;
  const { header } = await getJson<{ header?: { id: string; competitions: Competition[] } }>(
    env,
    url,
    SITE,
  );
  const match = header?.competitions[0];
  const home = match?.competitors.find((c) => c.homeAway === "home");
  const away = match?.competitors.find((c) => c.homeAway === "away");
  if (!match || !home || !away || header?.id !== String(check.matchId)) {
    throw new SourceUnavailable(`${SITE} has no details for that match.`);
  }

  const { outcome } = check;
  const side =
    "teamId" in outcome ? [home, away].find((s) => s.team.id === String(outcome.teamId)) : undefined;
  if ("teamId" in outcome && !side) throw new NeedsDetail("That team did not play in that match.");
  const team = side?.team.displayName;
  const game = `${home.team.displayName} v ${away.team.displayName}`;
  const goals = (n: number) => `${n} goal${n === 1 ? "" : "s"}`;
  const asked =
    outcome.type === "win"
      ? `Did ${team} beat ${(side === home ? away : home).team.displayName}`
      : outcome.type === "draw"
        ? `Did ${game} end in a draw`
        : outcome.type === "goals"
          ? `Were there at least ${goals(outcome.atLeast)} in ${game}`
          : `Did ${team} score at least ${goals(outcome.atLeast)} in ${game}`;
  const day = longDate(match.date.slice(0, 10));
  const question = `${asked} (${LEAGUES[check.league]}, ${day}, according to ${SITE})?`;
  const base = { question, url, site: SITE };

  const { name, state } = match.status.type;
  if (state === "pre" || state === "in") {
    const why =
      state === "pre" ? "The match has not been played yet." : "The match is still being played.";
    const after = Math.max(env.now + 300, Date.parse(match.date) / 1000 + MATCH_SECONDS);
    return { ...base, finding: { state: "wait", why, after } };
  }
  if (!FINISHED.has(name)) {
    const why = `${SITE} does not list this match as finished. It may have been postponed or abandoned.`;
    return { ...base, finding: { state: "none", why } };
  }

  const homeGoals = score(home);
  const awayGoals = score(away);
  const yes =
    outcome.type === "win"
      ? side?.winner === true
      : outcome.type === "draw"
        ? homeGoals === awayGoals && !home.winner && !away.winner
        : outcome.type === "goals"
          ? homeGoals + awayGoals >= outcome.atLeast
          : side !== undefined && score(side) >= outcome.atLeast;
  const found =
    `${SITE} has the final score as ` +
    `${home.team.displayName} ${homeGoals}, ${away.team.displayName} ${awayGoals}.`;
  return { ...base, finding: { state: yes ? "yes" : "no", found } };
}

function score(side: Side): number {
  if (!side.score || !/^\d+$/.test(side.score)) {
    throw new SourceUnavailable(`${SITE} has no final score for that match yet.`);
  }
  return Number(side.score);
}

/** Team names without the letters people leave out: "Arsenal FC" is "arsenal". */
function teamWords(name: string | undefined): string {
  return plain(name)
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(fc|cf|afc|sc|ac)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 2 for the exact name, 1 for part of it, 0 for a different team. */
function similarity({ team }: Side, wanted: string): number {
  const want = teamWords(wanted);
  if (!want) return 0;
  const full = teamWords(team.displayName);
  if ([full, teamWords(team.shortDisplayName), teamWords(team.abbreviation)].includes(want)) return 2;
  const words = new Set(full.split(" "));
  return want.split(" ").every((w) => words.has(w)) ? 1 : 0;
}

/** Finds the match a draft is about. */
export async function findMatch(
  env: Env,
  draft: FootballDraft,
): Promise<{ matchId: number; teamId: number }> {
  const { date } = draft;
  const today = new Date(env.now * 1000).toISOString().slice(0, 10);
  // A late kick-off falls on the next day in another time zone.
  const days = date ? [addDays(date, -1), addDays(date, 1)] : [addDays(today, -28), today];
  const months = [...new Set(days.map((d) => d.slice(0, 7).replace("-", "")))];
  const lists = await Promise.all(
    months.map((month) =>
      getJson<{ events?: Match[] }>(
        env,
        `${API}/${draft.league}/scoreboard?dates=${month}&limit=500`,
        SITE,
      ),
    ),
  );
  const found = lists
    .flatMap((list) => list.events ?? [])
    .filter((match) =>
      date ? daysApart(match.date.slice(0, 10), date) <= 1 : Date.parse(match.date) / 1000 <= env.now,
    )
    .flatMap((match) => {
      const sides = match.competitions[0]?.competitors ?? [];
      return sides.flatMap((side) => {
        const likeness = similarity(side, draft.team);
        const other = sides.find((s) => s !== side);
        if (!likeness || !other) return [];
        if (draft.opponent && !similarity(other, draft.opponent)) return [];
        return [{ match, teamId: Number(side.team.id), likeness }];
      });
    });
  const best = Math.max(0, ...found.map((f) => f.likeness));
  // "Their last match" is the last one that ended, not one being played now.
  // With an opponent named, it is the latest meeting, over or not.
  const over = ({ match }: { match: Match }) =>
    !draft.opponent && FINISHED.has(match.competitions[0]?.status.type.name ?? "") ? 1 : 0;
  const candidates = found
    .filter((f) => f.likeness === best)
    .sort((a, b) =>
      date
        ? daysApart(a.match.date.slice(0, 10), date) - daysApart(b.match.date.slice(0, 10), date)
        : over(b) - over(a) || b.match.date.localeCompare(a.match.date),
    );
  const [pick] = candidates;
  if (!pick) {
    const versus = draft.opponent ? ` against ${draft.opponent}` : "";
    const when = date ? ` around ${longDate(date)}` : " in the last month";
    throw new NeedsDetail(
      `I can't find a ${LEAGUES[draft.league]} match for ${draft.team}${versus}${when}. Which match do you mean?`,
    );
  }
  if (candidates.some((c) => c.teamId !== pick.teamId)) {
    throw new NeedsDetail(`More than one team fits "${draft.team}". Use the full name.`);
  }
  return { matchId: Number(pick.match.id), teamId: pick.teamId };
}
