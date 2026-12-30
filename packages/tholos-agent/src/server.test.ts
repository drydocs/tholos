import assert from "node:assert/strict";
import { test } from "node:test";
import { createHandler, createLimit, createOracle, ModelError, type HandlerOptions, type Ledger, type Reply } from "./index.js";
import { SourceUnavailable } from "./types.js";

const ANSWERED: Reply = {
  status: "answered",
  answer: true,
  found: "0.4 mm",
  question: "Did it rain?",
  source: "https://example.test",
  site: "Open-Meteo",
};

function setup(over: Partial<HandlerOptions> = {}, ask: () => Promise<Reply> = () => Promise.resolve(ANSWERED)) {
  const used: (string | undefined)[] = [];
  const posted: unknown[] = [];
  const ledger = {
    post: (claim: unknown) => {
      posted.push(claim);
      return Promise.resolve(7);
    },
  } as unknown as Ledger;
  const handler = createHandler({
    apiKey: "server-key",
    accessKeys: ["customer"],
    ledger,
    oracle: ({ apiKey }) => {
      used.push(apiKey);
      return { ask };
    },
    ...over,
  });
  const send = async (body: unknown, headers: Record<string, string> = {}) => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const response = await handler(
      new Request("https://api.test/ask", { method: "POST", body: text, headers }),
    );
    return { code: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { handler, send, used, posted };
}
const CUSTOMER = { authorization: "Bearer customer" };
const OWN_KEY = { "x-anthropic-key": "their-key" };
const question = "Did it rain in Lagos yesterday?";

test("a caller's own key is used, and never the server's", async () => {
  const { send, used } = setup();
  assert.equal((await send({ question }, OWN_KEY)).code, 200);
  assert.deepEqual(used, ["their-key"]);
});

test("the server's key is only for customers", async () => {
  const { send, used } = setup();
  assert.equal((await send({ question })).code, 401);
  assert.equal((await send({ question }, { authorization: "Bearer guess" })).code, 401);
  assert.deepEqual(used, []);
  assert.equal((await send({ question }, CUSTOMER)).code, 200);
  assert.deepEqual(used, ["server-key"]);
});

test("only a customer can spend the server's stake, and only on a real answer", async () => {
  const { send, posted } = setup();
  assert.equal((await send({ question, post: true }, OWN_KEY)).code, 401);
  assert.equal((await send({ question, post: "true" }, CUSTOMER)).body["id"], undefined);
  assert.equal(posted.length, 0);
  assert.equal((await send({ question, post: true }, CUSTOMER)).body["id"], 7);
  assert.equal(posted.length, 1);
  const early = setup({}, () => Promise.resolve({ status: "clarify", message: "Where?" }));
  assert.equal((await early.send({ question, post: true }, CUSTOMER)).body["status"], "clarify");
  assert.equal(early.posted.length, 0);
});

test("free questions use the server's key, up to a limit, and never its stake", async () => {
  let now = 0;
  const limit = () =>
    createLimit({ perVisitor: 2, total: 3, visitor: (r) => r.headers.get("x-real-ip"), now: () => now });
  const { send, used, posted } = setup({ free: limit() });
  const from = (ip: string) => ({ "x-real-ip": ip });
  const codes = async (...ips: string[]) => {
    const seen = [];
    for (const ip of ips) seen.push((await send({ question }, from(ip))).code);
    return seen;
  };
  assert.deepEqual(await codes("a", "a", "a", "b", "b"), [200, 200, 429, 200, 429]);
  assert.deepEqual(used, ["server-key", "server-key", "server-key"]);
  assert.equal((await send({ question }, { ...from("a"), ...OWN_KEY })).code, 200);
  assert.equal((await send({ question }, { ...from("a"), ...CUSTOMER })).code, 200);
  assert.equal((await send({ question }, { ...from("c"), authorization: "Bearer guess" })).code, 401);
  now = 24 * 3600 * 1000;
  assert.deepEqual(await codes("a"), [200]);
  assert.equal((await send({ question })).code, 429, "a caller the host can't identify");
  assert.equal((await send({ question, post: true }, from("c"))).code, 401);
  assert.equal(posted.length, 0);
});

test("bad requests and failures say what happened without leaking details", async () => {
  const { send, handler } = setup();
  assert.equal((await send("not json", OWN_KEY)).code, 400);
  assert.equal((await send("null", OWN_KEY)).code, 400);
  assert.equal((await send({ question: 5 }, OWN_KEY)).code, 400);
  assert.equal((await send("x".repeat(5000), OWN_KEY)).code, 413);
  assert.equal((await handler(new Request("https://api.test/other"))).status, 404);
  assert.equal((await handler(new Request("https://api.test/ask", { method: "OPTIONS" }))).status, 204);
  const failing = async (error: Error) =>
    (await setup({}, () => Promise.reject(error)).send({ question }, OWN_KEY));
  assert.equal((await failing(new ModelError("bad key", "key"))).code, 401);
  assert.equal((await failing(new SourceUnavailable("ESPN did not answer."))).code, 502);
  const secret = await failing(new Error("secret path"));
  assert.equal(secret.code, 500);
  assert.ok(!JSON.stringify(secret.body).includes("secret"));
});

test("the oracle passes on a question back, and does not call the model for nothing", async () => {
  let calls = 0;
  const oracle = createOracle({
    understand: () => {
      calls++;
      return Promise.resolve({ type: "clarify", message: "In which city?" });
    },
  });
  assert.deepEqual(await oracle.ask("Did it rain yesterday?"), { status: "clarify", message: "In which city?" });
  assert.equal((await oracle.ask("  ")).status, "clarify");
  assert.equal((await oracle.ask("x".repeat(501))).status, "clarify");
  assert.equal(calls, 1);
});
