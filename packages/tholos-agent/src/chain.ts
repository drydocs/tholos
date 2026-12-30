/** Posts answers to a Tholos contract, and watches the ones already there. */
import { Contract, Keypair, Networks, rpc, scValToNative } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import { Client } from "tholos-sdk";
import { recheck } from "./checks.js";
import { defaultEnv, type Env } from "./types.js";

export interface LedgerOptions {
  contractId: string;
  /** Secret key of the account that stakes, challenges and finalizes. */
  secret: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}

export interface OnLedger {
  id: number;
  question: string;
  source: string;
  /** What was claimed, not necessarily the final answer. */
  claimed: boolean;
  final: boolean | null;
  status: "Pending" | "Disputed" | "Resolved";
  asserter: string;
  /** Unix seconds. Challenges are accepted up to and including this second. */
  challengeEndsAt: number;
}

export type WatchEvent =
  | { type: "challenged" | "finalized"; id: number; why: string }
  | { type: "failed"; id: number; why: string };

export interface Ledger {
  address: string;
  /** Stakes the bond on an answer. Returns the question's number. */
  post(claim: { question: string; source: string; answer: boolean }): Promise<number>;
  /** Null for a number that was never used, or posted without a question. */
  read(id: number): Promise<OnLedger | null>;
  /** One pass over the latest questions. Repeats every check it can, stakes a
   * challenge on answers that contradict their own source, and finalizes the
   * ones that hold up and are past their deadline. */
  watch(options?: { latest?: number; env?: Env }): Promise<WatchEvent[]>;
}

export function connect(options: LedgerOptions): Ledger {
  const { contractId } = options;
  const rpcUrl = options.rpcUrl ?? "https://soroban-testnet.stellar.org";
  const networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
  const keypair = Keypair.fromSecret(options.secret);
  const address = keypair.publicKey();
  const server = new rpc.Server(rpcUrl);
  const client = new Client({
    contractId,
    networkPassphrase,
    rpcUrl,
    publicKey: address,
    signTransaction: basicNodeSigner(keypair, networkPassphrase).signTransaction,
  });

  async function count(): Promise<number> {
    const { entries } = await server.getLedgerEntries(new Contract(contractId).getFootprint());
    const data = entries[0]?.val;
    if (data?.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") {
      throw new Error("There is no Tholos contract at that address.");
    }
    const next = (data.contractData.val.instance.storage ?? []).find(
      ({ key }) => (scValToNative(key) as unknown[])[0] === "NextId",
    );
    return next ? Number(scValToNative(next.val)) : 0;
  }

  async function read(id: number): Promise<OnLedger | null> {
    const key = { id: BigInt(id) };
    const [answer, state] = await Promise.all([client.get_answer(key), client.get_assertion_state(key)]);
    if (answer.result.isErr() || state.result.isErr()) return null;
    const { question, source, status, challenge_ends_at } = answer.result.unwrap();
    const assertion = state.result.unwrap();
    return {
      id,
      question,
      source,
      claimed: assertion.outcome,
      final: assertion.final_outcome ?? null,
      status: status.tag,
      asserter: assertion.asserter,
      challengeEndsAt: Number(challenge_ends_at),
    };
  }

  async function check(claim: OnLedger, env: Env): Promise<WatchEvent | null> {
    const { id } = claim;
    const open = env.now <= claim.challengeEndsAt;
    if (open && claim.asserter === address) return null;
    const result = await recheck({ ...claim, answer: claim.claimed }, env);
    if (open && result.status === "contradicts") {
      const { finding } = result.report;
      const tx = await client.dispute({ disputer: address, id: BigInt(id) });
      (await tx.signAndSend()).result.unwrap();
      return { type: "challenged", id, why: "found" in finding ? finding.found : "" };
    }
    // An answer nobody can repeat is left for people to finalize or not.
    if (!open && result.status === "agrees") {
      const tx = await client.finalize({ caller: address, id: BigInt(id) });
      (await tx.signAndSend()).result.unwrap();
      return { type: "finalized", id, why: "Nobody challenged it in time." };
    }
    return null;
  }

  return {
    address,
    read,
    async post({ question, source, answer }) {
      const tx = await client.assert_claim({ asserter: address, question, source, outcome: answer });
      return Number((await tx.signAndSend()).result.unwrap());
    },
    async watch({ latest = 40, env = defaultEnv() } = {}) {
      const total = await count();
      const events: WatchEvent[] = [];
      // One at a time: every transaction uses the same account's next number.
      for (let id = Math.max(0, total - latest); id < total; id++) {
        try {
          const claim = await read(id);
          if (claim?.status !== "Pending") continue;
          const event = await check(claim, env);
          if (event) events.push(event);
        } catch (error) {
          events.push({ type: "failed", id, why: error instanceof Error ? error.message : String(error) });
        }
      }
      return events;
    },
  };
}
