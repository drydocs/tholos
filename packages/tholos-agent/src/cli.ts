#!/usr/bin/env node
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { connect, createHandler, createOracle, recheck, type Ledger } from "./index.js";

const HELP = `Usage:
  tholos-agent ask "Did it rain in Lagos yesterday?" [--post]
  tholos-agent recheck <question number>
  tholos-agent watch [--every <seconds>]
  tholos-agent serve [--port <port>]

Settings come from the environment. See .env.example.`;

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}. See .env.example.`);
  return value;
}

function ledger(): Ledger {
  return connect({
    contractId: setting("THOLOS_CONTRACT_ID"),
    secret: setting("THOLOS_AGENT_SECRET"),
    ...(process.env["SOROBAN_RPC_URL"] ? { rpcUrl: process.env["SOROBAN_RPC_URL"] } : {}),
  });
}

const model = process.env["THOLOS_AGENT_MODEL"];
const modelOption = model ? { model } : {};

async function ask(question: string, post: boolean): Promise<void> {
  const reply = await createOracle({ apiKey: setting("ANTHROPIC_API_KEY"), ...modelOption }).ask(question);
  if (reply.status === "clarify" || reply.status === "unsupported") {
    console.log(reply.message);
    return;
  }
  console.log(reply.question);
  if (reply.status !== "answered") {
    console.log(reply.message);
    return;
  }
  console.log(`${reply.answer ? "Yes" : "No"}. ${reply.found}`);
  console.log(`Checked at: ${reply.source}`);
  if (post) console.log(`Posted as question ${await ledger().post(reply)}.`);
}

async function again(id: number): Promise<void> {
  const claim = await ledger().read(id);
  if (!claim) throw new Error(`There is no question ${id}.`);
  console.log(claim.question);
  const result = await recheck({ ...claim, answer: claim.claimed });
  if (result.status === "unknown") {
    console.log("This one was written by hand, so it can't be checked automatically.");
    return;
  }
  const { finding } = result.report;
  console.log("found" in finding ? finding.found : finding.why);
  console.log(
    result.status === "agrees"
      ? "The source agrees with the posted answer."
      : result.status === "contradicts"
        ? "The source contradicts the posted answer."
        : "The source can't settle it right now.",
  );
}

async function watch(everySeconds: number | null): Promise<void> {
  const chain = ledger();
  for (;;) {
    try {
      for (const { type, id, why } of await chain.watch()) {
        console.log(`${new Date().toISOString()} question ${id} ${type}: ${why}`);
      }
    } catch (error) {
      if (everySeconds === null) throw error;
      console.error(`${new Date().toISOString()} ${error instanceof Error ? error.message : error}`);
    }
    if (everySeconds === null) return;
    await new Promise((resolve) => setTimeout(resolve, everySeconds * 1000));
  }
}

function serve(port: number): void {
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  const handler = createHandler({
    ...modelOption,
    ...(apiKey ? { apiKey } : {}),
    accessKeys: (process.env["THOLOS_ACCESS_KEYS"] ?? "").split(",").filter(Boolean),
    ...(process.env["THOLOS_AGENT_SECRET"] ? { ledger: ledger() } : {}),
  });
  createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > 16_384) {
        outgoing.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const method = incoming.method ?? "GET";
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    const response = await handler(
      new Request(new URL(incoming.url ?? "/", "http://localhost"), {
        method,
        headers,
        ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
      }),
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  }).listen(port, () => console.log(`Listening on http://localhost:${port}/ask`));
}

function positive(text: string, name: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} has to be a whole number.`);
  return value;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      post: { type: "boolean", default: false },
      every: { type: "string" },
      port: { type: "string", default: "8787" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, argument] = positionals;
  if (values.help || !command) console.log(HELP);
  else if (command === "ask" && argument) await ask(argument, values.post);
  else if (command === "recheck" && argument) await again(positive(argument, "The question number"));
  else if (command === "watch") {
    await watch(values.every === undefined ? null : Math.max(10, positive(values.every, "--every")));
  } else if (command === "serve") serve(positive(values.port, "--port"));
  else throw new Error(HELP);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
