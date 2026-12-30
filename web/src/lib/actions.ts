import { Client } from "tholos-sdk";
import type { Account } from "./account";
import { CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from "./config";

/** Loaded on demand: reading claims never needs the contract client. */

function client(account: Account): Client {
  return new Client({
    contractId: CONTRACT_ID,
    networkPassphrase: NETWORK_PASSPHRASE,
    rpcUrl: RPC_URL,
    publicKey: account.address,
    signTransaction: account.sign,
  });
}

export async function ask(
  account: Account,
  claim: { question: string; source: string; answer: boolean },
): Promise<number> {
  const tx = await client(account).assert_claim({
    asserter: account.address,
    question: claim.question,
    source: claim.source,
    outcome: claim.answer,
  });
  return Number((await tx.signAndSend()).result.unwrap());
}

export async function challenge(account: Account, id: number): Promise<void> {
  const tx = await client(account).dispute({ disputer: account.address, id: BigInt(id) });
  (await tx.signAndSend()).result.unwrap();
}

export async function finalize(account: Account, id: number): Promise<void> {
  const tx = await client(account).finalize({ caller: account.address, id: BigInt(id) });
  (await tx.signAndSend()).result.unwrap();
}

export async function vote(account: Account, id: number, answerIsRight: boolean): Promise<void> {
  const tx = await client(account).resolve({
    resolver: account.address,
    id: BigInt(id),
    agrees_with_asserter: answerIsRight,
  });
  (await tx.signAndSend()).result.unwrap();
}
