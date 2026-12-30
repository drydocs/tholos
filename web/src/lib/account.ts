import { Keypair } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import {
  getAddress,
  getNetwork,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { NETWORK_PASSPHRASE } from "./config";

type Sign = ReturnType<typeof basicNodeSigner>["signTransaction"];

export interface Account {
  kind: "test" | "freighter";
  address: string;
  sign: Sign;
}

const STORAGE_KEY = "tholos.test-account";

function fromSecret(secret: string): Account {
  const keypair = Keypair.fromSecret(secret);
  const { signTransaction: sign } = basicNodeSigner(keypair, NETWORK_PASSPHRASE);
  return { kind: "test", address: keypair.publicKey(), sign };
}

export function savedTestAccount(): Account | null {
  try {
    const secret = localStorage.getItem(STORAGE_KEY);
    return secret ? fromSecret(secret) : null;
  } catch {
    return null;
  }
}

/** A throwaway testnet key, kept in this browser and funded with test XLM, so
 * a visitor can take part without installing a wallet. */
export async function createTestAccount(): Promise<Account> {
  const keypair = Keypair.random();
  const response = await fetch(
    `https://friendbot.stellar.org/?addr=${encodeURIComponent(keypair.publicKey())}`,
  );
  if (!response.ok) {
    throw new Error("Stellar's test money service did not answer. Try again in a minute.");
  }
  try {
    localStorage.setItem(STORAGE_KEY, keypair.secret());
  } catch {
    // Private browsing: the account lasts until the page is closed.
  }
  return fromSecret(keypair.secret());
}

export async function connectFreighter(): Promise<Account> {
  if (!(await isConnected()).isConnected) {
    throw new Error("Freighter is not installed in this browser. A test account works without it.");
  }
  if ((await requestAccess()).error) throw new Error("Freighter did not give access.");
  const [{ address }, network] = await Promise.all([getAddress(), getNetwork()]);
  if (network.networkPassphrase !== NETWORK_PASSPHRASE) {
    throw new Error("Freighter is on another network. Switch it to Test Net and connect again.");
  }
  return { kind: "freighter", address, sign: signTransaction as Sign };
}
