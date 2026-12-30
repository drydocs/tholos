import { Networks } from "@stellar/stellar-sdk";

/** Testnet only: the test account below is funded by Friendbot, and the
 * contract has not been audited for real money. */
export const NETWORK_PASSPHRASE = Networks.TESTNET;
export const RPC_URL: string =
  import.meta.env.VITE_SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
/** The web API that answers visitors who have no Claude key. Empty turns that off. */
export const ORACLE_URL: string = import.meta.env.VITE_THOLOS_ORACLE_URL ?? "";
/** Never committed, always supplied at build time (see CONTRIBUTING.md). */
export const CONTRACT_ID: string = import.meta.env.VITE_THOLOS_CONTRACT_ID ?? "";
