# Tholos web

The public page for a Tholos contract: read answers, post one, challenge one.
Published at [drydocs.github.io/tholos/app](https://drydocs.github.io/tholos/app/).

- **Asking** in plain words goes through our web API, which allows a few free questions
  a day. Set its address in `VITE_THOLOS_ORACLE_URL`. Without one, or once the free
  questions run out, visitors use their own Claude API key: it is kept in memory, sent
  only to Anthropic, and gone when the page closes. The examples need neither.
  All of them use [`tholos-agent`](../packages/tholos-agent/README.md), and the sources are
  read from the browser too, except for free questions.
- **Reading** goes straight to the contract's ledger entries over Soroban RPC. There
  is no server, no index, and no account needed (`src/lib/ledger.ts`).
- **Taking part** needs an account. "Use a free test account" creates a testnet key,
  funds it with test XLM, and keeps it in the browser. Freighter works too.
- **Every question has its own link**, such as `#/1`, which says what happened in one
  or two sentences (`explain` in `src/lib/claims.ts`).

A question is readable for about 30 days after its last change, which is how long
the contract keeps its entries on the live ledger.

This page is for testnet only.

## Run it

```sh
(cd ../packages/tholos-sdk && pnpm install && pnpm build)
(cd ../packages/tholos-agent && pnpm install && pnpm build)
cp .env.example .env.local   # then set VITE_THOLOS_CONTRACT_ID
pnpm install
pnpm dev
```

The canonical testnet contract id is in
[DEPLOYMENT.md](../docs/src/DEPLOYMENT.md#canonical-testnet-deployment). `pnpm test`
checks the wording and rules, without a network.
