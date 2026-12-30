import { answer, type Draft, type Reply } from "tholos-agent/checks";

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

/** The Claude client is loaded only when someone brings a key. */
export async function answerQuestion(question: string, apiKey: string): Promise<Reply> {
  const { createOracle } = await import("tholos-agent/oracle");
  return createOracle({ apiKey, browser: true }).ask(question);
}
