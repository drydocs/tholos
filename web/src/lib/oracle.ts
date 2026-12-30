import { answer, type Draft, type Reply } from "tholos-agent/checks";
import { ORACLE_URL } from "./config";

export interface Example {
  text: string;
  /** The check, written by hand, so trying it needs no AI model. */
  draft: () => Draft;
}

/** Yesterday, by the clock in UTC. */
function yesterday(): string {
  return new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
}

export const EXAMPLES: Example[] = [
  {
    text: "Did it rain in Lagos yesterday?",
    draft: () => ({
      kind: "weather",
      place: { name: "Lagos", country: "Nigeria" },
      date: yesterday(),
      measure: "rain",
      compare: "gte",
      value: 0.1,
    }),
  },
  {
    text: "Did Arsenal win their last league match?",
    draft: () => ({
      kind: "football",
      league: "eng.1",
      team: "Arsenal",
      opponent: null,
      date: null,
      outcome: "win",
      atLeast: null,
    }),
  },
  {
    text: "Was there a magnitude 6 earthquake yesterday?",
    draft: () => ({ kind: "earthquake", date: yesterday(), magnitude: 6, near: null }),
  },
];

export function answerExample(example: Example): Promise<Reply> {
  return answer(example.draft());
}

/** Without a key, asks our own web API, which allows a few questions a day. */
async function answerFree(question: string): Promise<Reply> {
  let response: Response;
  let body: Reply | { status: "error"; message: string };
  try {
    response = await fetch(ORACLE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(90_000),
    });
    body = await response.json();
  } catch {
    throw new Error("Tholos could not be reached. Try again, or use your own Claude API key.");
  }
  if (body.status === "error") throw new Error(body.message);
  return body;
}

/** The Claude client is loaded only when someone brings a key. */
export async function answerQuestion(question: string, apiKey: string): Promise<Reply> {
  if (!apiKey) return answerFree(question);
  const { createOracle } = await import("tholos-agent/oracle");
  return createOracle({ apiKey, browser: true }).ask(question);
}
