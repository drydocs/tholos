# tholos-agent

Ask a yes or no question in plain words. Get an answer looked up at a source
anyone can check, ready to put on Stellar with a stake behind it.

```ts
import { createOracle } from "tholos-agent";

const oracle = createOracle({ apiKey: process.env.ANTHROPIC_API_KEY });
const reply = await oracle.ask("Did Arsenal win their last league match?");
// {
//   status: "answered",
//   answer: false,
//   question: "Did Arsenal beat Crystal Palace (Premier League, 27 December 2026, according to ESPN)?",
//   found: "ESPN has the final score as Crystal Palace 1, Arsenal 1.",
//   source: "https://site.api.espn.com/…#football/eng.1/401878735/win/359",
//   site: "ESPN",
// }
```

## The AI model never decides the answer

1. **Claude turns the question into an exact check**: which source, which place
   or match, which day, which limit. If something is missing it asks. "Did it
   rain yesterday?" gets "In which city?".
2. **Ordinary code runs the check** against a source from a fixed list.
3. **The same code writes the question that goes on the ledger**, from the check
   and not from the model. If the model misread you, the wording shows it.
4. **The check travels with the answer**, after the `#` in its source. Anyone
   can run it again, without an AI model, and challenge an answer that is wrong.

A question written to trick the model can at worst produce a different check,
and that check is spelled out in the question for everyone to read.

## What it can check

| Kind | Source | Examples |
| --- | --- | --- |
| Weather, one place and day | [Open-Meteo](https://open-meteo.com/) | rain, snow, highest or lowest temperature, wind |
| Football, one match | ESPN's public scoreboard | win, draw, goals, goals by a team, in ten competitions |
| Earthquakes, one UTC day | [USGS](https://earthquake.usgs.gov/fdsnws/event/1/) | magnitude 2.5 or more, anywhere or near a place |
| Exchange rates, one day | European Central Bank, via [Frankfurter](https://frankfurter.dev/) | at least or at most a rate |

Addresses are built by this package and never taken from a user. Custom sources
are left out on purpose: whoever controls the source controls the answer.

## The replies

| `status` | Meaning |
| --- | --- |
| `answered` | `answer` is true or false. `question` and `source` go on the ledger with it. |
| `wait` | A good question, asked too early. Ask again after `after` (Unix seconds). |
| `undecidable` | The source will never settle it, for example an abandoned match. |
| `clarify` | Something is missing. `message` asks for it. |
| `unsupported` | No connected source covers it. |

`answered`, `wait` and `undecidable` all carry the exact `question`. A prediction
market can store that text when it opens, and later accept only an answer to
the same text. `answer_to` in
[`demo-consumer`](../../contracts/demo-consumer/src/lib.rs) shows the contract side.

A source that is down throws `SourceUnavailable`. It is never read as a "no".

## Without an AI model

`tholos-agent/checks` has no dependencies and runs in a browser.

```ts
import { answer, recheck } from "tholos-agent/checks";

await answer({ kind: "weather", place: { name: "Lagos", country: "Nigeria" },
  date: "2026-12-29", measure: "rain", compare: "gte", value: 0.1 });

await recheck(claimFromTheLedger); // "agrees", "contradicts", "undecided" or "unknown"
```

## Command line

Copy `.env.example` to `.env`, then:

```bash
pnpm install && pnpm build
node --env-file=.env dist/cli.js ask "Did it rain in Lagos yesterday?" --post
node --env-file=.env dist/cli.js recheck 5
node --env-file=.env dist/cli.js watch --every 60
node --env-file=.env dist/cli.js serve
```

Build `packages/tholos-sdk` first: this package links its `dist/`.

`watch` repeats the check behind every open question. It stakes a challenge on
answers their own source contradicts, and finalizes the ones that hold up. It
leaves handwritten answers alone, because it can't repeat them.

## Web API

`serve` runs it on Node. `createHandler` is a standard `Request` to `Response`
function for any other host.

```bash
curl -X POST http://localhost:8787/ask \
  -H "content-type: application/json" -H "x-anthropic-key: $ANTHROPIC_API_KEY" \
  -d '{"question": "Did it rain in Lagos yesterday?"}'
```

- **Bring your own key**: send a Claude API key in `x-anthropic-key`. It is used
  for that request, and never stored or logged.
- **Or use an access key** from `THOLOS_ACCESS_KEYS`, sent as `Authorization: Bearer …`.
  The server's own Claude key pays. Only these callers can send `"post": true`,
  because that spends the server's stake.

- **Or allow free questions** with `createLimit`: so many a day for each visitor, and
  so many for everyone together. The server's Claude key pays for these too. `serve`
  leaves this off.

### On Vercel

`api/ask.js` serves `POST /api/ask`. Import this repository in Vercel with
`packages/tholos-agent` as the root directory, and set:

| Setting | |
| --- | --- |
| `ANTHROPIC_API_KEY` | Pays for free questions and access keys |
| `THOLOS_FREE_PER_VISITOR` | Free questions a day for one visitor. 20 if not set |
| `THOLOS_FREE_PER_DAY` | Free questions a day for everyone. 200 if not set |
| `THOLOS_ACCESS_KEYS` | Optional, separated by commas |

It never posts to the ledger. The counts are kept in memory, so Vercel starts them
again whenever it starts a new copy. **Set a spending limit on the Claude key: that is
the only hard stop.** Access keys have no limit of their own, and there is no billing yet.

## Limits

- ESPN's scoreboard is public but undocumented, and it blocks some automated
  browsers. Use a licensed feed before real money depends on it.
- Open-Meteo's values come from weather models, not from a gauge in the street,
  and they can be revised after the day. So can earthquake magnitudes. An answer
  close to its limit can change between two checks.
- One source decides each question. Nothing cross-checks two sources yet.
- A challenge is still settled by the contract's judges.
