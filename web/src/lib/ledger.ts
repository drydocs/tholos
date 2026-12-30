import { Address, Contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Claim } from "./claims";
import { CONTRACT_ID, RPC_URL } from "./config";

/** Reads come straight from the contract's ledger entries. That needs no
 * account, no signature and no server of ours, and one request covers a whole
 * page of claims. */

export interface Settings {
  bond: bigint;
  windowSecs: number;
  judges: string[];
  rewardBps: number;
  paused: boolean;
  count: number;
}

/** How many of the latest claims the front page lists. */
const PAGE = 40;

const server = new rpc.Server(RPC_URL);

function entryKey(name: "Assertion" | "Claim", id: number): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: nativeToScVal([
        nativeToScVal(name, { type: "symbol" }),
        nativeToScVal(BigInt(id), { type: "u64" }),
      ]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

export async function readSettings(): Promise<Settings> {
  const { entries } = await server.getLedgerEntries(new Contract(CONTRACT_ID).getFootprint());
  const data = entries[0]?.val;
  if (data?.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") {
    throw new Error(`No contract found at ${CONTRACT_ID}`);
  }
  const values = new Map<string, unknown>();
  for (const { key, val } of data.contractData.val.instance.storage ?? []) {
    values.set(String((scValToNative(key) as unknown[])[0]), scValToNative(val));
  }
  if (!values.has("Token")) throw new Error("The contract is not initialized");
  return {
    bond: values.get("BondAmount") as bigint,
    windowSecs: Number(values.get("ChallengeWindow")),
    judges: values.get("Resolvers") as string[],
    rewardBps: Number(values.get("FinalizeRewardBps")),
    paused: values.get("Paused") as boolean,
    count: Number(values.get("NextId")),
  };
}

/** The shape `scValToNative` gives the contract's `Assertion`. */
interface RawAssertion {
  asserter: string;
  bond: bigint;
  disputer: string | null;
  final_outcome: boolean | null;
  opened_at: bigint;
  outcome: boolean;
  resolvers: string[];
  status: [Claim["status"]];
  voted: string[];
  votes_against_outcome: number;
  votes_for_outcome: number;
}

/** Reads the given ids. Ids without a question, or whose entries have expired
 * from the live ledger, are left out. */
export async function readClaims(ids: number[], settings: Settings): Promise<Claim[]> {
  if (ids.length === 0) return [];
  const { entries } = await server.getLedgerEntries(
    ...ids.flatMap((id) => [entryKey("Assertion", id), entryKey("Claim", id)]),
  );
  const assertions = new Map<number, RawAssertion>();
  const texts = new Map<number, { question: string; source: string }>();
  for (const { val } of entries) {
    if (val.type !== "contractData") continue;
    const [name, id] = scValToNative(val.contractData.key) as [string, bigint];
    const value = scValToNative(val.contractData.val);
    if (name === "Claim") texts.set(Number(id), value);
    else assertions.set(Number(id), value);
  }
  return ids.flatMap((id) => {
    const a = assertions.get(id);
    const text = texts.get(id);
    if (!a || !text) return [];
    const askedAt = Number(a.opened_at);
    return [
      {
        id,
        question: text.question,
        source: text.source,
        claimed: a.outcome,
        final: a.final_outcome ?? null,
        status: a.status[0],
        asserter: a.asserter,
        challenger: a.disputer ?? null,
        bond: a.bond,
        askedAt,
        endsAt: askedAt + settings.windowSecs,
        // Until a claim is challenged, today's committee would decide it.
        judges: a.resolvers.length > 0 ? a.resolvers : settings.judges,
        voted: a.voted,
        votesFor: a.votes_for_outcome,
        votesAgainst: a.votes_against_outcome,
      },
    ];
  });
}

export function latestIds(count: number): number[] {
  return Array.from({ length: Math.min(PAGE, count) }, (_, i) => count - 1 - i);
}
