# Tholos

[![CI](https://github.com/drydocs/tholos/actions/workflows/ci.yml/badge.svg)](https://github.com/drydocs/tholos/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-online-blue.svg)](https://drydocs.github.io/tholos/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Price oracles tell contracts what things cost. Tholos tells them what happened.**

Someone answers a yes/no question about the real world and puts money behind the
answer. Anyone who knows better can challenge it. If nobody does in time, the
answer is final, and any contract on Stellar can read the question and its answer
in one call.

You don't have to know the answer, or where to look. Ask in plain words, and
[`tholos-agent`](packages/tholos-agent/README.md) works out the exact check, looks
it up at a trusted source, and writes the question that goes on the ledger. The AI
model only translates: ordinary code decides yes or no, and anyone can run the same
check again without an AI model.

- **Try it:** [drydocs.github.io/tholos/app](https://drydocs.github.io/tholos/app/) (testnet, no wallet needed)
- **Docs:** [drydocs.github.io/tholos](https://drydocs.github.io/tholos/)

```rust
let claim = tholos.get_answer(&id);
// claim.question: "Did Open-Meteo record rain in London on 29 December 2026?"
// claim.answer:   Some(false), or None until it is final
```

## Status

The assertion and dispute contract (`contracts/tholos`) is implemented, tested, and has been deployed and exercised on Stellar testnet.

- Core propose/dispute/resolve flow: done
- Questions stored on-chain with their answers (`assert_claim`, `get_answer`): done
- Public page to read, post and challenge answers (`web`): done, testnet only
- Plain questions to checked answers (`packages/tholos-agent`), for weather, football,
  earthquakes and exchange rates: done, testnet only
- Watcher that challenges answers their own source contradicts: done
- Admin-controlled resolver committee updates: done
- Pause / emergency-stop: done
- Reentrancy hardening (state written before external token transfers): done
- CI (fmt, clippy, tests, wasm build): done
- Fee-funded reward for uncontested finalizes: done (configurable `finalize_reward_bps`, bond-funded)
- Stake-weighted bond-poster resolution (protocol v2): implemented and tested in
  `contracts/tholos-v2`, with no canonical deployment yet

Not audited, and not for real money. On the shared testnet instance, three test
keys held by the maintainer decide disputes.

See [CONTRACT.md](docs/src/CONTRACT.md) for the full interface and known gaps,
[ARCHITECTURE.md](docs/src/ARCHITECTURE.md) for design rationale, or
[V2_RESOLUTION.md](docs/src/V2_RESOLUTION.md) for the stake-weighted resolution
mechanism. See
[INTEGRATION.md](docs/src/INTEGRATION.md) if you're building a contract that wants
to call into Tholos. Deploying your own instance: see
[DEPLOYMENT.md](docs/src/DEPLOYMENT.md). New to the terminology: see
[GLOSSARY.md](docs/src/GLOSSARY.md).

## Why

Prediction markets and similar products eventually need to answer a hard question: who decides what actually happened? Existing approaches either rely on token holder votes that can be captured by large holders with a stake in the outcome, or on a centralized, regulated party acting as sole resolver.

Tholos is a bonded assertion and dispute contract: anyone can propose an outcome by posting a bond, and a challenge window gives others the chance to dispute it before it finalizes. It is designed to be standalone and composable, so any contract that needs a trustworthy resolution of a real world event can plug into it rather than building its own oracle logic.

## How it works

```mermaid
stateDiagram-v2
    [*] --> Pending: assert_claim
    Pending --> Disputed: dispute
    Pending --> Resolved: finalize
    Disputed --> Resolved: resolve (majority)
    Resolved --> [*]
```

A bond gets posted, a window gives anyone the chance to dispute it, and if disputed, a resolver committee votes to decide who was right. See [CONTRACT.md](docs/src/CONTRACT.md) for the function reference and events, or [ARCHITECTURE.md](docs/src/ARCHITECTURE.md) for sequence diagrams of each flow.

## Tech stack

| Layer | Technology |
| --- | --- |
| Contract | Rust, [Soroban SDK](https://developers.stellar.org/docs/build/smart-contracts/overview) 26 |
| Network | Stellar (testnet today) |
| Token | Any SEP-41 / Stellar Asset Contract token, configured per deployment |
| CI | GitHub Actions: four jobs, `test` (address/workspace checks, fmt, shellcheck, wasm builds, clippy, tests), `demo` (lint and build demos/freelance-escrow), `web` (lint, test and build packages/tholos-agent and the public page), `sdk` (bindings-drift check and build for packages/tholos-sdk) |

## Project layout

```text
contracts/
  tholos/               The assertion and dispute contract
  tholos-v2/            Stake-weighted resolution, a separate contract
  demo-consumer/        Minimal example contract that calls into Tholos,
                         validating the pattern documented in INTEGRATION.md
web/                    The public page: read, post and challenge answers
packages/
  tholos-agent/         Plain question in, checked answer out. Library, command
                         line, web API, and the watcher
  tholos-sdk/           Generated TypeScript client
  tholos-monitor/       Alerts on contract events
demos/
  freelance-escrow/     Decides whether freelance milestones were delivered.
                         It never holds the payment; see its own README
scripts/
  testnet-smoke.sh      End-to-end check against real Stellar testnet infrastructure
.github/workflows/
  ci.yml                 Runs four jobs on every push/PR: `test` (blocks
                         committed contract addresses, verifies workspace
                         membership, fmt, shellcheck, builds tholos's
                         wasm, clippy, tests, then a second workspace-wide
                         lib wasm build), `demo` (lint and build
                         demos/freelance-escrow), `web` (lint, test and
                         build the public page), and `sdk` (checks
                         packages/tholos-sdk's generated bindings for
                         drift, then builds it)
```

## Development

Requires the Rust toolchain with the `wasm32v1-none` target, plus the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) for building and deploying the contract.

You can use the Makefile shortcut:

```sh
# Build tholos's wasm first (required by workspace)
make build-wasm

# Run unit tests
make test

# Check formatting and lints
make check

# Build the optimized, deployable contract wasm
make build-optimized
```

Or run the raw commands directly:

```sh
# Build tholos's wasm first: demo-consumer imports it at compile time, so this
# has to exist before anything below touches the rest of the workspace.
cargo build -p tholos --target wasm32v1-none --release

# Run unit tests
cargo test

# Check formatting and lints (same checks CI runs)
cargo fmt --check
shellcheck -x scripts/*.sh scripts/lib/*.sh
cargo clippy --workspace --all-targets -- -D warnings

# Build the optimized, deployable contract wasm
cd contracts/tholos && stellar contract build
```

To exercise a fresh deploy end-to-end against Stellar testnet (deploy, initialize, assert, dispute, resolve):

```sh
bash scripts/testnet-smoke.sh
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## License

[MIT](LICENSE)
