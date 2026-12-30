// The web API on Vercel, at /api/ask. Free questions are paid for by the
// server's own Claude key. Nothing here can post to the ledger.
import { createLimit } from "../dist/limit.js";
import { createHandler } from "../dist/server.js";

const count = (name, fallback) => {
  const value = Number(process.env[name] || fallback);
  return Number.isInteger(value) && value >= 0 ? value : 0;
};

const handler = createHandler({
  apiKey: process.env.ANTHROPIC_API_KEY,
  ...(process.env.THOLOS_AGENT_MODEL ? { model: process.env.THOLOS_AGENT_MODEL } : {}),
  accessKeys: (process.env.THOLOS_ACCESS_KEYS ?? "").split(",").filter(Boolean),
  free: createLimit({
    perVisitor: count("THOLOS_FREE_PER_VISITOR", 20),
    total: count("THOLOS_FREE_PER_DAY", 200),
    // Vercel sets this itself.
    visitor: (request) => request.headers.get("x-real-ip"),
  }),
});

export default { fetch: handler };
