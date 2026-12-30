import { answer, type Reply } from "./checks.js";
import { defaultEnv, type Env } from "./types.js";
import { claude, MAX_QUESTION_LENGTH, type Understand } from "./understand.js";

export interface OracleOptions {
  /** Your own Claude API key, or `understand` to use another model. */
  apiKey?: string;
  model?: string;
  /** The key is the visitor's own, typed into this page. */
  browser?: boolean;
  understand?: Understand;
  env?: () => Env;
}

export interface Oracle {
  /** Plain question in, checked answer out. Nothing goes on the ledger. */
  ask(question: string): Promise<Reply>;
}

export function createOracle(options: OracleOptions): Oracle {
  const understand =
    options.understand ??
    (options.apiKey
      ? claude({ ...options, apiKey: options.apiKey })
      : null);
  if (!understand) throw new Error("Pass a Claude API key as apiKey, or your own understand function.");
  return {
    async ask(question) {
      const text = question.trim();
      if (!text) return { status: "clarify", message: "What would you like to know?" };
      if (text.length > MAX_QUESTION_LENGTH) {
        return { status: "clarify", message: `Keep the question under ${MAX_QUESTION_LENGTH} characters.` };
      }
      const env = options.env?.() ?? defaultEnv();
      const understood = await understand(text, env.now);
      if (understood.type !== "check") return { status: understood.type, message: understood.message };
      return answer(understood.draft, env);
    },
  };
}
