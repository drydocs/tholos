/** The web API, as a standard `Request` to `Response` function, so it runs on
 * Node, Vercel, Cloudflare or anything else that speaks fetch. */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Ledger } from "./chain.js";
import type { Reply } from "./checks.js";
import { createOracle, type OracleOptions } from "./oracle.js";
import { SourceUnavailable } from "./types.js";
import { ModelError } from "./understand.js";

export interface HandlerOptions {
  /** Claude key used for callers who have one of `accessKeys`, and for free questions. */
  apiKey?: string;
  model?: string;
  /** Keys you give to your own customers. */
  accessKeys?: string[];
  /** Whether this caller, who sent no key, may have a free answer. See `createLimit`. */
  free?: (request: Request) => boolean;
  /** Needed for `post: true`. Its account pays the stake. */
  ledger?: Ledger;
  /** Replaces the oracle in tests. */
  oracle?: (options: OracleOptions) => { ask(question: string): Promise<Reply> };
}

const HEADERS = {
  // Callers are known by a key they send, never by a cookie, so any site may call.
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-anthropic-key",
  "access-control-allow-methods": "POST, OPTIONS",
  "cache-control": "no-store",
};
const MAX_BODY = 4000;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: HEADERS });
const fail = (status: number, message: string) => json(status, { status: "error", message });

const digest = (text: string) => createHash("sha256").update(text).digest();

function hasAccess(request: Request, keys: string[]): boolean {
  const sent = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  return sent !== undefined && keys.some((key) => timingSafeEqual(digest(key), digest(sent)));
}

export function createHandler(options: HandlerOptions): (request: Request) => Promise<Response> {
  const make = options.oracle ?? createOracle;
  return async (request) => {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
    if (new URL(request.url).pathname.replace(/\/$/, "").split("/").at(-1) !== "ask") {
      return fail(404, "The only address here is POST /ask.");
    }
    if (request.method !== "POST") return fail(405, "Send a POST request.");

    const text = await request.text();
    if (text.length > MAX_BODY) return fail(413, "That request is too long.");
    let body: { question?: unknown; post?: unknown };
    try {
      body = JSON.parse(text) ?? {};
    } catch {
      return fail(400, "Send JSON, for example {\"question\": \"Did it rain in Lagos yesterday?\"}.");
    }
    if (typeof body.question !== "string") return fail(400, "Send a question.");

    const access = hasAccess(request, options.accessKeys ?? []);
    const post = body.post === true;
    if (post && !access) return fail(401, "Posting to the ledger needs an access key.");
    if (post && !options.ledger) return fail(501, "This server does not post to the ledger.");
    // Used for this request only. Never stored or logged.
    let apiKey = request.headers.get("x-anthropic-key") ?? (access ? options.apiKey : undefined);
    // A mistyped access key gets an error, not a free question.
    if (!apiKey && !request.headers.has("authorization") && options.apiKey && options.free) {
      if (!options.free(request)) {
        return fail(429, "The free questions are used up for today. Use your own Claude API key, or come back tomorrow.");
      }
      apiKey = options.apiKey;
    }
    if (!apiKey) return fail(401, "Send your own Claude API key in x-anthropic-key, or an access key.");

    let reply: Reply;
    try {
      reply = await make({ apiKey, ...(options.model ? { model: options.model } : {}) }).ask(body.question);
    } catch (error) {
      if (error instanceof ModelError) {
        return fail(error.reason === "key" ? 401 : error.reason === "busy" ? 429 : 502, error.message);
      }
      if (error instanceof SourceUnavailable) return fail(502, error.message);
      return fail(500, "Something went wrong here.");
    }
    if (!post || reply.status !== "answered" || !options.ledger) return json(200, reply);
    try {
      return json(200, { ...reply, id: await options.ledger.post(reply) });
    } catch {
      return fail(502, "The answer was found, but posting it to Stellar failed. Check the ledger before you try again.");
    }
  };
}
