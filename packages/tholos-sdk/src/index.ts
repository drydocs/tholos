import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  ClientOptions as ContractClientOptions,
  MethodOptions,
  Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";
export * from "@stellar/stellar-sdk";
export * as contract from "@stellar/stellar-sdk/contract";
export * as rpc from "@stellar/stellar-sdk/rpc";

if (typeof window !== "undefined") {
  //@ts-ignore Buffer exists
  window.Buffer = window.Buffer || Buffer;
}





/**
 * What an assertion is about, in plain words. Written once by
 * `assert_claim` and never changed, so everyone who reads, disputes, or votes
 * on the assertion sees the same text the asserter signed.
 */
export interface Claim {
  /**
 * A yes/no question. `Assertion.outcome` is the asserter's answer to it.
 */
question: string;
  /**
 * Where anyone can check the answer: a URL, or the name of a publication.
 * Empty when the asserter gave none. Never verified by the contract.
 */
source: string;
}

export const Errors = {
  1: {message:"AlreadyInitialized"},
  2: {message:"NotInitialized"},
  3: {message:"InvalidResolverCount"},
  4: {message:"AssertionNotFound"},
  5: {message:"NotPending"},
  6: {message:"NotDisputed"},
  7: {message:"ChallengeWindowClosed"},
  8: {message:"ChallengeWindowOpen"},
  9: {message:"NotAResolver"},
  10: {message:"AlreadyVoted"},
  11: {message:"Paused"},
  /**
   * `bond_amount` was not positive, or exceeded `MAX_BOND_AMOUNT`.
   */
  12: {message:"InvalidBondAmount"},
  13: {message:"InvalidChallengeWindow"},
  14: {message:"TooManyResolvers"},
  /**
   * `finalize_reward_bps` was greater than `MAX_FINALIZE_REWARD_BPS` (1000).
   */
  15: {message:"InvalidFinalizeReward"},
  16: {message:"DuplicateResolvers"},
  17: {message:"RotationInProgress"},
  18: {message:"NoRotationProposal"},
  19: {message:"ResolverNotInCommittee"},
  20: {message:"RotationTargetAlreadyResolver"},
  21: {message:"NotProposer"},
  /**
   * The caller is the asserter of the assertion they are trying to dispute.
   * An asserter disputing their own assertion would consume the one dispute
   * slot without any economic risk (they receive both bonds back regardless
   * of the resolver vote), nullifying the bond-forfeiture deterrent.
   */
  22: {message:"SelfDispute"},
  23: {message:"NoAdminRotationProposal"},
  /**
   * `reclaim_stalled_dispute` was called on an assertion whose dispute
   * opened without a stall timeout configured (0 = fallback disabled), or
   * whose disputed_at predates this upgrade and cannot be timed out.
   */
  24: {message:"StallTimeoutNotConfigured"},
  /**
   * `reclaim_stalled_dispute` was called before the stall timeout elapsed
   * since the dispute opened. The assertion still requires normal
   * resolution by the snapshotted committee.
   */
  25: {message:"DisputeNotStalled"},
  /**
   * `set_stall_timeout` was called with a value greater than
   * `MAX_STALL_TIMEOUT_SECS`.
   */
  26: {message:"InvalidStallTimeout"},
  /**
   * The caller is on the snapshotted resolver committee and is also the
   * assertion's asserter or disputer. A party voting on their own case
   * biases (and, on a size-1 committee, determines) the outcome.
   */
  27: {message:"SelfVote"},
  /**
   * The token transfer did not result in the expected balance change.
   */
  28: {message:"TokenTransferMismatch"},
  /**
   * `question` was empty or longer than `MAX_QUESTION_BYTES`, or `source`
   * was longer than `MAX_SOURCE_BYTES`.
   */
  29: {message:"InvalidClaim"},
  /**
   * The assertion exists but was posted with `assert_outcome`, so the
   * contract does not know what it is about.
   */
  30: {message:"ClaimNotFound"}
}


/**
 * Everything a consumer needs to act on an answer, from one call to
 * `get_answer`.
 */
export interface Answer {
  /**
 * The final answer. `None` while the claim can still change, and also
 * when a stalled dispute was reclaimed: `status` is `Resolved` then, and
 * the question has no answer.
 */
answer: Option<boolean>;
  /**
 * When the claim was posted. Compare it with the time of the event before
 * trusting an answer: a claim posted earlier than that was a guess.
 */
asked_at: u64;
  /**
 * The last moment `dispute` is accepted.
 */
challenge_ends_at: u64;
  question: string;
  source: string;
  status: Status;
}

export type Status = {tag: "Pending", values: void} | {tag: "Disputed", values: void} | {tag: "Resolved", values: void};

export type DataKey = {tag: "Admin", values: void} | {tag: "Token", values: void} | {tag: "BondAmount", values: void} | {tag: "ChallengeWindow", values: void} | {tag: "Resolvers", values: void} | {tag: "Assertion", values: readonly [u64]} | {tag: "AssertionEscrow", values: readonly [u64]} | {tag: "NextId", values: void} | {tag: "Paused", values: void} | {tag: "FinalizeRewardBps", values: void} | {tag: "RotationProposal", values: void} | {tag: "AdminRotationProposal", values: void} | {tag: "StallTimeoutSecs", values: void} | {tag: "DisputedAt", values: readonly [u64]} | {tag: "Claim", values: readonly [u64]};






export interface Assertion {
  asserter: string;
  /**
 * The bond amount required to dispute this assertion and the amount
 * paid out to the winning side. Pinned to the live `DataKey::BondAmount`
 * at the moment `assert_outcome` created this assertion; a later
 * `set_bond_amount` call never changes it retroactively. Every payout
 * path (`dispute`, `finalize`, `resolve`) reads this field, never the
 * live `DataKey::BondAmount`, so this guarantee holds structurally.
 */
bond: i128;
  disputer: Option<string>;
  /**
 * The authoritative outcome once the assertion is resolved. `None` while
 * the assertion is still pending or disputed.
 */
final_outcome: Option<boolean>;
  /**
 * Who called `finalize`. `None` until the assertion is finalized via
 * `finalize` (never set for assertions resolved via `resolve`). Always
 * `Some` after `finalize` completes — the caller must authorize the call
 * unconditionally, so this is always a verified address.
 */
finalizer: Option<string>;
  opened_at: u64;
  outcome: boolean;
  /**
 * The resolver committee at the moment this assertion was disputed.
 * Empty until `dispute` is called. Voting and majority are always
 * computed against this snapshot, not the live committee, so an
 * `update_resolvers` call mid-dispute can't change who gets to decide
 * an already-disputed assertion.
 */
resolvers: Array<string>;
  status: Status;
  voted: Array<string>;
  votes_against_outcome: u32;
  votes_for_outcome: u32;
}






/**
 * An in-flight single-slot committee rotation proposed by a current resolver.
 * Decided by a strict majority of the live committee via `vote_rotation`. Only
 * one may be open at a time. See `docs/src/ROTATION_DESIGN.md`.
 */
export interface RotationProposal {
  /**
 * The new resolver to add. Must not already be on the committee.
 */
new_resolver: string;
  /**
 * Resolvers who voted no, to prevent double-voting and detect deadlock.
 */
no: Array<string>;
  /**
 * The current resolver to remove. Must be on the committee when proposed.
 */
old_resolver: string;
  /**
 * The resolver who opened the proposal.
 */
proposed_by: string;
  /**
 * Resolvers who voted yes, to prevent double-voting.
 */
yes: Array<string>;
}








/**
 * A pending deployment-admin rotation. The current admin proposes a target,
 * then that target must authorize `accept_admin` before authority changes.
 */
export interface AdminRotationProposal {
  new_admin: string;
}



export interface Client {
  /**
   * Construct and simulate a dispute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Disputes a pending assertion within the challenge window by matching its bond.
   */
  dispute: ({disputer, id}: {disputer: string, id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a resolve transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * A resolver votes on a disputed assertion. Once a strict majority of
   * the resolver committee agrees, the assertion finalizes: the winning
   * side (asserter if the original outcome stands, disputer otherwise)
   * receives both bonds.
   */
  resolve: ({resolver, id, agrees_with_asserter}: {resolver: string, id: u64, agrees_with_asserter: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Option<boolean>>>>

  /**
   * Construct and simulate a finalize transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Finalizes a pending assertion once its challenge window has elapsed
   * with no dispute. Fails with `Paused` if paused: a paused assertion may
   * have had no real opportunity to be disputed during its challenge
   * window (since `dispute` is also blocked while paused), so it must not
   * be able to finalize uncontested until unpaused. `caller` must
   * authorize the call unconditionally — regardless of whether
   * `finalize_reward_bps` is zero — so the address recorded in
   * `Assertion.finalizer` and the `Finalized` event is always a verified
   * caller and cannot be spoofed. When `finalize_reward_bps` is non-zero,
   * `caller` also receives `bond * finalize_reward_bps / 10_000` tokens as
   * an incentive for prompt finalization and the asserter receives the
   * remainder; when it is zero the full bond is returned to the asserter
   * and no reward is paid. Returns the asserted outcome.
   */
  finalize: ({caller, id}: {caller: string, id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<boolean>>>

  /**
   * Construct and simulate a get_answer transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Reads a question and its answer in one call. `answer` is `Some` only once
   * the assertion is final.
   * 
   * Fails with `AssertionNotFound` for an unknown id, and with
   * `ClaimNotFound` for an assertion posted without a question.
   */
  get_answer: ({id}: {id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Answer>>>

  /**
   * Construct and simulate a initialize transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Initializes the contract. `resolvers` must have an odd length so a
   * simple majority vote can never tie. Size-1 is legal. Combined with
   * `SelfVote` and the default stall timeout of 0, a dispute whose sole
   * resolver is also a party cannot reach a majority and cannot be
   * reclaimed — a documented liveness trade-off, not a hidden hole.
   * `finalize_reward_bps` sets the fraction of the bond (in basis
   * points, 0–1000) paid to whoever calls `finalize` as an incentive
   * for prompt finalization; 0 disables the reward entirely and
   * preserves the original behavior where the full bond is returned to
   * the asserter. Requires the signature of the admin `__constructor`
   * fixed at deploy time (this call takes no `admin` parameter of its
   * own; see `__constructor`'s doc comment for why). Fails with
   * `AlreadyInitialized` if called twice.
   * 
   * `set_paused`/`set_bond_amount`/`update_resolvers` are callable
   * before this too, harmlessly: this overwrites their state anyway.
   */
  initialize: ({token, bond_amount, challenge_window_secs, resolvers, finalize_reward_bps}: {token: string, bond_amount: i128, challenge_window_secs: u64, resolvers: Array<string>, finalize_reward_bps: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_paused transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pauses or unpauses new assertions, disputes, resolver votes, and
   * finalization. A pending assertion may have had no real opportunity to
   * be disputed during its challenge window if that window overlapped a
   * pause, so `finalize` is blocked too rather than letting it finalize
   * uncontested; it becomes callable again once unpaused. Only callable by
   * the admin fixed at `__constructor`, so this succeeds as soon as the
   * contract has been deployed, even before `initialize` is ever called;
   * a pause set this early is discarded the moment `initialize` runs,
   * since it unconditionally sets `DataKey::Paused` to `false`.
   */
  set_paused: ({paused}: {paused: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a accept_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Completes the pending deployment-admin rotation. The proposed address
   * must authorize this call, so a current admin cannot complete a rotation
   * without the new admin's consent. Fails when no proposal exists.
   */
  accept_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a assert_claim transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Posts a bonded answer to a yes/no question and stores the question next
   * to it. Returns the new assertion id, which works with `dispute`,
   * `resolve`, and `finalize` like any other.
   * 
   * `asserter` signs the text along with the answer, and nothing can change
   * it afterwards. The same question may be posted more than once, so a
   * consumer must decide which id it accepts; see INTEGRATION.md.
   * 
   * Fails with `InvalidClaim` if `question` is empty or either text is over
   * its limit.
   */
  assert_claim: ({asserter, question, source, outcome}: {asserter: string, question: string, source: string, outcome: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a propose_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Proposes a deployment-admin rotation. Only the current admin may
   * authorize the proposal; authority remains unchanged until the proposed
   * address calls `accept_admin`.
   */
  propose_admin: ({new_admin}: {new_admin: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a vote_rotation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * A resolver votes on the open rotation proposal. `approve` records a yes or
   * no (both prevent re-voting). Once yes-votes reach a strict majority of the
   * live committee, the rotation executes immediately: `old_resolver` is swapped
   * for `new_resolver` in the live committee, and the proposal is cleared.
   * If the remaining unvoted resolvers can no longer supply enough yes-votes to
   * reach a majority, the proposal is cancelled automatically (deadlock guard).
   * Returns `Some(true)` if the rotation executed, `Some(false)` if it was
   * auto-cancelled as dead, and `None` if the proposal remains open.
   */
  vote_rotation: ({resolver, approve}: {resolver: string, approve: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Option<boolean>>>>

  /**
   * Construct and simulate a assert_outcome transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Posts a bonded claim about an outcome. Returns the new assertion id.
   * 
   * The contract does not learn what the claim is about: the caller has to
   * keep that mapping. Use `assert_claim` to record the question on-chain.
   */
  assert_outcome: ({asserter, outcome}: {asserter: string, outcome: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a cancel_rotation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Cancels the open rotation proposal. The proposer may cancel at any time.
   * Any current resolver may also cancel once the proposal can no longer reach
   * a majority (deadlock guard), so a lost proposer key can't permanently
   * block rotation. Emits `RotationCancelled`.
   */
  cancel_rotation: ({resolver}: {resolver: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_bond_amount transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Updates the bond amount required for assertions created from this
   * point on. Only callable by the admin fixed at `__constructor`, validated
   * against the same bounds `initialize` already enforces
   * (`new_bond_amount > 0`, `new_bond_amount <= MAX_BOND_AMOUNT`).
   * Pause-exempt, like `update_resolvers` and `set_paused`.
   * 
   * This only affects assertions created after the change: `Assertion.bond`
   * pins the bond amount at the moment `assert_outcome` creates the
   * assertion, and every payout path (`dispute`, `finalize`, `resolve`)
   * reads `assertion.bond`, never the live `DataKey::BondAmount`. An
   * already-open assertion's payout is therefore unaffected by a later
   * `set_bond_amount` call.
   * 
   * Callable before `initialize` too (`admin` is fixed by
   * `__constructor`), but a value set that early is discarded once
   * `initialize` runs, since it unconditionally overwrites
   * `DataKey::BondAmount`. Fails with `InvalidBondAmount` if
   * `new_bond_amount` is zero, negative, or greater than
   * `MAX_BOND_AMOUNT`.
   */
  set_bond_amount: ({new_bond_amount}: {new_bond_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a propose_rotation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Proposes a single-slot committee rotation: remove `old_resolver` (must be
   * a current resolver) and add `new_resolver` (must not already be one). Only
   * a current resolver may propose, and only one rotation may be open at a
   * time. The proposal is decided by a strict majority of the live committee
   * (the same threshold used to resolve disputes) via `vote_rotation`. The
   * committee written on execution is the same `Resolvers` slot `update_resolvers`
   * writes, so a rotation has no effect on disputes already open (their
   * committee was snapshotted at `dispute` time). Pause-exempt, like
   * `update_resolvers`.
   */
  propose_rotation: ({resolver, old_resolver, new_resolver}: {resolver: string, old_resolver: string, new_resolver: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a update_resolvers transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Replaces the resolver committee. Only callable by the admin fixed at
   * `__constructor`. `new_resolvers` must have an odd length so a simple
   * majority vote can never tie. Callable even while paused, so a
   * compromised committee can be replaced without waiting to unpause.
   * 
   * This is the emergency override path. It supersedes any in-flight
   * self-rotation vote: an open `RotationProposal` is cleared (emitting
   * `RotationCancelled` when one was present), so a proposal can never
   * execute against a committee it wasn't built for. Day-to-day committee
   * changes go through `propose_rotation` / `vote_rotation` instead.
   * 
   * `admin` is fixed by `__constructor`, not `initialize`, so this
   * succeeds as soon as the contract has been deployed, even before
   * `initialize` is ever called; a committee set this early is discarded
   * the moment `initialize` runs, since it unconditionally sets
   * `DataKey::Resolvers` to its own parameter.
   */
  update_resolvers: ({new_resolvers}: {new_resolvers: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_stall_timeout transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Configures the stalled-dispute timeout (#166). After a `dispute`
   * has been open for `stall_timeout_secs` without `resolve` reaching a
   * strict majority, `reclaim_stalled_dispute` becomes callable by anyone
   * and returns both bonds to their original owners with no winner.
   * 
   * `0` disables the fallback (the pre-#166 behavior): bonds of a
   * stalled dispute can then remain frozen indefinitely. Pause-exempt,
   * like `set_bond_amount`: a stall timeout that lapses across a pause
   * costs nothing — the fallback pays no one and no reward applies —
   * but `reclaim_stalled_dispute` itself is blocked while paused so a
   * paused deployment cannot be drained by the fallback racing a normal
   * `resolve` that never got a chance to act.
   * 
   * The timeout only applies to assertions disputed after this upgrade:
   * their `disputed_at` is pinned by `dispute`. Assertions disputed
   * before the upgrade (or while no timeout was configured) have
   * `disputed_at == None` and are never reclaimable, since a timeout
   * configured after the fact would retroactively apply to d
   */
  set_stall_timeout: ({stall_timeout_secs}: {stall_timeout_secs: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_assertion_state transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_assertion_state: ({id}: {id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Assertion>>>

  /**
   * Construct and simulate a reclaim_stalled_dispute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Permissionless liveness fallback for a stalled dispute (#166).
   * Callable by anyone once the deployment's stall timeout has elapsed
   * since the dispute opened without `resolve` reaching a strict
   * majority. Returns both bonds to their original owners — the
   * asserter gets their bond back, the disputer gets their bond back —
   * with no winner and no forfeiture.
   * 
   * Outcome rule (confirmed with the maintainer): no-winner, not
   * default-to-asserted. The disputer did contest the claim; the process
   * broke down because the committee failed, not because the challenge
   * was weak. Defaulting to the asserted outcome would forfeit the
   * disputer's bond over a dispute never adjudicated, and would hand the
   * asserter an incentive to stall the committee (bribe, DoS, wait out
   * unresponsive resolvers) since stalling would win the case for free.
   * No-winner removes that incentive: stalling benefits nobody.
   * 
   * The assertion ends in `Status::Resolved` with `final_outcome: None`,
   * which no existing reader can confuse with a majority outcome: every
   * pre-#
   */
  reclaim_stalled_dispute: ({caller, id}: {caller: string, id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {admin}: {admin: string},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({admin}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAQAAAMBXaGF0IGFuIGFzc2VydGlvbiBpcyBhYm91dCwgaW4gcGxhaW4gd29yZHMuIFdyaXR0ZW4gb25jZSBieQpgYXNzZXJ0X2NsYWltYCBhbmQgbmV2ZXIgY2hhbmdlZCwgc28gZXZlcnlvbmUgd2hvIHJlYWRzLCBkaXNwdXRlcywgb3Igdm90ZXMKb24gdGhlIGFzc2VydGlvbiBzZWVzIHRoZSBzYW1lIHRleHQgdGhlIGFzc2VydGVyIHNpZ25lZC4AAAAAAAAABUNsYWltAAAAAAAAAgAAAEZBIHllcy9ubyBxdWVzdGlvbi4gYEFzc2VydGlvbi5vdXRjb21lYCBpcyB0aGUgYXNzZXJ0ZXIncyBhbnN3ZXIgdG8gaXQuAAAAAAAIcXVlc3Rpb24AAAAQAAAAildoZXJlIGFueW9uZSBjYW4gY2hlY2sgdGhlIGFuc3dlcjogYSBVUkwsIG9yIHRoZSBuYW1lIG9mIGEgcHVibGljYXRpb24uCkVtcHR5IHdoZW4gdGhlIGFzc2VydGVyIGdhdmUgbm9uZS4gTmV2ZXIgdmVyaWZpZWQgYnkgdGhlIGNvbnRyYWN0LgAAAAAABnNvdXJjZQAAAAAAEA==",
        "AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAAHgAAAAAAAAASQWxyZWFkeUluaXRpYWxpemVkAAAAAAABAAAAAAAAAA5Ob3RJbml0aWFsaXplZAAAAAAAAgAAAAAAAAAUSW52YWxpZFJlc29sdmVyQ291bnQAAAADAAAAAAAAABFBc3NlcnRpb25Ob3RGb3VuZAAAAAAAAAQAAAAAAAAACk5vdFBlbmRpbmcAAAAAAAUAAAAAAAAAC05vdERpc3B1dGVkAAAAAAYAAAAAAAAAFUNoYWxsZW5nZVdpbmRvd0Nsb3NlZAAAAAAAAAcAAAAAAAAAE0NoYWxsZW5nZVdpbmRvd09wZW4AAAAACAAAAAAAAAAMTm90QVJlc29sdmVyAAAACQAAAAAAAAAMQWxyZWFkeVZvdGVkAAAACgAAAAAAAAAGUGF1c2VkAAAAAAALAAAAPmBib25kX2Ftb3VudGAgd2FzIG5vdCBwb3NpdGl2ZSwgb3IgZXhjZWVkZWQgYE1BWF9CT05EX0FNT1VOVGAuAAAAAAARSW52YWxpZEJvbmRBbW91bnQAAAAAAAAMAAAAAAAAABZJbnZhbGlkQ2hhbGxlbmdlV2luZG93AAAAAAANAAAAAAAAABBUb29NYW55UmVzb2x2ZXJzAAAADgAAAEhgZmluYWxpemVfcmV3YXJkX2Jwc2Agd2FzIGdyZWF0ZXIgdGhhbiBgTUFYX0ZJTkFMSVpFX1JFV0FSRF9CUFNgICgxMDAwKS4AAAAVSW52YWxpZEZpbmFsaXplUmV3YXJkAAAAAAAADwAAAAAAAAASRHVwbGljYXRlUmVzb2x2ZXJzAAAAAAAQAAAAAAAAABJSb3RhdGlvbkluUHJvZ3Jlc3MAAAAAABEAAAAAAAAAEk5vUm90YXRpb25Qcm9wb3NhbAAAAAAAEgAAAAAAAAAWUmVzb2x2ZXJOb3RJbkNvbW1pdHRlZQAAAAAAEwAAAAAAAAAdUm90YXRpb25UYXJnZXRBbHJlYWR5UmVzb2x2ZXIAAAAAAAAUAAAAAAAAAAtOb3RQcm9wb3NlcgAAAAAVAAABGFRoZSBjYWxsZXIgaXMgdGhlIGFzc2VydGVyIG9mIHRoZSBhc3NlcnRpb24gdGhleSBhcmUgdHJ5aW5nIHRvIGRpc3B1dGUuCkFuIGFzc2VydGVyIGRpc3B1dGluZyB0aGVpciBvd24gYXNzZXJ0aW9uIHdvdWxkIGNvbnN1bWUgdGhlIG9uZSBkaXNwdXRlCnNsb3Qgd2l0aG91dCBhbnkgZWNvbm9taWMgcmlzayAodGhleSByZWNlaXZlIGJvdGggYm9uZHMgYmFjayByZWdhcmRsZXNzCm9mIHRoZSByZXNvbHZlciB2b3RlKSwgbnVsbGlmeWluZyB0aGUgYm9uZC1mb3JmZWl0dXJlIGRldGVycmVudC4AAAALU2VsZkRpc3B1dGUAAAAAFgAAAAAAAAAXTm9BZG1pblJvdGF0aW9uUHJvcG9zYWwAAAAAFwAAAMlgcmVjbGFpbV9zdGFsbGVkX2Rpc3B1dGVgIHdhcyBjYWxsZWQgb24gYW4gYXNzZXJ0aW9uIHdob3NlIGRpc3B1dGUKb3BlbmVkIHdpdGhvdXQgYSBzdGFsbCB0aW1lb3V0IGNvbmZpZ3VyZWQgKDAgPSBmYWxsYmFjayBkaXNhYmxlZCksIG9yCndob3NlIGRpc3B1dGVkX2F0IHByZWRhdGVzIHRoaXMgdXBncmFkZSBhbmQgY2Fubm90IGJlIHRpbWVkIG91dC4AAAAAAAAZU3RhbGxUaW1lb3V0Tm90Q29uZmlndXJlZAAAAAAAABgAAACsYHJlY2xhaW1fc3RhbGxlZF9kaXNwdXRlYCB3YXMgY2FsbGVkIGJlZm9yZSB0aGUgc3RhbGwgdGltZW91dCBlbGFwc2VkCnNpbmNlIHRoZSBkaXNwdXRlIG9wZW5lZC4gVGhlIGFzc2VydGlvbiBzdGlsbCByZXF1aXJlcyBub3JtYWwKcmVzb2x1dGlvbiBieSB0aGUgc25hcHNob3R0ZWQgY29tbWl0dGVlLgAAABFEaXNwdXRlTm90U3RhbGxlZAAAAAAAABkAAABSYHNldF9zdGFsbF90aW1lb3V0YCB3YXMgY2FsbGVkIHdpdGggYSB2YWx1ZSBncmVhdGVyIHRoYW4KYE1BWF9TVEFMTF9USU1FT1VUX1NFQ1NgLgAAAAAAE0ludmFsaWRTdGFsbFRpbWVvdXQAAAAAGgAAAMNUaGUgY2FsbGVyIGlzIG9uIHRoZSBzbmFwc2hvdHRlZCByZXNvbHZlciBjb21taXR0ZWUgYW5kIGlzIGFsc28gdGhlCmFzc2VydGlvbidzIGFzc2VydGVyIG9yIGRpc3B1dGVyLiBBIHBhcnR5IHZvdGluZyBvbiB0aGVpciBvd24gY2FzZQpiaWFzZXMgKGFuZCwgb24gYSBzaXplLTEgY29tbWl0dGVlLCBkZXRlcm1pbmVzKSB0aGUgb3V0Y29tZS4AAAAACFNlbGZWb3RlAAAAGwAAAEFUaGUgdG9rZW4gdHJhbnNmZXIgZGlkIG5vdCByZXN1bHQgaW4gdGhlIGV4cGVjdGVkIGJhbGFuY2UgY2hhbmdlLgAAAAAAABVUb2tlblRyYW5zZmVyTWlzbWF0Y2gAAAAAAAAcAAAAaWBxdWVzdGlvbmAgd2FzIGVtcHR5IG9yIGxvbmdlciB0aGFuIGBNQVhfUVVFU1RJT05fQllURVNgLCBvciBgc291cmNlYAp3YXMgbG9uZ2VyIHRoYW4gYE1BWF9TT1VSQ0VfQllURVNgLgAAAAAAAAxJbnZhbGlkQ2xhaW0AAAAdAAAAalRoZSBhc3NlcnRpb24gZXhpc3RzIGJ1dCB3YXMgcG9zdGVkIHdpdGggYGFzc2VydF9vdXRjb21lYCwgc28gdGhlCmNvbnRyYWN0IGRvZXMgbm90IGtub3cgd2hhdCBpdCBpcyBhYm91dC4AAAAAAA1DbGFpbU5vdEZvdW5kAAAAAAAAHg==",
        "AAAAAQAAAE9FdmVyeXRoaW5nIGEgY29uc3VtZXIgbmVlZHMgdG8gYWN0IG9uIGFuIGFuc3dlciwgZnJvbSBvbmUgY2FsbCB0bwpgZ2V0X2Fuc3dlcmAuAAAAAAAAAAAGQW5zd2VyAAAAAAAGAAAAplRoZSBmaW5hbCBhbnN3ZXIuIGBOb25lYCB3aGlsZSB0aGUgY2xhaW0gY2FuIHN0aWxsIGNoYW5nZSwgYW5kIGFsc28Kd2hlbiBhIHN0YWxsZWQgZGlzcHV0ZSB3YXMgcmVjbGFpbWVkOiBgc3RhdHVzYCBpcyBgUmVzb2x2ZWRgIHRoZW4sIGFuZAp0aGUgcXVlc3Rpb24gaGFzIG5vIGFuc3dlci4AAAAAAAZhbnN3ZXIAAAAAA+gAAAABAAAAiVdoZW4gdGhlIGNsYWltIHdhcyBwb3N0ZWQuIENvbXBhcmUgaXQgd2l0aCB0aGUgdGltZSBvZiB0aGUgZXZlbnQgYmVmb3JlCnRydXN0aW5nIGFuIGFuc3dlcjogYSBjbGFpbSBwb3N0ZWQgZWFybGllciB0aGFuIHRoYXQgd2FzIGEgZ3Vlc3MuAAAAAAAACGFza2VkX2F0AAAABgAAACZUaGUgbGFzdCBtb21lbnQgYGRpc3B1dGVgIGlzIGFjY2VwdGVkLgAAAAAAEWNoYWxsZW5nZV9lbmRzX2F0AAAAAAAABgAAAAAAAAAIcXVlc3Rpb24AAAAQAAAAAAAAAAZzb3VyY2UAAAAAABAAAAAAAAAABnN0YXR1cwAAAAAH0AAAAAZTdGF0dXMAAA==",
        "AAAAAgAAAAAAAAAAAAAABlN0YXR1cwAAAAAAAwAAAAAAAAAAAAAAB1BlbmRpbmcAAAAAAAAAAAAAAAAIRGlzcHV0ZWQAAAAAAAAAAAAAAAhSZXNvbHZlZA==",
        "AAAAAgAAAAAAAAAAAAAAB0RhdGFLZXkAAAAADwAAAAAAAAAAAAAABUFkbWluAAAAAAAAAAAAAAAAAAAFVG9rZW4AAAAAAAAAAAAAAAAAAApCb25kQW1vdW50AAAAAAAAAAAAAAAAAA9DaGFsbGVuZ2VXaW5kb3cAAAAAAAAAAAAAAAAJUmVzb2x2ZXJzAAAAAAAAAQAAAAAAAAAJQXNzZXJ0aW9uAAAAAAAAAQAAAAYAAAABAAAAAAAAAA9Bc3NlcnRpb25Fc2Nyb3cAAAAAAQAAAAYAAAAAAAAAAAAAAAZOZXh0SWQAAAAAAAAAAAAAAAAABlBhdXNlZAAAAAAAAAAAAMhCYXNpcyBwb2ludHMgKDDigJMxMDAwKSBvZiB0aGUgYm9uZCBwYWlkIHRvIHdob2V2ZXIgY2FsbHMgYGZpbmFsaXplYCBhcwphbiBpbmNlbnRpdmUgZm9yIHByb21wdCBmaW5hbGl6YXRpb24uIDAgbWVhbnMgbm8gcmV3YXJkIGlzIHRha2VuOyB0aGUKZnVsbCBib25kIGlzIHJldHVybmVkIHRvIHRoZSBhc3NlcnRlciAob3JpZ2luYWwgYmVoYXZpb3IpLgAAABFGaW5hbGl6ZVJld2FyZEJwcwAAAAAAAAAAAAAAAAAAEFJvdGF0aW9uUHJvcG9zYWwAAAAAAAAAAAAAABVBZG1pblJvdGF0aW9uUHJvcG9zYWwAAAAAAAAAAAABR1NlY29uZHMgYWZ0ZXIgYGRpc3B1dGVgIG9wZW5zIGR1cmluZyB3aGljaCBgcmVzb2x2ZWAgbXVzdCByZWFjaCBhCnN0cmljdCBtYWpvcml0eSBiZWZvcmUgYHJlY2xhaW1fc3RhbGxlZF9kaXNwdXRlYCBiZWNvbWVzIGNhbGxhYmxlLgpVbnNldCBtZWFucyAwOiB0aGUgc3RhbGxlZC1kaXNwdXRlIGZhbGxiYWNrIGlzIGRpc2FibGVkIGVudGlyZWx5LCBubwpwZXJtaXNzaW9ubGVzcyByZWNvdmVyeSBwYXRoIGV4aXN0cyBhbmQgYm9uZHMgY2FuIHJlbWFpbiBmcm96ZW4KaW5kZWZpbml0ZWx5LCB0aGUgcHJlLSMxNjYgYmVoYXZpb3IuIFNlZSBgc2V0X3N0YWxsX3RpbWVvdXRgLgAAAAAQU3RhbGxUaW1lb3V0U2VjcwAAAAEAAAFRV2hlbiBgZGlzcHV0ZWAgd2FzIGNhbGxlZCBmb3IgYXNzZXJ0aW9uIGB1NjRgLiBLZXB0IGFzIGEgc2VwYXJhdGUKc3RvcmFnZSBrZXkgcmF0aGVyIHRoYW4gYSBmaWVsZCBvbiBgQXNzZXJ0aW9uYCBzbyBhZGRpbmcgaXQgZG9lcyBub3QKYnJlYWsgZGVjb2Rpbmcgb2YgYXNzZXJ0aW9ucyBhbHJlYWR5IHBlcnNpc3RlZCBiZWZvcmUgdGhpcyB1cGdyYWRlCigjMTg0KS4gYE5vbmVgIG1lYW5zIHRoZSBhc3NlcnRpb24gd2FzIGRpc3B1dGVkIGJlZm9yZSB0aGlzIHVwZ3JhZGUKb3IgaXMgc3RpbGwgcGVuZGluZzsgYFNvbWUodHMpYCBpcyB0aGUgbGVkZ2VyIHRpbWVzdGFtcCBhdCBkaXNwdXRlLgAAAAAAAApEaXNwdXRlZEF0AAAAAAABAAAABgAAAAEAAACpVGhlIHF1ZXN0aW9uIGJlaGluZCBhc3NlcnRpb24gYHU2NGAuIEEgc2VwYXJhdGUga2V5IGZvciB0aGUgc2FtZSByZWFzb24KYXMgYERpc3B1dGVkQXRgOiBgQXNzZXJ0aW9uYCBrZWVwcyBpdHMgc2hhcGUuIEFic2VudCBmb3IgYXNzZXJ0aW9ucwpwb3N0ZWQgd2l0aCBgYXNzZXJ0X291dGNvbWVgLgAAAAAAAAVDbGFpbQAAAAAAAAEAAAAG",
        "AAAAAAAAAE5EaXNwdXRlcyBhIHBlbmRpbmcgYXNzZXJ0aW9uIHdpdGhpbiB0aGUgY2hhbGxlbmdlIHdpbmRvdyBieSBtYXRjaGluZyBpdHMgYm9uZC4AAAAAAAdkaXNwdXRlAAAAAAIAAAAAAAAACGRpc3B1dGVyAAAAEwAAAAAAAAACaWQAAAAAAAYAAAABAAAD6QAAAAIAAAAD",
        "AAAAAAAAAN9BIHJlc29sdmVyIHZvdGVzIG9uIGEgZGlzcHV0ZWQgYXNzZXJ0aW9uLiBPbmNlIGEgc3RyaWN0IG1ham9yaXR5IG9mCnRoZSByZXNvbHZlciBjb21taXR0ZWUgYWdyZWVzLCB0aGUgYXNzZXJ0aW9uIGZpbmFsaXplczogdGhlIHdpbm5pbmcKc2lkZSAoYXNzZXJ0ZXIgaWYgdGhlIG9yaWdpbmFsIG91dGNvbWUgc3RhbmRzLCBkaXNwdXRlciBvdGhlcndpc2UpCnJlY2VpdmVzIGJvdGggYm9uZHMuAAAAAAdyZXNvbHZlAAAAAAMAAAAAAAAACHJlc29sdmVyAAAAEwAAAAAAAAACaWQAAAAAAAYAAAAAAAAAFGFncmVlc193aXRoX2Fzc2VydGVyAAAAAQAAAAEAAAPpAAAD6AAAAAEAAAAD",
        "AAAABQAAAH1QdWJsaXNoZWQgYnkgYGFzc2VydF9jbGFpbWAgcmlnaHQgYWZ0ZXIgYEFzc2VydGVkYCwgc28gYW4gaW5kZXhlciBjYW4gc2hvdwp3aGF0IHRoZSBhc3NlcnRpb24gaXMgYWJvdXQgd2l0aG91dCBhIHNlY29uZCByZWFkLgAAAAAAAAAAAAAHQ2xhaW1lZAAAAAABAAAAB2NsYWltZWQAAAAAAwAAAAAAAAACaWQAAAAAAAYAAAABAAAAAAAAAAhxdWVzdGlvbgAAABAAAAAAAAAAAAAAAAZzb3VyY2UAAAAAABAAAAAAAAAAAg==",
        "AAAAAAAAA1hGaW5hbGl6ZXMgYSBwZW5kaW5nIGFzc2VydGlvbiBvbmNlIGl0cyBjaGFsbGVuZ2Ugd2luZG93IGhhcyBlbGFwc2VkCndpdGggbm8gZGlzcHV0ZS4gRmFpbHMgd2l0aCBgUGF1c2VkYCBpZiBwYXVzZWQ6IGEgcGF1c2VkIGFzc2VydGlvbiBtYXkKaGF2ZSBoYWQgbm8gcmVhbCBvcHBvcnR1bml0eSB0byBiZSBkaXNwdXRlZCBkdXJpbmcgaXRzIGNoYWxsZW5nZQp3aW5kb3cgKHNpbmNlIGBkaXNwdXRlYCBpcyBhbHNvIGJsb2NrZWQgd2hpbGUgcGF1c2VkKSwgc28gaXQgbXVzdCBub3QKYmUgYWJsZSB0byBmaW5hbGl6ZSB1bmNvbnRlc3RlZCB1bnRpbCB1bnBhdXNlZC4gYGNhbGxlcmAgbXVzdAphdXRob3JpemUgdGhlIGNhbGwgdW5jb25kaXRpb25hbGx5IOKAlCByZWdhcmRsZXNzIG9mIHdoZXRoZXIKYGZpbmFsaXplX3Jld2FyZF9icHNgIGlzIHplcm8g4oCUIHNvIHRoZSBhZGRyZXNzIHJlY29yZGVkIGluCmBBc3NlcnRpb24uZmluYWxpemVyYCBhbmQgdGhlIGBGaW5hbGl6ZWRgIGV2ZW50IGlzIGFsd2F5cyBhIHZlcmlmaWVkCmNhbGxlciBhbmQgY2Fubm90IGJlIHNwb29mZWQuIFdoZW4gYGZpbmFsaXplX3Jld2FyZF9icHNgIGlzIG5vbi16ZXJvLApgY2FsbGVyYCBhbHNvIHJlY2VpdmVzIGBib25kICogZmluYWxpemVfcmV3YXJkX2JwcyAvIDEwXzAwMGAgdG9rZW5zIGFzCmFuIGluY2VudGl2ZSBmb3IgcHJvbXB0IGZpbmFsaXphdGlvbiBhbmQgdGhlIGFzc2VydGVyIHJlY2VpdmVzIHRoZQpyZW1haW5kZXI7IHdoZW4gaXQgaXMgemVybyB0aGUgZnVsbCBib25kIGlzIHJldHVybmVkIHRvIHRoZSBhc3NlcnRlcgphbmQgbm8gcmV3YXJkIGlzIHBhaWQuIFJldHVybnMgdGhlIGFzc2VydGVkIG91dGNvbWUuAAAACGZpbmFsaXplAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAJpZAAAAAAABgAAAAEAAAPpAAAAAQAAAAM=",
        "AAAABQAAAAAAAAAAAAAACEFzc2VydGVkAAAAAQAAAAhhc3NlcnRlZAAAAAMAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAIYXNzZXJ0ZXIAAAATAAAAAAAAAAAAAAAHb3V0Y29tZQAAAAABAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAACERpc3B1dGVkAAAAAQAAAAhkaXNwdXRlZAAAAAIAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAIZGlzcHV0ZXIAAAATAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAACFJlc29sdmVkAAAAAQAAAAhyZXNvbHZlZAAAAAIAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAHb3V0Y29tZQAAAAABAAAAAAAAAAI=",
        "AAAAAQAAAAAAAAAAAAAACUFzc2VydGlvbgAAAAAAAAwAAAAAAAAACGFzc2VydGVyAAAAEwAAAZFUaGUgYm9uZCBhbW91bnQgcmVxdWlyZWQgdG8gZGlzcHV0ZSB0aGlzIGFzc2VydGlvbiBhbmQgdGhlIGFtb3VudApwYWlkIG91dCB0byB0aGUgd2lubmluZyBzaWRlLiBQaW5uZWQgdG8gdGhlIGxpdmUgYERhdGFLZXk6OkJvbmRBbW91bnRgCmF0IHRoZSBtb21lbnQgYGFzc2VydF9vdXRjb21lYCBjcmVhdGVkIHRoaXMgYXNzZXJ0aW9uOyBhIGxhdGVyCmBzZXRfYm9uZF9hbW91bnRgIGNhbGwgbmV2ZXIgY2hhbmdlcyBpdCByZXRyb2FjdGl2ZWx5LiBFdmVyeSBwYXlvdXQKcGF0aCAoYGRpc3B1dGVgLCBgZmluYWxpemVgLCBgcmVzb2x2ZWApIHJlYWRzIHRoaXMgZmllbGQsIG5ldmVyIHRoZQpsaXZlIGBEYXRhS2V5OjpCb25kQW1vdW50YCwgc28gdGhpcyBndWFyYW50ZWUgaG9sZHMgc3RydWN0dXJhbGx5LgAAAAAAAARib25kAAAACwAAAAAAAAAIZGlzcHV0ZXIAAAPoAAAAEwAAAHJUaGUgYXV0aG9yaXRhdGl2ZSBvdXRjb21lIG9uY2UgdGhlIGFzc2VydGlvbiBpcyByZXNvbHZlZC4gYE5vbmVgIHdoaWxlCnRoZSBhc3NlcnRpb24gaXMgc3RpbGwgcGVuZGluZyBvciBkaXNwdXRlZC4AAAAAAA1maW5hbF9vdXRjb21lAAAAAAAD6AAAAAEAAAEHV2hvIGNhbGxlZCBgZmluYWxpemVgLiBgTm9uZWAgdW50aWwgdGhlIGFzc2VydGlvbiBpcyBmaW5hbGl6ZWQgdmlhCmBmaW5hbGl6ZWAgKG5ldmVyIHNldCBmb3IgYXNzZXJ0aW9ucyByZXNvbHZlZCB2aWEgYHJlc29sdmVgKS4gQWx3YXlzCmBTb21lYCBhZnRlciBgZmluYWxpemVgIGNvbXBsZXRlcyDigJQgdGhlIGNhbGxlciBtdXN0IGF1dGhvcml6ZSB0aGUgY2FsbAp1bmNvbmRpdGlvbmFsbHksIHNvIHRoaXMgaXMgYWx3YXlzIGEgdmVyaWZpZWQgYWRkcmVzcy4AAAAACWZpbmFsaXplcgAAAAAAA+gAAAATAAAAAAAAAAlvcGVuZWRfYXQAAAAAAAAGAAAAAAAAAAdvdXRjb21lAAAAAAEAAAEiVGhlIHJlc29sdmVyIGNvbW1pdHRlZSBhdCB0aGUgbW9tZW50IHRoaXMgYXNzZXJ0aW9uIHdhcyBkaXNwdXRlZC4KRW1wdHkgdW50aWwgYGRpc3B1dGVgIGlzIGNhbGxlZC4gVm90aW5nIGFuZCBtYWpvcml0eSBhcmUgYWx3YXlzCmNvbXB1dGVkIGFnYWluc3QgdGhpcyBzbmFwc2hvdCwgbm90IHRoZSBsaXZlIGNvbW1pdHRlZSwgc28gYW4KYHVwZGF0ZV9yZXNvbHZlcnNgIGNhbGwgbWlkLWRpc3B1dGUgY2FuJ3QgY2hhbmdlIHdobyBnZXRzIHRvIGRlY2lkZQphbiBhbHJlYWR5LWRpc3B1dGVkIGFzc2VydGlvbi4AAAAAAAlyZXNvbHZlcnMAAAAAAAPqAAAAEwAAAAAAAAAGc3RhdHVzAAAAAAfQAAAABlN0YXR1cwAAAAAAAAAAAAV2b3RlZAAAAAAAA+oAAAATAAAAAAAAABV2b3Rlc19hZ2FpbnN0X291dGNvbWUAAAAAAAAEAAAAAAAAABF2b3Rlc19mb3Jfb3V0Y29tZQAAAAAAAAQ=",
        "AAAABQAAAAAAAAAAAAAACUZpbmFsaXplZAAAAAAAAAEAAAAJZmluYWxpemVkAAAAAAAABAAAAAAAAAACaWQAAAAAAAYAAAABAAAAAAAAAAdvdXRjb21lAAAAAAEAAAAAAAAAt1dobyBjYWxsZWQgYGZpbmFsaXplYC4gQWx3YXlzIGEgdmVyaWZpZWQgYWRkcmVzcyDigJQgYGZpbmFsaXplYCByZXF1aXJlcwp0aGUgY2FsbGVyJ3MgYXV0aCB1bmNvbmRpdGlvbmFsbHksIHNvIHRoaXMgdmFsdWUgaXMgdHJ1c3R3b3J0aHkKcmVnYXJkbGVzcyBvZiB3aGV0aGVyIGEgcmV3YXJkIHdhcyBjb25maWd1cmVkLgAAAAAJZmluYWxpemVyAAAAAAAAEwAAAAAAAABqSG93IG1hbnkgdG9rZW5zIHdlcmUgcGFpZCB0byB0aGUgZmluYWxpemVyIGFzIGEgcmV3YXJkICgwIHdoZW4KYGZpbmFsaXplX3Jld2FyZF9icHNgIHdhcyBjb25maWd1cmVkIGFzIDApLgAAAAAABnJld2FyZAAAAAAACwAAAAAAAAAC",
        "AAAAAAAAANlSZWFkcyBhIHF1ZXN0aW9uIGFuZCBpdHMgYW5zd2VyIGluIG9uZSBjYWxsLiBgYW5zd2VyYCBpcyBgU29tZWAgb25seSBvbmNlCnRoZSBhc3NlcnRpb24gaXMgZmluYWwuCgpGYWlscyB3aXRoIGBBc3NlcnRpb25Ob3RGb3VuZGAgZm9yIGFuIHVua25vd24gaWQsIGFuZCB3aXRoCmBDbGFpbU5vdEZvdW5kYCBmb3IgYW4gYXNzZXJ0aW9uIHBvc3RlZCB3aXRob3V0IGEgcXVlc3Rpb24uAAAAAAAACmdldF9hbnN3ZXIAAAAAAAEAAAAAAAAAAmlkAAAAAAAGAAAAAQAAA+kAAAfQAAAABkFuc3dlcgAAAAAAAw==",
        "AAAAAAAAA7FJbml0aWFsaXplcyB0aGUgY29udHJhY3QuIGByZXNvbHZlcnNgIG11c3QgaGF2ZSBhbiBvZGQgbGVuZ3RoIHNvIGEKc2ltcGxlIG1ham9yaXR5IHZvdGUgY2FuIG5ldmVyIHRpZS4gU2l6ZS0xIGlzIGxlZ2FsLiBDb21iaW5lZCB3aXRoCmBTZWxmVm90ZWAgYW5kIHRoZSBkZWZhdWx0IHN0YWxsIHRpbWVvdXQgb2YgMCwgYSBkaXNwdXRlIHdob3NlIHNvbGUKcmVzb2x2ZXIgaXMgYWxzbyBhIHBhcnR5IGNhbm5vdCByZWFjaCBhIG1ham9yaXR5IGFuZCBjYW5ub3QgYmUKcmVjbGFpbWVkIOKAlCBhIGRvY3VtZW50ZWQgbGl2ZW5lc3MgdHJhZGUtb2ZmLCBub3QgYSBoaWRkZW4gaG9sZS4KYGZpbmFsaXplX3Jld2FyZF9icHNgIHNldHMgdGhlIGZyYWN0aW9uIG9mIHRoZSBib25kIChpbiBiYXNpcwpwb2ludHMsIDDigJMxMDAwKSBwYWlkIHRvIHdob2V2ZXIgY2FsbHMgYGZpbmFsaXplYCBhcyBhbiBpbmNlbnRpdmUKZm9yIHByb21wdCBmaW5hbGl6YXRpb247IDAgZGlzYWJsZXMgdGhlIHJld2FyZCBlbnRpcmVseSBhbmQKcHJlc2VydmVzIHRoZSBvcmlnaW5hbCBiZWhhdmlvciB3aGVyZSB0aGUgZnVsbCBib25kIGlzIHJldHVybmVkIHRvCnRoZSBhc3NlcnRlci4gUmVxdWlyZXMgdGhlIHNpZ25hdHVyZSBvZiB0aGUgYWRtaW4gYF9fY29uc3RydWN0b3JgCmZpeGVkIGF0IGRlcGxveSB0aW1lICh0aGlzIGNhbGwgdGFrZXMgbm8gYGFkbWluYCBwYXJhbWV0ZXIgb2YgaXRzCm93bjsgc2VlIGBfX2NvbnN0cnVjdG9yYCdzIGRvYyBjb21tZW50IGZvciB3aHkpLiBGYWlscyB3aXRoCmBBbHJlYWR5SW5pdGlhbGl6ZWRgIGlmIGNhbGxlZCB0d2ljZS4KCmBzZXRfcGF1c2VkYC9gc2V0X2JvbmRfYW1vdW50YC9gdXBkYXRlX3Jlc29sdmVyc2AgYXJlIGNhbGxhYmxlCmJlZm9yZSB0aGlzIHRvbywgaGFybWxlc3NseTogdGhpcyBvdmVyd3JpdGVzIHRoZWlyIHN0YXRlIGFueXdheS4AAAAAAAAKaW5pdGlhbGl6ZQAAAAAABQAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAtib25kX2Ftb3VudAAAAAALAAAAAAAAABVjaGFsbGVuZ2Vfd2luZG93X3NlY3MAAAAAAAAGAAAAAAAAAAlyZXNvbHZlcnMAAAAAAAPqAAAAEwAAAAAAAAATZmluYWxpemVfcmV3YXJkX2JwcwAAAAAEAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAAlxQYXVzZXMgb3IgdW5wYXVzZXMgbmV3IGFzc2VydGlvbnMsIGRpc3B1dGVzLCByZXNvbHZlciB2b3RlcywgYW5kCmZpbmFsaXphdGlvbi4gQSBwZW5kaW5nIGFzc2VydGlvbiBtYXkgaGF2ZSBoYWQgbm8gcmVhbCBvcHBvcnR1bml0eSB0bwpiZSBkaXNwdXRlZCBkdXJpbmcgaXRzIGNoYWxsZW5nZSB3aW5kb3cgaWYgdGhhdCB3aW5kb3cgb3ZlcmxhcHBlZCBhCnBhdXNlLCBzbyBgZmluYWxpemVgIGlzIGJsb2NrZWQgdG9vIHJhdGhlciB0aGFuIGxldHRpbmcgaXQgZmluYWxpemUKdW5jb250ZXN0ZWQ7IGl0IGJlY29tZXMgY2FsbGFibGUgYWdhaW4gb25jZSB1bnBhdXNlZC4gT25seSBjYWxsYWJsZSBieQp0aGUgYWRtaW4gZml4ZWQgYXQgYF9fY29uc3RydWN0b3JgLCBzbyB0aGlzIHN1Y2NlZWRzIGFzIHNvb24gYXMgdGhlCmNvbnRyYWN0IGhhcyBiZWVuIGRlcGxveWVkLCBldmVuIGJlZm9yZSBgaW5pdGlhbGl6ZWAgaXMgZXZlciBjYWxsZWQ7CmEgcGF1c2Ugc2V0IHRoaXMgZWFybHkgaXMgZGlzY2FyZGVkIHRoZSBtb21lbnQgYGluaXRpYWxpemVgIHJ1bnMsCnNpbmNlIGl0IHVuY29uZGl0aW9uYWxseSBzZXRzIGBEYXRhS2V5OjpQYXVzZWRgIHRvIGBmYWxzZWAuAAAACnNldF9wYXVzZWQAAAAAAAEAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAM1Db21wbGV0ZXMgdGhlIHBlbmRpbmcgZGVwbG95bWVudC1hZG1pbiByb3RhdGlvbi4gVGhlIHByb3Bvc2VkIGFkZHJlc3MKbXVzdCBhdXRob3JpemUgdGhpcyBjYWxsLCBzbyBhIGN1cnJlbnQgYWRtaW4gY2Fubm90IGNvbXBsZXRlIGEgcm90YXRpb24Kd2l0aG91dCB0aGUgbmV3IGFkbWluJ3MgY29uc2VudC4gRmFpbHMgd2hlbiBubyBwcm9wb3NhbCBleGlzdHMuAAAAAAAADGFjY2VwdF9hZG1pbgAAAAAAAAABAAAD6QAAAAIAAAAD",
        "AAAAAAAAAdFQb3N0cyBhIGJvbmRlZCBhbnN3ZXIgdG8gYSB5ZXMvbm8gcXVlc3Rpb24gYW5kIHN0b3JlcyB0aGUgcXVlc3Rpb24gbmV4dAp0byBpdC4gUmV0dXJucyB0aGUgbmV3IGFzc2VydGlvbiBpZCwgd2hpY2ggd29ya3Mgd2l0aCBgZGlzcHV0ZWAsCmByZXNvbHZlYCwgYW5kIGBmaW5hbGl6ZWAgbGlrZSBhbnkgb3RoZXIuCgpgYXNzZXJ0ZXJgIHNpZ25zIHRoZSB0ZXh0IGFsb25nIHdpdGggdGhlIGFuc3dlciwgYW5kIG5vdGhpbmcgY2FuIGNoYW5nZQppdCBhZnRlcndhcmRzLiBUaGUgc2FtZSBxdWVzdGlvbiBtYXkgYmUgcG9zdGVkIG1vcmUgdGhhbiBvbmNlLCBzbyBhCmNvbnN1bWVyIG11c3QgZGVjaWRlIHdoaWNoIGlkIGl0IGFjY2VwdHM7IHNlZSBJTlRFR1JBVElPTi5tZC4KCkZhaWxzIHdpdGggYEludmFsaWRDbGFpbWAgaWYgYHF1ZXN0aW9uYCBpcyBlbXB0eSBvciBlaXRoZXIgdGV4dCBpcyBvdmVyCml0cyBsaW1pdC4AAAAAAAAMYXNzZXJ0X2NsYWltAAAABAAAAAAAAAAIYXNzZXJ0ZXIAAAATAAAAAAAAAAhxdWVzdGlvbgAAABAAAAAAAAAABnNvdXJjZQAAAAAAEAAAAAAAAAAHb3V0Y29tZQAAAAABAAAAAQAAA+kAAAAGAAAAAw==",
        "AAAABQAAAAAAAAAAAAAADEFkbWluVXBkYXRlZAAAAAEAAAANYWRtaW5fdXBkYXRlZAAAAAAAAAIAAAAAAAAACW9sZF9hZG1pbgAAAAAAABMAAAAAAAAAAAAAAAluZXdfYWRtaW4AAAAAAAATAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAADFBhdXNlVXBkYXRlZAAAAAEAAAANcGF1c2VfdXBkYXRlZAAAAAAAAAEAAAAAAAAABnBhdXNlZAAAAAAAAQAAAAAAAAAC",
        "AAAAAAAAA2RQaW5zIGBhZG1pbmAgYXRvbWljYWxseSB3aXRoIGNvbnRyYWN0IGNyZWF0aW9uLiBTb3JvYmFuIGludm9rZXMgYQpjb250cmFjdCdzIGNvbnN0cnVjdG9yIChhIGZ1bmN0aW9uIGxpdGVyYWxseSBuYW1lZCBgX19jb25zdHJ1Y3RvcmApCmFzIHBhcnQgb2YgdGhlIHNhbWUgYENyZWF0ZUNvbnRyYWN0VjJgIGhvc3Qgb3BlcmF0aW9uIHRoYXQgY3JlYXRlcwp0aGUgaW5zdGFuY2UsIGFuZCB0aGUgaG9zdCB3aWxsIG5vdCBhY2NlcHQgYSBzZXBhcmF0ZSwgbGF0ZXIKaW52b2NhdGlvbiBvZiBpdDogbm8gb3RoZXIgdHJhbnNhY3Rpb24gY2FuIGV2ZXIgZXhlY3V0ZSBpbiBiZXR3ZWVuCiJ0aGlzIGNvbnRyYWN0IG5vdyBleGlzdHMiIGFuZCAiaXRzIGFkbWluIGlzIHJlY29yZGVkIiwgc28gdW5saWtlIGEKZGVwbG95LXRoZW4tY2FsbC1gaW5pdGlhbGl6ZShhZG1pbilgIHR3by1zdGVwLCB0aGVyZSBpcyBubyB3aW5kb3cKZm9yIGEgdGhpcmQgcGFydHkgd2F0Y2hpbmcgdGhlIG1lbXBvb2wgdG8gc3VibWl0IHRoZWlyIG93biBjYWxsCmZpcnN0IGFuZCBiZWNvbWUgYWRtaW4gb2YgYW4gaW5zdGFuY2Ugc29tZW9uZSBlbHNlIHBhaWQgdG8gZGVwbG95CigjMTU4KS4gVGhlIHJlc3Qgb2YgdGhlIGRlcGxveW1lbnQtd2lkZSBjb25maWcgaXMgc3RpbGwgcGlubmVkIGJ5IGEKc2VwYXJhdGUgYGluaXRpYWxpemVgIGNhbGwgYmVsb3csIGJ1dCB0aGF0IGNhbGwgbm8gbG9uZ2VyIGFjY2VwdHMgYW4KYGFkbWluYCBwYXJhbWV0ZXIgYXQgYWxsOiBpdCBhdXRoZW50aWNhdGVzIGFnYWluc3QgdGhlIGFkbWluIGZpeGVkCmhlcmUsIHNvIG5vdGhpbmcgYSBsYXRlciBjYWxsZXIgc3VwcGxpZXMgY2FuIGNoYW5nZSB3aG8gaG9sZHMgdGhlCnJvbGUuAAAADV9fY29uc3RydWN0b3IAAAAAAAABAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAA",
        "AAAAAAAAAKVQcm9wb3NlcyBhIGRlcGxveW1lbnQtYWRtaW4gcm90YXRpb24uIE9ubHkgdGhlIGN1cnJlbnQgYWRtaW4gbWF5CmF1dGhvcml6ZSB0aGUgcHJvcG9zYWw7IGF1dGhvcml0eSByZW1haW5zIHVuY2hhbmdlZCB1bnRpbCB0aGUgcHJvcG9zZWQKYWRkcmVzcyBjYWxscyBgYWNjZXB0X2FkbWluYC4AAAAAAAANcHJvcG9zZV9hZG1pbgAAAAAAAAEAAAAAAAAACW5ld19hZG1pbgAAAAAAABMAAAABAAAD6QAAAAIAAAAD",
        "AAAAAAAAAklBIHJlc29sdmVyIHZvdGVzIG9uIHRoZSBvcGVuIHJvdGF0aW9uIHByb3Bvc2FsLiBgYXBwcm92ZWAgcmVjb3JkcyBhIHllcyBvcgpubyAoYm90aCBwcmV2ZW50IHJlLXZvdGluZykuIE9uY2UgeWVzLXZvdGVzIHJlYWNoIGEgc3RyaWN0IG1ham9yaXR5IG9mIHRoZQpsaXZlIGNvbW1pdHRlZSwgdGhlIHJvdGF0aW9uIGV4ZWN1dGVzIGltbWVkaWF0ZWx5OiBgb2xkX3Jlc29sdmVyYCBpcyBzd2FwcGVkCmZvciBgbmV3X3Jlc29sdmVyYCBpbiB0aGUgbGl2ZSBjb21taXR0ZWUsIGFuZCB0aGUgcHJvcG9zYWwgaXMgY2xlYXJlZC4KSWYgdGhlIHJlbWFpbmluZyB1bnZvdGVkIHJlc29sdmVycyBjYW4gbm8gbG9uZ2VyIHN1cHBseSBlbm91Z2ggeWVzLXZvdGVzIHRvCnJlYWNoIGEgbWFqb3JpdHksIHRoZSBwcm9wb3NhbCBpcyBjYW5jZWxsZWQgYXV0b21hdGljYWxseSAoZGVhZGxvY2sgZ3VhcmQpLgpSZXR1cm5zIGBTb21lKHRydWUpYCBpZiB0aGUgcm90YXRpb24gZXhlY3V0ZWQsIGBTb21lKGZhbHNlKWAgaWYgaXQgd2FzCmF1dG8tY2FuY2VsbGVkIGFzIGRlYWQsIGFuZCBgTm9uZWAgaWYgdGhlIHByb3Bvc2FsIHJlbWFpbnMgb3Blbi4AAAAAAAANdm90ZV9yb3RhdGlvbgAAAAAAAAIAAAAAAAAACHJlc29sdmVyAAAAEwAAAAAAAAAHYXBwcm92ZQAAAAABAAAAAQAAA+kAAAPoAAAAAQAAAAM=",
        "AAAABQAAAAAAAAAAAAAADVJvdGF0aW9uVm90ZWQAAAAAAAABAAAADnJvdGF0aW9uX3ZvdGVkAAAAAAAEAAAAAAAAAAhyZXNvbHZlcgAAABMAAAAAAAAAAAAAAAdhcHByb3ZlAAAAAAEAAAAAAAAAAAAAAAl5ZXNfY291bnQAAAAAAAAEAAAAAAAAAAAAAAAIbm9fY291bnQAAAAEAAAAAAAAAAI=",
        "AAAAAAAAANNQb3N0cyBhIGJvbmRlZCBjbGFpbSBhYm91dCBhbiBvdXRjb21lLiBSZXR1cm5zIHRoZSBuZXcgYXNzZXJ0aW9uIGlkLgoKVGhlIGNvbnRyYWN0IGRvZXMgbm90IGxlYXJuIHdoYXQgdGhlIGNsYWltIGlzIGFib3V0OiB0aGUgY2FsbGVyIGhhcyB0bwprZWVwIHRoYXQgbWFwcGluZy4gVXNlIGBhc3NlcnRfY2xhaW1gIHRvIHJlY29yZCB0aGUgcXVlc3Rpb24gb24tY2hhaW4uAAAAAA5hc3NlcnRfb3V0Y29tZQAAAAAAAgAAAAAAAAAIYXNzZXJ0ZXIAAAATAAAAAAAAAAdvdXRjb21lAAAAAAEAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAQRDYW5jZWxzIHRoZSBvcGVuIHJvdGF0aW9uIHByb3Bvc2FsLiBUaGUgcHJvcG9zZXIgbWF5IGNhbmNlbCBhdCBhbnkgdGltZS4KQW55IGN1cnJlbnQgcmVzb2x2ZXIgbWF5IGFsc28gY2FuY2VsIG9uY2UgdGhlIHByb3Bvc2FsIGNhbiBubyBsb25nZXIgcmVhY2gKYSBtYWpvcml0eSAoZGVhZGxvY2sgZ3VhcmQpLCBzbyBhIGxvc3QgcHJvcG9zZXIga2V5IGNhbid0IHBlcm1hbmVudGx5CmJsb2NrIHJvdGF0aW9uLiBFbWl0cyBgUm90YXRpb25DYW5jZWxsZWRgLgAAAA9jYW5jZWxfcm90YXRpb24AAAAAAQAAAAAAAAAIcmVzb2x2ZXIAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAA85VcGRhdGVzIHRoZSBib25kIGFtb3VudCByZXF1aXJlZCBmb3IgYXNzZXJ0aW9ucyBjcmVhdGVkIGZyb20gdGhpcwpwb2ludCBvbi4gT25seSBjYWxsYWJsZSBieSB0aGUgYWRtaW4gZml4ZWQgYXQgYF9fY29uc3RydWN0b3JgLCB2YWxpZGF0ZWQKYWdhaW5zdCB0aGUgc2FtZSBib3VuZHMgYGluaXRpYWxpemVgIGFscmVhZHkgZW5mb3JjZXMKKGBuZXdfYm9uZF9hbW91bnQgPiAwYCwgYG5ld19ib25kX2Ftb3VudCA8PSBNQVhfQk9ORF9BTU9VTlRgKS4KUGF1c2UtZXhlbXB0LCBsaWtlIGB1cGRhdGVfcmVzb2x2ZXJzYCBhbmQgYHNldF9wYXVzZWRgLgoKVGhpcyBvbmx5IGFmZmVjdHMgYXNzZXJ0aW9ucyBjcmVhdGVkIGFmdGVyIHRoZSBjaGFuZ2U6IGBBc3NlcnRpb24uYm9uZGAKcGlucyB0aGUgYm9uZCBhbW91bnQgYXQgdGhlIG1vbWVudCBgYXNzZXJ0X291dGNvbWVgIGNyZWF0ZXMgdGhlCmFzc2VydGlvbiwgYW5kIGV2ZXJ5IHBheW91dCBwYXRoIChgZGlzcHV0ZWAsIGBmaW5hbGl6ZWAsIGByZXNvbHZlYCkKcmVhZHMgYGFzc2VydGlvbi5ib25kYCwgbmV2ZXIgdGhlIGxpdmUgYERhdGFLZXk6OkJvbmRBbW91bnRgLiBBbgphbHJlYWR5LW9wZW4gYXNzZXJ0aW9uJ3MgcGF5b3V0IGlzIHRoZXJlZm9yZSB1bmFmZmVjdGVkIGJ5IGEgbGF0ZXIKYHNldF9ib25kX2Ftb3VudGAgY2FsbC4KCkNhbGxhYmxlIGJlZm9yZSBgaW5pdGlhbGl6ZWAgdG9vIChgYWRtaW5gIGlzIGZpeGVkIGJ5CmBfX2NvbnN0cnVjdG9yYCksIGJ1dCBhIHZhbHVlIHNldCB0aGF0IGVhcmx5IGlzIGRpc2NhcmRlZCBvbmNlCmBpbml0aWFsaXplYCBydW5zLCBzaW5jZSBpdCB1bmNvbmRpdGlvbmFsbHkgb3ZlcndyaXRlcwpgRGF0YUtleTo6Qm9uZEFtb3VudGAuIEZhaWxzIHdpdGggYEludmFsaWRCb25kQW1vdW50YCBpZgpgbmV3X2JvbmRfYW1vdW50YCBpcyB6ZXJvLCBuZWdhdGl2ZSwgb3IgZ3JlYXRlciB0aGFuCmBNQVhfQk9ORF9BTU9VTlRgLgAAAAAAD3NldF9ib25kX2Ftb3VudAAAAAABAAAAAAAAAA9uZXdfYm9uZF9hbW91bnQAAAAACwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAQAAANZBbiBpbi1mbGlnaHQgc2luZ2xlLXNsb3QgY29tbWl0dGVlIHJvdGF0aW9uIHByb3Bvc2VkIGJ5IGEgY3VycmVudCByZXNvbHZlci4KRGVjaWRlZCBieSBhIHN0cmljdCBtYWpvcml0eSBvZiB0aGUgbGl2ZSBjb21taXR0ZWUgdmlhIGB2b3RlX3JvdGF0aW9uYC4gT25seQpvbmUgbWF5IGJlIG9wZW4gYXQgYSB0aW1lLiBTZWUgYGRvY3Mvc3JjL1JPVEFUSU9OX0RFU0lHTi5tZGAuAAAAAAAAAAAAEFJvdGF0aW9uUHJvcG9zYWwAAAAFAAAAPlRoZSBuZXcgcmVzb2x2ZXIgdG8gYWRkLiBNdXN0IG5vdCBhbHJlYWR5IGJlIG9uIHRoZSBjb21taXR0ZWUuAAAAAAAMbmV3X3Jlc29sdmVyAAAAEwAAAEVSZXNvbHZlcnMgd2hvIHZvdGVkIG5vLCB0byBwcmV2ZW50IGRvdWJsZS12b3RpbmcgYW5kIGRldGVjdCBkZWFkbG9jay4AAAAAAAACbm8AAAAAA+oAAAATAAAAR1RoZSBjdXJyZW50IHJlc29sdmVyIHRvIHJlbW92ZS4gTXVzdCBiZSBvbiB0aGUgY29tbWl0dGVlIHdoZW4gcHJvcG9zZWQuAAAAAAxvbGRfcmVzb2x2ZXIAAAATAAAAJVRoZSByZXNvbHZlciB3aG8gb3BlbmVkIHRoZSBwcm9wb3NhbC4AAAAAAAALcHJvcG9zZWRfYnkAAAAAEwAAADJSZXNvbHZlcnMgd2hvIHZvdGVkIHllcywgdG8gcHJldmVudCBkb3VibGUtdm90aW5nLgAAAAAAA3llcwAAAAPqAAAAEw==",
        "AAAAAAAAAlNQcm9wb3NlcyBhIHNpbmdsZS1zbG90IGNvbW1pdHRlZSByb3RhdGlvbjogcmVtb3ZlIGBvbGRfcmVzb2x2ZXJgIChtdXN0IGJlCmEgY3VycmVudCByZXNvbHZlcikgYW5kIGFkZCBgbmV3X3Jlc29sdmVyYCAobXVzdCBub3QgYWxyZWFkeSBiZSBvbmUpLiBPbmx5CmEgY3VycmVudCByZXNvbHZlciBtYXkgcHJvcG9zZSwgYW5kIG9ubHkgb25lIHJvdGF0aW9uIG1heSBiZSBvcGVuIGF0IGEKdGltZS4gVGhlIHByb3Bvc2FsIGlzIGRlY2lkZWQgYnkgYSBzdHJpY3QgbWFqb3JpdHkgb2YgdGhlIGxpdmUgY29tbWl0dGVlCih0aGUgc2FtZSB0aHJlc2hvbGQgdXNlZCB0byByZXNvbHZlIGRpc3B1dGVzKSB2aWEgYHZvdGVfcm90YXRpb25gLiBUaGUKY29tbWl0dGVlIHdyaXR0ZW4gb24gZXhlY3V0aW9uIGlzIHRoZSBzYW1lIGBSZXNvbHZlcnNgIHNsb3QgYHVwZGF0ZV9yZXNvbHZlcnNgCndyaXRlcywgc28gYSByb3RhdGlvbiBoYXMgbm8gZWZmZWN0IG9uIGRpc3B1dGVzIGFscmVhZHkgb3BlbiAodGhlaXIKY29tbWl0dGVlIHdhcyBzbmFwc2hvdHRlZCBhdCBgZGlzcHV0ZWAgdGltZSkuIFBhdXNlLWV4ZW1wdCwgbGlrZQpgdXBkYXRlX3Jlc29sdmVyc2AuAAAAABBwcm9wb3NlX3JvdGF0aW9uAAAAAwAAAAAAAAAIcmVzb2x2ZXIAAAATAAAAAAAAAAxvbGRfcmVzb2x2ZXIAAAATAAAAAAAAAAxuZXdfcmVzb2x2ZXIAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAA4VSZXBsYWNlcyB0aGUgcmVzb2x2ZXIgY29tbWl0dGVlLiBPbmx5IGNhbGxhYmxlIGJ5IHRoZSBhZG1pbiBmaXhlZCBhdApgX19jb25zdHJ1Y3RvcmAuIGBuZXdfcmVzb2x2ZXJzYCBtdXN0IGhhdmUgYW4gb2RkIGxlbmd0aCBzbyBhIHNpbXBsZQptYWpvcml0eSB2b3RlIGNhbiBuZXZlciB0aWUuIENhbGxhYmxlIGV2ZW4gd2hpbGUgcGF1c2VkLCBzbyBhCmNvbXByb21pc2VkIGNvbW1pdHRlZSBjYW4gYmUgcmVwbGFjZWQgd2l0aG91dCB3YWl0aW5nIHRvIHVucGF1c2UuCgpUaGlzIGlzIHRoZSBlbWVyZ2VuY3kgb3ZlcnJpZGUgcGF0aC4gSXQgc3VwZXJzZWRlcyBhbnkgaW4tZmxpZ2h0CnNlbGYtcm90YXRpb24gdm90ZTogYW4gb3BlbiBgUm90YXRpb25Qcm9wb3NhbGAgaXMgY2xlYXJlZCAoZW1pdHRpbmcKYFJvdGF0aW9uQ2FuY2VsbGVkYCB3aGVuIG9uZSB3YXMgcHJlc2VudCksIHNvIGEgcHJvcG9zYWwgY2FuIG5ldmVyCmV4ZWN1dGUgYWdhaW5zdCBhIGNvbW1pdHRlZSBpdCB3YXNuJ3QgYnVpbHQgZm9yLiBEYXktdG8tZGF5IGNvbW1pdHRlZQpjaGFuZ2VzIGdvIHRocm91Z2ggYHByb3Bvc2Vfcm90YXRpb25gIC8gYHZvdGVfcm90YXRpb25gIGluc3RlYWQuCgpgYWRtaW5gIGlzIGZpeGVkIGJ5IGBfX2NvbnN0cnVjdG9yYCwgbm90IGBpbml0aWFsaXplYCwgc28gdGhpcwpzdWNjZWVkcyBhcyBzb29uIGFzIHRoZSBjb250cmFjdCBoYXMgYmVlbiBkZXBsb3llZCwgZXZlbiBiZWZvcmUKYGluaXRpYWxpemVgIGlzIGV2ZXIgY2FsbGVkOyBhIGNvbW1pdHRlZSBzZXQgdGhpcyBlYXJseSBpcyBkaXNjYXJkZWQKdGhlIG1vbWVudCBgaW5pdGlhbGl6ZWAgcnVucywgc2luY2UgaXQgdW5jb25kaXRpb25hbGx5IHNldHMKYERhdGFLZXk6OlJlc29sdmVyc2AgdG8gaXRzIG93biBwYXJhbWV0ZXIuAAAAAAAAEHVwZGF0ZV9yZXNvbHZlcnMAAAABAAAAAAAAAA1uZXdfcmVzb2x2ZXJzAAAAAAAD6gAAABMAAAABAAAD6QAAAAIAAAAD",
        "AAAABQAAAAAAAAAAAAAAEFJlc29sdmVyc1VwZGF0ZWQAAAABAAAAEXJlc29sdmVyc191cGRhdGVkAAAAAAAAAQAAAAAAAAAJcmVzb2x2ZXJzAAAAAAAD6gAAABMAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAEFJvdGF0aW9uRXhlY3V0ZWQAAAABAAAAEXJvdGF0aW9uX2V4ZWN1dGVkAAAAAAAAAgAAAAAAAAAMb2xkX3Jlc29sdmVyAAAAEwAAAAAAAAAAAAAADG5ld19yZXNvbHZlcgAAABMAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAEFJvdGF0aW9uUHJvcG9zZWQAAAABAAAAEXJvdGF0aW9uX3Byb3Bvc2VkAAAAAAAAAwAAAAAAAAAMb2xkX3Jlc29sdmVyAAAAEwAAAAAAAAAAAAAADG5ld19yZXNvbHZlcgAAABMAAAAAAAAAAAAAAAtwcm9wb3NlZF9ieQAAAAATAAAAAAAAAAI=",
        "AAAAAAAABABDb25maWd1cmVzIHRoZSBzdGFsbGVkLWRpc3B1dGUgdGltZW91dCAoIzE2NikuIEFmdGVyIGEgYGRpc3B1dGVgCmhhcyBiZWVuIG9wZW4gZm9yIGBzdGFsbF90aW1lb3V0X3NlY3NgIHdpdGhvdXQgYHJlc29sdmVgIHJlYWNoaW5nIGEKc3RyaWN0IG1ham9yaXR5LCBgcmVjbGFpbV9zdGFsbGVkX2Rpc3B1dGVgIGJlY29tZXMgY2FsbGFibGUgYnkgYW55b25lCmFuZCByZXR1cm5zIGJvdGggYm9uZHMgdG8gdGhlaXIgb3JpZ2luYWwgb3duZXJzIHdpdGggbm8gd2lubmVyLgoKYDBgIGRpc2FibGVzIHRoZSBmYWxsYmFjayAodGhlIHByZS0jMTY2IGJlaGF2aW9yKTogYm9uZHMgb2YgYQpzdGFsbGVkIGRpc3B1dGUgY2FuIHRoZW4gcmVtYWluIGZyb3plbiBpbmRlZmluaXRlbHkuIFBhdXNlLWV4ZW1wdCwKbGlrZSBgc2V0X2JvbmRfYW1vdW50YDogYSBzdGFsbCB0aW1lb3V0IHRoYXQgbGFwc2VzIGFjcm9zcyBhIHBhdXNlCmNvc3RzIG5vdGhpbmcg4oCUIHRoZSBmYWxsYmFjayBwYXlzIG5vIG9uZSBhbmQgbm8gcmV3YXJkIGFwcGxpZXMg4oCUCmJ1dCBgcmVjbGFpbV9zdGFsbGVkX2Rpc3B1dGVgIGl0c2VsZiBpcyBibG9ja2VkIHdoaWxlIHBhdXNlZCBzbyBhCnBhdXNlZCBkZXBsb3ltZW50IGNhbm5vdCBiZSBkcmFpbmVkIGJ5IHRoZSBmYWxsYmFjayByYWNpbmcgYSBub3JtYWwKYHJlc29sdmVgIHRoYXQgbmV2ZXIgZ290IGEgY2hhbmNlIHRvIGFjdC4KClRoZSB0aW1lb3V0IG9ubHkgYXBwbGllcyB0byBhc3NlcnRpb25zIGRpc3B1dGVkIGFmdGVyIHRoaXMgdXBncmFkZToKdGhlaXIgYGRpc3B1dGVkX2F0YCBpcyBwaW5uZWQgYnkgYGRpc3B1dGVgLiBBc3NlcnRpb25zIGRpc3B1dGVkCmJlZm9yZSB0aGUgdXBncmFkZSAob3Igd2hpbGUgbm8gdGltZW91dCB3YXMgY29uZmlndXJlZCkgaGF2ZQpgZGlzcHV0ZWRfYXQgPT0gTm9uZWAgYW5kIGFyZSBuZXZlciByZWNsYWltYWJsZSwgc2luY2UgYSB0aW1lb3V0CmNvbmZpZ3VyZWQgYWZ0ZXIgdGhlIGZhY3Qgd291bGQgcmV0cm9hY3RpdmVseSBhcHBseSB0byBkAAAAEXNldF9zdGFsbF90aW1lb3V0AAAAAAAAAQAAAAAAAAASc3RhbGxfdGltZW91dF9zZWNzAAAAAAAGAAAAAQAAA+kAAAACAAAAAw==",
        "AAAABQAAAAAAAAAAAAAAEUJvbmRBbW91bnRVcGRhdGVkAAAAAAAAAQAAABNib25kX2Ftb3VudF91cGRhdGVkAAAAAAEAAAAAAAAAC2JvbmRfYW1vdW50AAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAEVJvdGF0aW9uQ2FuY2VsbGVkAAAAAAAAAQAAABJyb3RhdGlvbl9jYW5jZWxsZWQAAAAAAAIAAAAAAAAADG9sZF9yZXNvbHZlcgAAABMAAAAAAAAAAAAAAAxuZXdfcmVzb2x2ZXIAAAATAAAAAAAAAAI=",
        "AAAAAAAAAAAAAAATZ2V0X2Fzc2VydGlvbl9zdGF0ZQAAAAABAAAAAAAAAAJpZAAAAAAABgAAAAEAAAPpAAAH0AAAAAlBc3NlcnRpb24AAAAAAAAD",
        "AAAABQAAAAAAAAAAAAAAE1N0YWxsVGltZW91dFVwZGF0ZWQAAAAAAQAAABVzdGFsbF90aW1lb3V0X3VwZGF0ZWQAAAAAAAABAAAAAAAAABJzdGFsbF90aW1lb3V0X3NlY3MAAAAAAAYAAAAAAAAAAg==",
        "AAAAAQAAAJJBIHBlbmRpbmcgZGVwbG95bWVudC1hZG1pbiByb3RhdGlvbi4gVGhlIGN1cnJlbnQgYWRtaW4gcHJvcG9zZXMgYSB0YXJnZXQsCnRoZW4gdGhhdCB0YXJnZXQgbXVzdCBhdXRob3JpemUgYGFjY2VwdF9hZG1pbmAgYmVmb3JlIGF1dGhvcml0eSBjaGFuZ2VzLgAAAAAAAAAAABVBZG1pblJvdGF0aW9uUHJvcG9zYWwAAAAAAAABAAAAAAAAAAluZXdfYWRtaW4AAAAAAAAT",
        "AAAABQAAAAAAAAAAAAAAFUFkbWluUm90YXRpb25Qcm9wb3NlZAAAAAAAAAEAAAAXYWRtaW5fcm90YXRpb25fcHJvcG9zZWQAAAAAAgAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAAAAAAAAAAAAC3Byb3Bvc2VkX2J5AAAAABMAAAAAAAAAAg==",
        "AAAAAAAABABQZXJtaXNzaW9ubGVzcyBsaXZlbmVzcyBmYWxsYmFjayBmb3IgYSBzdGFsbGVkIGRpc3B1dGUgKCMxNjYpLgpDYWxsYWJsZSBieSBhbnlvbmUgb25jZSB0aGUgZGVwbG95bWVudCdzIHN0YWxsIHRpbWVvdXQgaGFzIGVsYXBzZWQKc2luY2UgdGhlIGRpc3B1dGUgb3BlbmVkIHdpdGhvdXQgYHJlc29sdmVgIHJlYWNoaW5nIGEgc3RyaWN0Cm1ham9yaXR5LiBSZXR1cm5zIGJvdGggYm9uZHMgdG8gdGhlaXIgb3JpZ2luYWwgb3duZXJzIOKAlCB0aGUKYXNzZXJ0ZXIgZ2V0cyB0aGVpciBib25kIGJhY2ssIHRoZSBkaXNwdXRlciBnZXRzIHRoZWlyIGJvbmQgYmFjayDigJQKd2l0aCBubyB3aW5uZXIgYW5kIG5vIGZvcmZlaXR1cmUuCgpPdXRjb21lIHJ1bGUgKGNvbmZpcm1lZCB3aXRoIHRoZSBtYWludGFpbmVyKTogbm8td2lubmVyLCBub3QKZGVmYXVsdC10by1hc3NlcnRlZC4gVGhlIGRpc3B1dGVyIGRpZCBjb250ZXN0IHRoZSBjbGFpbTsgdGhlIHByb2Nlc3MKYnJva2UgZG93biBiZWNhdXNlIHRoZSBjb21taXR0ZWUgZmFpbGVkLCBub3QgYmVjYXVzZSB0aGUgY2hhbGxlbmdlCndhcyB3ZWFrLiBEZWZhdWx0aW5nIHRvIHRoZSBhc3NlcnRlZCBvdXRjb21lIHdvdWxkIGZvcmZlaXQgdGhlCmRpc3B1dGVyJ3MgYm9uZCBvdmVyIGEgZGlzcHV0ZSBuZXZlciBhZGp1ZGljYXRlZCwgYW5kIHdvdWxkIGhhbmQgdGhlCmFzc2VydGVyIGFuIGluY2VudGl2ZSB0byBzdGFsbCB0aGUgY29tbWl0dGVlIChicmliZSwgRG9TLCB3YWl0IG91dAp1bnJlc3BvbnNpdmUgcmVzb2x2ZXJzKSBzaW5jZSBzdGFsbGluZyB3b3VsZCB3aW4gdGhlIGNhc2UgZm9yIGZyZWUuCk5vLXdpbm5lciByZW1vdmVzIHRoYXQgaW5jZW50aXZlOiBzdGFsbGluZyBiZW5lZml0cyBub2JvZHkuCgpUaGUgYXNzZXJ0aW9uIGVuZHMgaW4gYFN0YXR1czo6UmVzb2x2ZWRgIHdpdGggYGZpbmFsX291dGNvbWU6IE5vbmVgLAp3aGljaCBubyBleGlzdGluZyByZWFkZXIgY2FuIGNvbmZ1c2Ugd2l0aCBhIG1ham9yaXR5IG91dGNvbWU6IGV2ZXJ5CnByZS0jAAAAF3JlY2xhaW1fc3RhbGxlZF9kaXNwdXRlAAAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAACaWQAAAAAAAYAAAABAAAD6QAAAAIAAAAD",
        "AAAABQAAAAAAAAAAAAAAF1N0YWxsZWREaXNwdXRlUmVjbGFpbWVkAAAAAAEAAAAZc3RhbGxlZF9kaXNwdXRlX3JlY2xhaW1lZAAAAAAAAAUAAAAAAAAAAmlkAAAAAAAGAAAAAQAAACVUaGUgYXNzZXJ0ZXIgd2hvc2UgYm9uZCB3YXMgcmV0dXJuZWQuAAAAAAAACGFzc2VydGVyAAAAEwAAAAAAAAAlVGhlIGRpc3B1dGVyIHdob3NlIGJvbmQgd2FzIHJldHVybmVkLgAAAAAAAAhkaXNwdXRlcgAAABMAAAAAAAAAtVRoZSBhbW91bnQgcmVmdW5kZWQgdG8gdGhlIGFzc2VydGVyLiBXaXRoIGEgZmVlLW9uLXRyYW5zZmVyIHRva2VuCnRoZSBkaXNwdXRlcidzIHJlZnVuZCBkaWZmZXJzICh0aGUgcmVtYWluZGVyIG9mIHRoZSBlc2Nyb3cpOyB3aXRoCnN0YW5kYXJkIHRva2VucyBib3RoIHNpZGVzIHJlY2VpdmUgdGhlIGZ1bGwgYm9uZC4AAAAAAAAIcmVmdW5kZWQAAAALAAAAAAAAAHhXaG8gY2FsbGVkIGByZWNsYWltX3N0YWxsZWRfZGlzcHV0ZWAuIEFsd2F5cyBhIHZlcmlmaWVkIGFkZHJlc3Mg4oCUCnRoZSBjYWxsIHJlcXVpcmVzIHRoZSBjYWxsZXIncyBhdXRoIHVuY29uZGl0aW9uYWxseS4AAAAGY2FsbGVyAAAAAAATAAAAAAAAAAI=" ]),
      options
    )
  }
  public readonly fromJSON = {
    dispute: this.txFromJSON<Result<void>>,
        resolve: this.txFromJSON<Result<Option<boolean>>>,
        finalize: this.txFromJSON<Result<boolean>>,
        get_answer: this.txFromJSON<Result<Answer>>,
        initialize: this.txFromJSON<Result<void>>,
        set_paused: this.txFromJSON<Result<void>>,
        accept_admin: this.txFromJSON<Result<void>>,
        assert_claim: this.txFromJSON<Result<u64>>,
        propose_admin: this.txFromJSON<Result<void>>,
        vote_rotation: this.txFromJSON<Result<Option<boolean>>>,
        assert_outcome: this.txFromJSON<Result<u64>>,
        cancel_rotation: this.txFromJSON<Result<void>>,
        set_bond_amount: this.txFromJSON<Result<void>>,
        propose_rotation: this.txFromJSON<Result<void>>,
        update_resolvers: this.txFromJSON<Result<void>>,
        set_stall_timeout: this.txFromJSON<Result<void>>,
        get_assertion_state: this.txFromJSON<Result<Assertion>>,
        reclaim_stalled_dispute: this.txFromJSON<Result<void>>
  }
}