#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
    String, Vec,
};

#[contractevent]
pub struct Asserted {
    #[topic]
    pub id: u64,
    pub asserter: Address,
    pub outcome: bool,
}

/// Published by `assert_claim` right after `Asserted`, so an indexer can show
/// what the assertion is about without a second read.
#[contractevent]
pub struct Claimed {
    #[topic]
    pub id: u64,
    pub question: String,
    pub source: String,
}

#[contractevent]
pub struct Disputed {
    #[topic]
    pub id: u64,
    pub disputer: Address,
}

#[contractevent]
pub struct Finalized {
    #[topic]
    pub id: u64,
    pub outcome: bool,
    /// Who called `finalize`. Always a verified address — `finalize` requires
    /// the caller's auth unconditionally, so this value is trustworthy
    /// regardless of whether a reward was configured.
    pub finalizer: Address,
    /// How many tokens were paid to the finalizer as a reward (0 when
    /// `finalize_reward_bps` was configured as 0).
    pub reward: i128,
}

#[contractevent]
pub struct Resolved {
    #[topic]
    pub id: u64,
    pub outcome: bool,
}

#[contractevent]
pub struct ResolversUpdated {
    pub resolvers: Vec<Address>,
}

#[contractevent]
pub struct PauseUpdated {
    pub paused: bool,
}

#[contractevent]
pub struct BondAmountUpdated {
    pub bond_amount: i128,
}

#[contractevent]
pub struct AdminUpdated {
    pub old_admin: Address,
    pub new_admin: Address,
}

#[contractevent]
pub struct AdminRotationProposed {
    pub new_admin: Address,
    pub proposed_by: Address,
}

#[contractevent]
pub struct RotationProposed {
    pub old_resolver: Address,
    pub new_resolver: Address,
    pub proposed_by: Address,
}

#[contractevent]
pub struct RotationExecuted {
    pub old_resolver: Address,
    pub new_resolver: Address,
}

#[contractevent]
pub struct RotationCancelled {
    pub old_resolver: Address,
    pub new_resolver: Address,
}

#[contractevent]
pub struct StallTimeoutUpdated {
    pub stall_timeout_secs: u64,
}

#[contractevent]
pub struct StalledDisputeReclaimed {
    #[topic]
    pub id: u64,
    /// The asserter whose bond was returned.
    pub asserter: Address,
    /// The disputer whose bond was returned.
    pub disputer: Address,
    /// The amount refunded to the asserter. With a fee-on-transfer token
    /// the disputer's refund differs (the remainder of the escrow); with
    /// standard tokens both sides receive the full bond.
    pub refunded: i128,
    /// Who called `reclaim_stalled_dispute`. Always a verified address —
    /// the call requires the caller's auth unconditionally.
    pub caller: Address,
}

#[contractevent]
pub struct RotationVoted {
    pub resolver: Address,
    pub approve: bool,
    pub yes_count: u32,
    pub no_count: u32,
}

/// An in-flight single-slot committee rotation proposed by a current resolver.
/// Decided by a strict majority of the live committee via `vote_rotation`. Only
/// one may be open at a time. See `docs/src/ROTATION_DESIGN.md`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RotationProposal {
    /// The current resolver to remove. Must be on the committee when proposed.
    pub old_resolver: Address,
    /// The new resolver to add. Must not already be on the committee.
    pub new_resolver: Address,
    /// The resolver who opened the proposal.
    pub proposed_by: Address,
    /// Resolvers who voted yes, to prevent double-voting.
    pub yes: Vec<Address>,
    /// Resolvers who voted no, to prevent double-voting and detect deadlock.
    pub no: Vec<Address>,
}

/// A pending deployment-admin rotation. The current admin proposes a target,
/// then that target must authorize `accept_admin` before authority changes.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminRotationProposal {
    pub new_admin: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Pending,
    Disputed,
    Resolved,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Assertion {
    pub asserter: Address,
    /// The authoritative outcome once the assertion is resolved. `None` while
    /// the assertion is still pending or disputed.
    pub final_outcome: Option<bool>,
    pub outcome: bool,
    /// The bond amount required to dispute this assertion and the amount
    /// paid out to the winning side. Pinned to the live `DataKey::BondAmount`
    /// at the moment `assert_outcome` created this assertion; a later
    /// `set_bond_amount` call never changes it retroactively. Every payout
    /// path (`dispute`, `finalize`, `resolve`) reads this field, never the
    /// live `DataKey::BondAmount`, so this guarantee holds structurally.
    pub bond: i128,
    pub opened_at: u64,
    pub status: Status,
    pub disputer: Option<Address>,
    pub votes_for_outcome: u32,
    pub votes_against_outcome: u32,
    pub voted: Vec<Address>,
    /// The resolver committee at the moment this assertion was disputed.
    /// Empty until `dispute` is called. Voting and majority are always
    /// computed against this snapshot, not the live committee, so an
    /// `update_resolvers` call mid-dispute can't change who gets to decide
    /// an already-disputed assertion.
    pub resolvers: Vec<Address>,
    /// Who called `finalize`. `None` until the assertion is finalized via
    /// `finalize` (never set for assertions resolved via `resolve`). Always
    /// `Some` after `finalize` completes — the caller must authorize the call
    /// unconditionally, so this is always a verified address.
    pub finalizer: Option<Address>,
}

/// What an assertion is about, in plain words. Written once by
/// `assert_claim` and never changed, so everyone who reads, disputes, or votes
/// on the assertion sees the same text the asserter signed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claim {
    /// A yes/no question. `Assertion.outcome` is the asserter's answer to it.
    pub question: String,
    /// Where anyone can check the answer: a URL, or the name of a publication.
    /// Empty when the asserter gave none. Never verified by the contract.
    pub source: String,
}

/// Everything a consumer needs to act on an answer, from one call to
/// `get_answer`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Answer {
    pub question: String,
    pub source: String,
    /// The final answer. `None` while the claim can still change, and also
    /// when a stalled dispute was reclaimed: `status` is `Resolved` then, and
    /// the question has no answer.
    pub answer: Option<bool>,
    pub status: Status,
    /// When the claim was posted. Compare it with the time of the event before
    /// trusting an answer: a claim posted earlier than that was a guess.
    pub asked_at: u64,
    /// The last moment `dispute` is accepted.
    pub challenge_ends_at: u64,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Token,
    BondAmount,
    ChallengeWindow,
    Resolvers,
    Assertion(u64),
    AssertionEscrow(u64),
    NextId,
    Paused,
    /// Basis points (0–1000) of the bond paid to whoever calls `finalize` as
    /// an incentive for prompt finalization. 0 means no reward is taken; the
    /// full bond is returned to the asserter (original behavior).
    FinalizeRewardBps,
    RotationProposal,
    AdminRotationProposal,
    /// Seconds after `dispute` opens during which `resolve` must reach a
    /// strict majority before `reclaim_stalled_dispute` becomes callable.
    /// Unset means 0: the stalled-dispute fallback is disabled entirely, no
    /// permissionless recovery path exists and bonds can remain frozen
    /// indefinitely, the pre-#166 behavior. See `set_stall_timeout`.
    StallTimeoutSecs,
    /// When `dispute` was called for assertion `u64`. Kept as a separate
    /// storage key rather than a field on `Assertion` so adding it does not
    /// break decoding of assertions already persisted before this upgrade
    /// (#184). `None` means the assertion was disputed before this upgrade
    /// or is still pending; `Some(ts)` is the ledger timestamp at dispute.
    DisputedAt(u64),
    /// The question behind assertion `u64`. A separate key for the same reason
    /// as `DisputedAt`: `Assertion` keeps its shape. Absent for assertions
    /// posted with `assert_outcome`.
    Claim(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidResolverCount = 3,
    AssertionNotFound = 4,
    NotPending = 5,
    NotDisputed = 6,
    ChallengeWindowClosed = 7,
    ChallengeWindowOpen = 8,
    NotAResolver = 9,
    AlreadyVoted = 10,
    Paused = 11,
    /// `bond_amount` was not positive, or exceeded `MAX_BOND_AMOUNT`.
    InvalidBondAmount = 12,
    InvalidChallengeWindow = 13,
    TooManyResolvers = 14,
    /// `finalize_reward_bps` was greater than `MAX_FINALIZE_REWARD_BPS` (1000).
    InvalidFinalizeReward = 15,
    DuplicateResolvers = 16,
    RotationInProgress = 17,
    NoRotationProposal = 18,
    ResolverNotInCommittee = 19,
    RotationTargetAlreadyResolver = 20,
    NotProposer = 21,
    /// The caller is the asserter of the assertion they are trying to dispute.
    /// An asserter disputing their own assertion would consume the one dispute
    /// slot without any economic risk (they receive both bonds back regardless
    /// of the resolver vote), nullifying the bond-forfeiture deterrent.
    SelfDispute = 22,
    NoAdminRotationProposal = 23,
    /// `reclaim_stalled_dispute` was called on an assertion whose dispute
    /// opened without a stall timeout configured (0 = fallback disabled), or
    /// whose disputed_at predates this upgrade and cannot be timed out.
    StallTimeoutNotConfigured = 24,
    /// `reclaim_stalled_dispute` was called before the stall timeout elapsed
    /// since the dispute opened. The assertion still requires normal
    /// resolution by the snapshotted committee.
    DisputeNotStalled = 25,
    /// `set_stall_timeout` was called with a value greater than
    /// `MAX_STALL_TIMEOUT_SECS`.
    InvalidStallTimeout = 26,
    /// The caller is on the snapshotted resolver committee and is also the
    /// assertion's asserter or disputer. A party voting on their own case
    /// biases (and, on a size-1 committee, determines) the outcome.
    SelfVote = 27,
    /// The token transfer did not result in the expected balance change.
    TokenTransferMismatch = 28,
    /// `question` was empty or longer than `MAX_QUESTION_BYTES`, or `source`
    /// was longer than `MAX_SOURCE_BYTES`.
    InvalidClaim = 29,
    /// The assertion exists but was posted with `assert_outcome`, so the
    /// contract does not know what it is about.
    ClaimNotFound = 30,
}

const DAY_IN_LEDGERS: u32 = 17280;
const INSTANCE_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_LIFETIME_THRESHOLD: u32 = INSTANCE_BUMP_AMOUNT - DAY_IN_LEDGERS;

/// Persistent `Assertion` entries get the same 30-day TTL bump as instance
/// storage, applied every time an assertion is written. A `challenge_window_secs`
/// of at most `MAX_CHALLENGE_WINDOW_SECS` (7 days) leaves comfortable headroom
/// within that 30-day bump for the window to elapse and for `finalize`,
/// `dispute`, or a resolver's `resolve` to actually be called afterward.
const ASSERTION_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const ASSERTION_LIFETIME_THRESHOLD: u32 = ASSERTION_BUMP_AMOUNT - DAY_IN_LEDGERS;
const MAX_CHALLENGE_WINDOW_SECS: u64 = 7 * 24 * 60 * 60;

/// Upper bound for `set_stall_timeout`. Generous enough for any realistic
/// committee recovery timeline, while leaving 23 days of TTL headroom
/// within the 30-day assertion bump (same headroom `finalize` gets via
/// `MAX_CHALLENGE_WINDOW_SECS`). A stall timeout equal to the full bump
/// would leave zero headroom: the assertion could be archived before
/// `reclaim_stalled_dispute` can run.
const MAX_STALL_TIMEOUT_SECS: u64 = 7 * 24 * 60 * 60;

/// A resolver committee larger than this gets copied in full onto every
/// disputed assertion (see `Assertion.resolvers`), so an unbounded size
/// would grow the storage and iteration cost of every future dispute.
const MAX_RESOLVERS: u32 = 21;

/// Limits on the text `assert_claim` stores, in UTF-8 bytes. Enough for one
/// precise question and one link, while keeping the storage an asserter can
/// add per assertion small and fixed.
pub const MAX_QUESTION_BYTES: u32 = 280;
pub const MAX_SOURCE_BYTES: u32 = 200;

/// The reward is expressed in basis points of the bond. Capping at 1000 bps
/// (10 %) keeps the incentive meaningful without allowing a deployment to
/// accidentally haircut the asserter's bond by more than a tenth.
pub const MAX_FINALIZE_REWARD_BPS: u32 = 1_000;

/// `bond_amount` is bounded by the tighter of two independent overflow
/// constraints:
///
/// 1. **Dispute-balance-sum.** The asserter's and disputer's bonds (each
///    `bond_amount`) both land in the contract's token balance across
///    `assert_outcome` and `dispute`. The SAC token panics with a balance
///    overflow inside `receive_balance` once that sum exceeds `i128::MAX`,
///    so `2 * bond_amount` must stay in range.
/// 2. **Finalize reward-multiply.** `finalize` computes the caller's
///    reward as `assertion.bond * (reward_bps as i128) / 10_000` — the
///    multiply happens *before* the divide, so `bond_amount *
///    MAX_FINALIZE_REWARD_BPS` must independently stay in range, for any
///    `reward_bps` up to `MAX_FINALIZE_REWARD_BPS`.
///
/// `MAX_FINALIZE_REWARD_BPS` (1000) is greater than the `2` from the first
/// constraint, so the reward-multiply constraint is tighter and is what
/// currently binds: `i128::MAX / MAX_FINALIZE_REWARD_BPS` is ~500x smaller
/// than `i128::MAX / 2`. Deriving `MAX_BOND_AMOUNT` as the minimum of both
/// keeps this correct automatically if `MAX_FINALIZE_REWARD_BPS` — or a
/// future divisor introduced elsewhere — ever changes.
const MAX_BOND_AMOUNT: i128 = {
    let dispute_balance_sum_bound = i128::MAX / 2;
    let reward_multiply_bound = i128::MAX / (MAX_FINALIZE_REWARD_BPS as i128);
    if dispute_balance_sum_bound < reward_multiply_bound {
        dispute_balance_sum_bound
    } else {
        reward_multiply_bound
    }
};

// Compile-time guard: if a future change to either constant ever makes
// `MAX_BOND_AMOUNT * MAX_FINALIZE_REWARD_BPS` overflow again, fail the build
// instead of silently reintroducing the finalize reward-multiply overflow.
const _: () = assert!(MAX_BOND_AMOUNT
    .checked_mul(MAX_FINALIZE_REWARD_BPS as i128)
    .is_some());

#[contract]
pub struct Tholos;

#[contractimpl]
impl Tholos {
    /// Pins `admin` atomically with contract creation. Soroban invokes a
    /// contract's constructor (a function literally named `__constructor`)
    /// as part of the same `CreateContractV2` host operation that creates
    /// the instance, and the host will not accept a separate, later
    /// invocation of it: no other transaction can ever execute in between
    /// "this contract now exists" and "its admin is recorded", so unlike a
    /// deploy-then-call-`initialize(admin)` two-step, there is no window
    /// for a third party watching the mempool to submit their own call
    /// first and become admin of an instance someone else paid to deploy
    /// (#158). The rest of the deployment-wide config is still pinned by a
    /// separate `initialize` call below, but that call no longer accepts an
    /// `admin` parameter at all: it authenticates against the admin fixed
    /// here, so nothing a later caller supplies can change who holds the
    /// role.
    pub fn __constructor(env: Env, admin: Address) {
        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        Self::touch_instance_ttl(&env);
    }

    /// Initializes the contract. `resolvers` must have an odd length so a
    /// simple majority vote can never tie. Size-1 is legal. Combined with
    /// `SelfVote` and the default stall timeout of 0, a dispute whose sole
    /// resolver is also a party cannot reach a majority and cannot be
    /// reclaimed — a documented liveness trade-off, not a hidden hole.
    /// `finalize_reward_bps` sets the fraction of the bond (in basis
    /// points, 0–1000) paid to whoever calls `finalize` as an incentive
    /// for prompt finalization; 0 disables the reward entirely and
    /// preserves the original behavior where the full bond is returned to
    /// the asserter. Requires the signature of the admin `__constructor`
    /// fixed at deploy time (this call takes no `admin` parameter of its
    /// own; see `__constructor`'s doc comment for why). Fails with
    /// `AlreadyInitialized` if called twice.
    ///
    /// `set_paused`/`set_bond_amount`/`update_resolvers` are callable
    /// before this too, harmlessly: this overwrites their state anyway.
    pub fn initialize(
        env: Env,
        token: Address,
        bond_amount: i128,
        challenge_window_secs: u64,
        resolvers: Vec<Address>,
        finalize_reward_bps: u32,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Token) {
            return Err(Error::AlreadyInitialized);
        }
        if resolvers.is_empty() || resolvers.len().is_multiple_of(2) {
            return Err(Error::InvalidResolverCount);
        }
        if resolvers.len() > MAX_RESOLVERS {
            return Err(Error::TooManyResolvers);
        }
        Self::assert_unique_resolvers(&resolvers)?;
        if bond_amount <= 0 || bond_amount > MAX_BOND_AMOUNT {
            return Err(Error::InvalidBondAmount);
        }
        if challenge_window_secs == 0 || challenge_window_secs > MAX_CHALLENGE_WINDOW_SECS {
            return Err(Error::InvalidChallengeWindow);
        }
        if finalize_reward_bps > MAX_FINALIZE_REWARD_BPS {
            return Err(Error::InvalidFinalizeReward);
        }

        // Set by `__constructor`, which every live instance has already run
        // by the time any call reaches here; `NotInitialized` is defensive
        // (matches every other Admin lookup in this contract) rather than a
        // reachable path in practice.
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();

        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::BondAmount, &bond_amount);
        env.storage()
            .instance()
            .set(&DataKey::ChallengeWindow, &challenge_window_secs);
        env.storage()
            .instance()
            .set(&DataKey::Resolvers, &resolvers);
        env.storage().instance().set(&DataKey::NextId, &0u64);
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage()
            .instance()
            .set(&DataKey::FinalizeRewardBps, &finalize_reward_bps);
        Self::touch_instance_ttl(&env);

        Ok(())
    }

    /// Proposes a deployment-admin rotation. Only the current admin may
    /// authorize the proposal; authority remains unchanged until the proposed
    /// address calls `accept_admin`.
    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        let current_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        current_admin.require_auth();
        Self::touch_instance_ttl(&env);

        env.storage().instance().set(
            &DataKey::AdminRotationProposal,
            &AdminRotationProposal {
                new_admin: new_admin.clone(),
            },
        );
        AdminRotationProposed {
            new_admin,
            proposed_by: current_admin,
        }
        .publish(&env);

        Ok(())
    }

    /// Completes the pending deployment-admin rotation. The proposed address
    /// must authorize this call, so a current admin cannot complete a rotation
    /// without the new admin's consent. Fails when no proposal exists.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let proposal: AdminRotationProposal = env
            .storage()
            .instance()
            .get(&DataKey::AdminRotationProposal)
            .ok_or(Error::NoAdminRotationProposal)?;
        proposal.new_admin.require_auth();
        let old_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        Self::touch_instance_ttl(&env);

        env.storage()
            .instance()
            .set(&DataKey::Admin, &proposal.new_admin);
        env.storage()
            .instance()
            .remove(&DataKey::AdminRotationProposal);
        AdminUpdated {
            old_admin,
            new_admin: proposal.new_admin,
        }
        .publish(&env);

        Ok(())
    }

    /// Replaces the resolver committee. Only callable by the admin fixed at
    /// `__constructor`. `new_resolvers` must have an odd length so a simple
    /// majority vote can never tie. Callable even while paused, so a
    /// compromised committee can be replaced without waiting to unpause.
    ///
    /// This is the emergency override path. It supersedes any in-flight
    /// self-rotation vote: an open `RotationProposal` is cleared (emitting
    /// `RotationCancelled` when one was present), so a proposal can never
    /// execute against a committee it wasn't built for. Day-to-day committee
    /// changes go through `propose_rotation` / `vote_rotation` instead.
    ///
    /// `admin` is fixed by `__constructor`, not `initialize`, so this
    /// succeeds as soon as the contract has been deployed, even before
    /// `initialize` is ever called; a committee set this early is discarded
    /// the moment `initialize` runs, since it unconditionally sets
    /// `DataKey::Resolvers` to its own parameter.
    pub fn update_resolvers(env: Env, new_resolvers: Vec<Address>) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Self::touch_instance_ttl(&env);

        if new_resolvers.is_empty() || new_resolvers.len().is_multiple_of(2) {
            return Err(Error::InvalidResolverCount);
        }
        if new_resolvers.len() > MAX_RESOLVERS {
            return Err(Error::TooManyResolvers);
        }
        Self::assert_unique_resolvers(&new_resolvers)?;

        // Admin override cancels any committee-driven rotation in flight. The
        // only other way the committee changes is rotation execution, which
        // also clears the proposal, so a live proposal always matches the
        // current committee it was validated against.
        if let Some(proposal) = env
            .storage()
            .instance()
            .get::<_, RotationProposal>(&DataKey::RotationProposal)
        {
            env.storage().instance().remove(&DataKey::RotationProposal);
            RotationCancelled {
                old_resolver: proposal.old_resolver,
                new_resolver: proposal.new_resolver,
            }
            .publish(&env);
        }

        env.storage()
            .instance()
            .set(&DataKey::Resolvers, &new_resolvers);
        ResolversUpdated {
            resolvers: new_resolvers,
        }
        .publish(&env);

        Ok(())
    }

    /// Proposes a single-slot committee rotation: remove `old_resolver` (must be
    /// a current resolver) and add `new_resolver` (must not already be one). Only
    /// a current resolver may propose, and only one rotation may be open at a
    /// time. The proposal is decided by a strict majority of the live committee
    /// (the same threshold used to resolve disputes) via `vote_rotation`. The
    /// committee written on execution is the same `Resolvers` slot `update_resolvers`
    /// writes, so a rotation has no effect on disputes already open (their
    /// committee was snapshotted at `dispute` time). Pause-exempt, like
    /// `update_resolvers`.
    pub fn propose_rotation(
        env: Env,
        resolver: Address,
        old_resolver: Address,
        new_resolver: Address,
    ) -> Result<(), Error> {
        // Audited via: test_cannot_propose_rotation_by_non_resolver (NotAResolver),
        // test_cannot_propose_rotation_for_non_member (ResolverNotInCommittee),
        // test_cannot_propose_rotation_with_duplicate_new (RotationTargetAlreadyResolver),
        // test_rotation_in_progress_blocks_second_proposal (RotationInProgress).
        let committee: Vec<Address> = Self::get(&env, &DataKey::Resolvers)?;
        resolver.require_auth();
        Self::touch_instance_ttl(&env);
        if !committee.contains(&resolver) {
            return Err(Error::NotAResolver);
        }
        if env.storage().instance().has(&DataKey::RotationProposal) {
            return Err(Error::RotationInProgress);
        }
        if !committee.contains(&old_resolver) {
            return Err(Error::ResolverNotInCommittee);
        }
        if committee.contains(&new_resolver) || old_resolver == new_resolver {
            return Err(Error::RotationTargetAlreadyResolver);
        }

        let proposal = RotationProposal {
            old_resolver: old_resolver.clone(),
            new_resolver: new_resolver.clone(),
            proposed_by: resolver.clone(),
            yes: Vec::new(&env),
            no: Vec::new(&env),
        };
        env.storage()
            .instance()
            .set(&DataKey::RotationProposal, &proposal);
        RotationProposed {
            old_resolver,
            new_resolver,
            proposed_by: resolver,
        }
        .publish(&env);

        Ok(())
    }

    /// A resolver votes on the open rotation proposal. `approve` records a yes or
    /// no (both prevent re-voting). Once yes-votes reach a strict majority of the
    /// live committee, the rotation executes immediately: `old_resolver` is swapped
    /// for `new_resolver` in the live committee, and the proposal is cleared.
    /// If the remaining unvoted resolvers can no longer supply enough yes-votes to
    /// reach a majority, the proposal is cancelled automatically (deadlock guard).
    /// Returns `Some(true)` if the rotation executed, `Some(false)` if it was
    /// auto-cancelled as dead, and `None` if the proposal remains open.
    pub fn vote_rotation(
        env: Env,
        resolver: Address,
        approve: bool,
    ) -> Result<Option<bool>, Error> {
        // Audited via: test_rotation_requires_majority_then_executes (execute path),
        // test_rotation_vote_twice_fails (AlreadyVoted),
        // test_non_resolver_cannot_vote_rotation (NotAResolver),
        // test_deadlock_autocancels_rotation (deadlock guard),
        // test_cannot_vote_rotation_without_proposal (NoRotationProposal below).
        let mut proposal: RotationProposal = env
            .storage()
            .instance()
            .get(&DataKey::RotationProposal)
            // NoRotationProposal: triggered by test_cannot_vote_rotation_without_proposal.
            .ok_or(Error::NoRotationProposal)?;
        resolver.require_auth();
        Self::touch_instance_ttl(&env);

        let committee: Vec<Address> = Self::get(&env, &DataKey::Resolvers)?;
        if !committee.contains(&resolver) {
            return Err(Error::NotAResolver);
        }
        if proposal.yes.contains(&resolver) || proposal.no.contains(&resolver) {
            return Err(Error::AlreadyVoted);
        }

        if approve {
            proposal.yes.push_back(resolver.clone());
        } else {
            proposal.no.push_back(resolver.clone());
        }

        let n = committee.len();
        let majority = Self::majority_threshold(n);

        if proposal.yes.len() >= majority {
            // Execute: swap old -> new in the live committee. The proposal is
            // the only live reference to the old/new pair, and the committee
            // has not changed since the proposal was validated (update_resolvers
            // and rotation execution both clear the proposal), so the swap is
            // always well-formed.
            let mut new_committee = Vec::new(&env);
            for addr in committee.iter() {
                if addr == proposal.old_resolver {
                    new_committee.push_back(proposal.new_resolver.clone());
                } else {
                    new_committee.push_back(addr);
                }
            }

            env.storage()
                .instance()
                .set(&DataKey::Resolvers, &new_committee);
            env.storage().instance().remove(&DataKey::RotationProposal);
            RotationExecuted {
                old_resolver: proposal.old_resolver.clone(),
                new_resolver: proposal.new_resolver.clone(),
            }
            .publish(&env);
            ResolversUpdated {
                resolvers: new_committee,
            }
            .publish(&env);
            return Ok(Some(true));
        }

        // Deadlock guard: yes-votes cast plus every still-unvoted resolver still
        // can't reach a majority, so the proposal can never pass. Cancel it.
        let remaining = n - proposal.yes.len() - proposal.no.len();
        if proposal.yes.len() + remaining < majority {
            env.storage().instance().remove(&DataKey::RotationProposal);
            RotationCancelled {
                old_resolver: proposal.old_resolver.clone(),
                new_resolver: proposal.new_resolver.clone(),
            }
            .publish(&env);
            return Ok(Some(false));
        }

        env.storage()
            .instance()
            .set(&DataKey::RotationProposal, &proposal);
        RotationVoted {
            resolver,
            approve,
            yes_count: proposal.yes.len(),
            no_count: proposal.no.len(),
        }
        .publish(&env);
        Ok(None)
    }

    /// Cancels the open rotation proposal. The proposer may cancel at any time.
    /// Any current resolver may also cancel once the proposal can no longer reach
    /// a majority (deadlock guard), so a lost proposer key can't permanently
    /// block rotation. Emits `RotationCancelled`.
    pub fn cancel_rotation(env: Env, resolver: Address) -> Result<(), Error> {
        // Audited via: test_proposer_can_cancel_rotation (proposer cancel),
        // test_non_proposer_cannot_cancel_passable_rotation (NotProposer),
        // test_cannot_cancel_rotation_without_proposal (NoRotationProposal below).
        let proposal: RotationProposal = env
            .storage()
            .instance()
            .get(&DataKey::RotationProposal)
            // NoRotationProposal: triggered by test_cannot_cancel_rotation_without_proposal.
            .ok_or(Error::NoRotationProposal)?;
        resolver.require_auth();
        Self::touch_instance_ttl(&env);

        let committee: Vec<Address> = Self::get(&env, &DataKey::Resolvers)?;
        if !committee.contains(&resolver) {
            return Err(Error::NotAResolver);
        }

        // Proposer may always cancel; anyone may cancel a proposal that can no
        // longer pass. Otherwise a non-proposer touching a still-passable
        // proposal is rejected.
        let n = committee.len();
        let majority = Self::majority_threshold(n);
        let remaining = n - proposal.yes.len() - proposal.no.len();
        let can_cancel =
            resolver == proposal.proposed_by || proposal.yes.len() + remaining < majority;
        if !can_cancel {
            return Err(Error::NotProposer);
        }

        env.storage().instance().remove(&DataKey::RotationProposal);
        RotationCancelled {
            old_resolver: proposal.old_resolver,
            new_resolver: proposal.new_resolver,
        }
        .publish(&env);

        Ok(())
    }

    /// Pauses or unpauses new assertions, disputes, resolver votes, and
    /// finalization. A pending assertion may have had no real opportunity to
    /// be disputed during its challenge window if that window overlapped a
    /// pause, so `finalize` is blocked too rather than letting it finalize
    /// uncontested; it becomes callable again once unpaused. Only callable by
    /// the admin fixed at `__constructor`, so this succeeds as soon as the
    /// contract has been deployed, even before `initialize` is ever called;
    /// a pause set this early is discarded the moment `initialize` runs,
    /// since it unconditionally sets `DataKey::Paused` to `false`.
    pub fn set_paused(env: Env, paused: bool) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Self::touch_instance_ttl(&env);

        env.storage().instance().set(&DataKey::Paused, &paused);
        PauseUpdated { paused }.publish(&env);

        Ok(())
    }

    /// Updates the bond amount required for assertions created from this
    /// point on. Only callable by the admin fixed at `__constructor`, validated
    /// against the same bounds `initialize` already enforces
    /// (`new_bond_amount > 0`, `new_bond_amount <= MAX_BOND_AMOUNT`).
    /// Pause-exempt, like `update_resolvers` and `set_paused`.
    ///
    /// This only affects assertions created after the change: `Assertion.bond`
    /// pins the bond amount at the moment `assert_outcome` creates the
    /// assertion, and every payout path (`dispute`, `finalize`, `resolve`)
    /// reads `assertion.bond`, never the live `DataKey::BondAmount`. An
    /// already-open assertion's payout is therefore unaffected by a later
    /// `set_bond_amount` call.
    ///
    /// Callable before `initialize` too (`admin` is fixed by
    /// `__constructor`), but a value set that early is discarded once
    /// `initialize` runs, since it unconditionally overwrites
    /// `DataKey::BondAmount`. Fails with `InvalidBondAmount` if
    /// `new_bond_amount` is zero, negative, or greater than
    /// `MAX_BOND_AMOUNT`.
    pub fn set_bond_amount(env: Env, new_bond_amount: i128) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Self::touch_instance_ttl(&env);

        if new_bond_amount <= 0 || new_bond_amount > MAX_BOND_AMOUNT {
            return Err(Error::InvalidBondAmount);
        }

        env.storage()
            .instance()
            .set(&DataKey::BondAmount, &new_bond_amount);

        BondAmountUpdated {
            bond_amount: new_bond_amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Configures the stalled-dispute timeout (#166). After a `dispute`
    /// has been open for `stall_timeout_secs` without `resolve` reaching a
    /// strict majority, `reclaim_stalled_dispute` becomes callable by anyone
    /// and returns both bonds to their original owners with no winner.
    ///
    /// `0` disables the fallback (the pre-#166 behavior): bonds of a
    /// stalled dispute can then remain frozen indefinitely. Pause-exempt,
    /// like `set_bond_amount`: a stall timeout that lapses across a pause
    /// costs nothing — the fallback pays no one and no reward applies —
    /// but `reclaim_stalled_dispute` itself is blocked while paused so a
    /// paused deployment cannot be drained by the fallback racing a normal
    /// `resolve` that never got a chance to act.
    ///
    /// The timeout only applies to assertions disputed after this upgrade:
    /// their `disputed_at` is pinned by `dispute`. Assertions disputed
    /// before the upgrade (or while no timeout was configured) have
    /// `disputed_at == None` and are never reclaimable, since a timeout
    /// configured after the fact would retroactively apply to disputes
    /// opened under different expectations.
    ///
    /// Only callable by the admin. Fails with `InvalidStallTimeout` if
    /// `stall_timeout_secs` exceeds `MAX_STALL_TIMEOUT_SECS` (7 days).
    pub fn set_stall_timeout(env: Env, stall_timeout_secs: u64) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Self::touch_instance_ttl(&env);

        // 0 is always valid: it means "disable the fallback", not an error.
        if stall_timeout_secs > MAX_STALL_TIMEOUT_SECS {
            return Err(Error::InvalidStallTimeout);
        }

        env.storage()
            .instance()
            .set(&DataKey::StallTimeoutSecs, &stall_timeout_secs);

        StallTimeoutUpdated { stall_timeout_secs }.publish(&env);

        Ok(())
    }

    /// Permissionless liveness fallback for a stalled dispute (#166).
    /// Callable by anyone once the deployment's stall timeout has elapsed
    /// since the dispute opened without `resolve` reaching a strict
    /// majority. Returns both bonds to their original owners — the
    /// asserter gets their bond back, the disputer gets their bond back —
    /// with no winner and no forfeiture.
    ///
    /// Outcome rule (confirmed with the maintainer): no-winner, not
    /// default-to-asserted. The disputer did contest the claim; the process
    /// broke down because the committee failed, not because the challenge
    /// was weak. Defaulting to the asserted outcome would forfeit the
    /// disputer's bond over a dispute never adjudicated, and would hand the
    /// asserter an incentive to stall the committee (bribe, DoS, wait out
    /// unresponsive resolvers) since stalling would win the case for free.
    /// No-winner removes that incentive: stalling benefits nobody.
    ///
    /// The assertion ends in `Status::Resolved` with `final_outcome: None`,
    /// which no existing reader can confuse with a majority outcome: every
    /// pre-#166 resolution writes `final_outcome: Some(_)`. Indexers
    /// treating `Resolved` + `None` as "voided, bonds returned" is the
    /// documented interpretation.
    ///
    /// Mirrors `finalize`'s permissionless-after-a-deadline shape: `caller`
    /// must authorize (no reward is paid, but the event records who
    /// triggered the recovery). Fails with `Paused` while paused, and with
    /// `StallTimeoutNotConfigured` / `DisputeNotStalled` as documented.
    pub fn reclaim_stalled_dispute(env: Env, caller: Address, id: u64) -> Result<(), Error> {
        Self::require_not_paused(&env)?;
        caller.require_auth();
        Self::touch_instance_ttl(&env);

        let stall_timeout_secs: u64 = env
            .storage()
            .instance()
            .get(&DataKey::StallTimeoutSecs)
            .unwrap_or(0);

        let mut assertion = Self::get_assertion(&env, id)?;
        if assertion.status != Status::Disputed {
            return Err(Error::NotDisputed);
        }
        if stall_timeout_secs == 0 {
            return Err(Error::StallTimeoutNotConfigured);
        }
        // Pre-upgrade disputes have no DisputedAt entry (never set). They
        // are not reclaimable under a timeout configured after the fact;
        // see set_stall_timeout's doc comment. Keeping disputed_at as a
        // separate storage key avoids adding a field to Assertion, which
        // would break decoding of pre-upgrade assertions (#184).
        let disputed_at: Option<u64> = env.storage().persistent().get(&DataKey::DisputedAt(id));
        let disputed_at = match disputed_at {
            Some(ts) => ts,
            None => return Err(Error::StallTimeoutNotConfigured),
        };
        if env.ledger().timestamp() < disputed_at + stall_timeout_secs {
            return Err(Error::DisputeNotStalled);
        }

        let disputer = assertion
            .disputer
            .clone()
            .expect("a Disputed assertion always has a disputer set by dispute()");

        // State is written before the external token transfers below so a
        // reentrant call from a non-standard token sees this assertion as
        // already resolved, rather than still Disputed and reclaimable twice.
        assertion.status = Status::Resolved;
        assertion.final_outcome = None;
        Self::set_assertion(&env, id, &assertion);

        let token_id: Address = Self::get(&env, &DataKey::Token)?;
        let token_client = token::Client::new(&env, &token_id);
        // Each side receives exactly what they actually deposited, not the
        // nominal bond. With a fee-on-transfer token the contract received
        // less than the nominal amount for each deposit, so paying the raw
        // `assertion.bond` to each side would either trap on insufficient
        // balance (bricking this liveness fallback for exactly the disputes
        // most in need of it) or overpay from other assertions' pooled
        // funds (#207). Post-#164 accounting, `assertion.bond` records the
        // asserter's actually-received amount and the per-assertion escrow
        // holds both deposits, so the disputer's deposit is the remainder.
        // Two separate transfers, not one combined: the two recipients are
        // unrelated parties and neither is owed the other's half.
        let escrow = Self::get_assertion_escrow(&env, id, &assertion);
        let asserter_payout = assertion.bond.min(escrow);
        let disputer_payout = (escrow - asserter_payout).max(0);
        // Mirror `resolve` and `finalize`: never pay out more than the
        // contract's live token balance, so a shortfall fails clean or
        // pays what is actually available rather than trapping.
        let mut available = token_client.balance(&env.current_contract_address());
        let asserter_payout = asserter_payout.min(available);
        available -= asserter_payout;
        let disputer_payout = disputer_payout.min(available);
        token_client.transfer(
            &env.current_contract_address(),
            &assertion.asserter,
            &asserter_payout,
        );
        token_client.transfer(&env.current_contract_address(), &disputer, &disputer_payout);

        StalledDisputeReclaimed {
            id,
            asserter: assertion.asserter.clone(),
            disputer,
            refunded: asserter_payout,
            caller,
        }
        .publish(&env);

        Ok(())
    }

    fn require_not_paused(env: &Env) -> Result<(), Error> {
        let paused: bool = env
            .storage()
            .instance()
            .get(&DataKey::Paused)
            .ok_or(Error::NotInitialized)?;
        if paused {
            return Err(Error::Paused);
        }
        Ok(())
    }

    fn transfer_in(
        env: &Env,
        token_client: &token::Client,
        from: &Address,
        amount: i128,
    ) -> Result<i128, Error> {
        let contract = env.current_contract_address();
        let balance_before = token_client.balance(&contract);

        token_client.transfer(from, &contract, &amount);

        let balance_after = token_client.balance(&contract);
        let received = balance_after
            .checked_sub(balance_before)
            .ok_or(Error::TokenTransferMismatch)?;

        if received <= 0 {
            return Err(Error::TokenTransferMismatch);
        }

        Ok(received)
    }

    /// Posts a bonded claim about an outcome. Returns the new assertion id.
    ///
    /// The contract does not learn what the claim is about: the caller has to
    /// keep that mapping. Use `assert_claim` to record the question on-chain.
    pub fn assert_outcome(env: Env, asserter: Address, outcome: bool) -> Result<u64, Error> {
        Self::open_assertion(&env, asserter, outcome, None)
    }

    /// Posts a bonded answer to a yes/no question and stores the question next
    /// to it. Returns the new assertion id, which works with `dispute`,
    /// `resolve`, and `finalize` like any other.
    ///
    /// `asserter` signs the text along with the answer, and nothing can change
    /// it afterwards. The same question may be posted more than once, so a
    /// consumer must decide which id it accepts; see INTEGRATION.md.
    ///
    /// Fails with `InvalidClaim` if `question` is empty or either text is over
    /// its limit.
    pub fn assert_claim(
        env: Env,
        asserter: Address,
        question: String,
        source: String,
        outcome: bool,
    ) -> Result<u64, Error> {
        if question.is_empty()
            || question.len() > MAX_QUESTION_BYTES
            || source.len() > MAX_SOURCE_BYTES
        {
            return Err(Error::InvalidClaim);
        }
        Self::open_assertion(&env, asserter, outcome, Some(Claim { question, source }))
    }

    fn open_assertion(
        env: &Env,
        asserter: Address,
        outcome: bool,
        claim: Option<Claim>,
    ) -> Result<u64, Error> {
        Self::require_not_paused(env)?;
        asserter.require_auth();
        Self::touch_instance_ttl(env);

        let bond_amount: i128 = Self::get(env, &DataKey::BondAmount)?;

        // The new id is reserved and the assertion written before the
        // external token transfer below, so a reentrant call during the
        // transfer can't be allocated the same not-yet-incremented id.
        let id: u64 = Self::get(env, &DataKey::NextId)?;
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        let assertion = Assertion {
            asserter: asserter.clone(),
            final_outcome: None,
            outcome,
            bond: bond_amount,
            opened_at: env.ledger().timestamp(),
            status: Status::Pending,
            disputer: None,

            votes_for_outcome: 0,
            votes_against_outcome: 0,
            voted: Vec::new(env),
            resolvers: Vec::new(env),
            finalizer: None,
        };
        // Before `set_assertion`, which extends the claim's TTL with its own.
        if let Some(claim) = &claim {
            env.storage().persistent().set(&DataKey::Claim(id), claim);
        }
        Self::set_assertion(env, id, &assertion);
        // Initialize escrow before the external token transfer.
        // This ensures a reentrant dispute accounts only for the amount
        // actually received, rather than falling back to the nominal bond.
        Self::set_assertion_escrow(env, id, 0);

        let token_id: Address = Self::get(env, &DataKey::Token)?;
        let token_client = token::Client::new(env, &token_id);
        let received = Self::transfer_in(env, &token_client, &asserter, bond_amount)?;

        // The token transfer is an external call and may re-enter Tholos.
        // Reload the assertion so a reentrant dispute cannot be overwritten
        // by the stale pre-transfer snapshot.
        let current_assertion = Self::get_assertion(env, id)?;

        if current_assertion.status == Status::Pending
            || current_assertion.status == Status::Disputed
        {
            let mut updated_assertion = current_assertion.clone();
            updated_assertion.bond = received;
            Self::set_assertion(env, id, &updated_assertion);
        }

        // Add this deposit to whatever escrow was already recorded.
        // In a reentrant dispute, the disputer's deposit is already there.
        let escrow = Self::get_assertion_escrow(env, id, &current_assertion)
            .checked_add(received)
            .ok_or(Error::TokenTransferMismatch)?;

        Self::set_assertion_escrow(env, id, escrow);
        Asserted {
            id,
            asserter,
            outcome,
        }
        .publish(env);
        if let Some(Claim { question, source }) = claim {
            Claimed {
                id,
                question,
                source,
            }
            .publish(env);
        }

        Ok(id)
    }

    /// Disputes a pending assertion within the challenge window by matching its bond.
    pub fn dispute(env: Env, disputer: Address, id: u64) -> Result<(), Error> {
        Self::require_not_paused(&env)?;
        disputer.require_auth();
        Self::touch_instance_ttl(&env);

        let mut assertion = Self::get_assertion(&env, id)?;
        if assertion.status != Status::Pending {
            return Err(Error::NotPending);
        }

        // An asserter must not be allowed to dispute their own assertion.
        // Doing so would consume the one dispute slot and guarantee the asserter
        // receives both bonds back regardless of the resolver vote (since
        // `resolve` pays the winner, and winner == asserter == disputer either
        // way), nullifying the bond-forfeiture deterrent entirely.
        if disputer == assertion.asserter {
            return Err(Error::SelfDispute);
        }

        let window: u64 = Self::get(&env, &DataKey::ChallengeWindow)?;
        if env.ledger().timestamp() > assertion.opened_at + window {
            return Err(Error::ChallengeWindowClosed);
        }

        // Snapshot the current resolver committee onto the assertion: voting
        // and majority for this dispute are decided against this snapshot
        // for its whole lifetime, not the live committee, so a later
        // `update_resolvers` can't change who gets to decide it.
        assertion.resolvers = Self::get(&env, &DataKey::Resolvers)?;

        // State is written before the external token transfer below so that
        // a reentrant call from a non-standard token sees this assertion as
        // already disputed, rather than still `Pending`.
        assertion.disputer = Some(disputer.clone());
        assertion.status = Status::Disputed;
        // Pinned at the moment the dispute opens: the stall clock for
        // `reclaim_stalled_dispute` (#166) starts here, not at `opened_at`,
        // because this is the moment both bonds are committed and the
        // committee snapshot takes over. Stored as a separate key so
        // pre-upgrade Assertion structs decode unchanged (#184).
        let disputed_at_key = DataKey::DisputedAt(id);
        env.storage()
            .persistent()
            .set(&disputed_at_key, &env.ledger().timestamp());
        env.storage().persistent().extend_ttl(
            &disputed_at_key,
            ASSERTION_LIFETIME_THRESHOLD,
            ASSERTION_BUMP_AMOUNT,
        );
        Self::set_assertion(&env, id, &assertion);

        let token_id: Address = Self::get(&env, &DataKey::Token)?;
        let token_client = token::Client::new(&env, &token_id);
        let received = Self::transfer_in(&env, &token_client, &disputer, assertion.bond)?;

        let escrow = Self::get_assertion_escrow(&env, id, &assertion)
            .checked_add(received)
            .ok_or(Error::TokenTransferMismatch)?;

        Self::set_assertion_escrow(&env, id, escrow);

        Disputed { id, disputer }.publish(&env);

        Ok(())
    }

    /// Finalizes a pending assertion once its challenge window has elapsed
    /// with no dispute. Fails with `Paused` if paused: a paused assertion may
    /// have had no real opportunity to be disputed during its challenge
    /// window (since `dispute` is also blocked while paused), so it must not
    /// be able to finalize uncontested until unpaused. `caller` must
    /// authorize the call unconditionally — regardless of whether
    /// `finalize_reward_bps` is zero — so the address recorded in
    /// `Assertion.finalizer` and the `Finalized` event is always a verified
    /// caller and cannot be spoofed. When `finalize_reward_bps` is non-zero,
    /// `caller` also receives `bond * finalize_reward_bps / 10_000` tokens as
    /// an incentive for prompt finalization and the asserter receives the
    /// remainder; when it is zero the full bond is returned to the asserter
    /// and no reward is paid. Returns the asserted outcome.
    pub fn finalize(env: Env, caller: Address, id: u64) -> Result<bool, Error> {
        Self::require_not_paused(&env)?;

        // Auth is required unconditionally: even when finalize_reward_bps is
        // zero and no reward is paid, the caller's address is written into
        // Assertion.finalizer and the Finalized event as the finalizer of
        // record. Requiring auth here ensures that value is always a verified
        // address, not an arbitrary one anyone could have passed in.
        caller.require_auth();
        Self::touch_instance_ttl(&env);

        let mut assertion = Self::get_assertion(&env, id)?;
        if assertion.status != Status::Pending {
            return Err(Error::NotPending);
        }

        let window: u64 = Self::get(&env, &DataKey::ChallengeWindow)?;
        if env.ledger().timestamp() <= assertion.opened_at + window {
            return Err(Error::ChallengeWindowOpen);
        }

        let escrow = Self::get_assertion_escrow(&env, id, &assertion);

        let reward_bps: u32 = Self::get(&env, &DataKey::FinalizeRewardBps)?;
        let reward = if reward_bps > 0 {
            escrow
                .checked_mul(reward_bps as i128)
                .ok_or(Error::TokenTransferMismatch)?
                / 10_000
        } else {
            0
        };

        // State is written before the external token transfers below so that
        // a reentrant call from a non-standard token sees this assertion as
        // already resolved, rather than still `Pending`.
        assertion.status = Status::Resolved;
        assertion.final_outcome = Some(assertion.outcome);
        assertion.finalizer = Some(caller.clone());
        Self::set_assertion(&env, id, &assertion);

        let token_id: Address = Self::get(&env, &DataKey::Token)?;
        let token_client = token::Client::new(&env, &token_id);
        let contract_balance = token_client.balance(&env.current_contract_address());

        if escrow > contract_balance {
            return Err(Error::TokenTransferMismatch);
        }

        if reward > 0 {
            // Pay the caller their reward first, then pay the asserter the
            // remainder. Both transfers happen after the state write above, so
            // a reentrant token can't trigger a second finalize on the same id.
            token_client.transfer(&env.current_contract_address(), &caller, &reward);
        }

        let asserter_payout = escrow - reward;
        token_client.transfer(
            &env.current_contract_address(),
            &assertion.asserter,
            &asserter_payout,
        );

        Finalized {
            id,
            outcome: assertion.outcome,
            finalizer: caller,
            reward,
        }
        .publish(&env);

        Ok(assertion.outcome)
    }

    /// A resolver votes on a disputed assertion. Once a strict majority of
    /// the resolver committee agrees, the assertion finalizes: the winning
    /// side (asserter if the original outcome stands, disputer otherwise)
    /// receives both bonds.
    pub fn resolve(
        env: Env,
        resolver: Address,
        id: u64,
        agrees_with_asserter: bool,
    ) -> Result<Option<bool>, Error> {
        Self::require_not_paused(&env)?;
        resolver.require_auth();
        Self::touch_instance_ttl(&env);

        let mut assertion = Self::get_assertion(&env, id)?;
        if assertion.status != Status::Disputed {
            return Err(Error::NotDisputed);
        }
        // Membership and majority are decided against the committee snapshot
        // taken when this assertion was disputed, not the live committee.
        if !assertion.resolvers.contains(&resolver) {
            return Err(Error::NotAResolver);
        }
        if assertion.voted.contains(&resolver) {
            return Err(Error::AlreadyVoted);
        }
        // Same idea as `SelfDispute` on `dispute`: a party to the case must
        // not sit on the committee vote that decides it.
        //
        // Deliberate liveness trade-off: initialize / update_resolvers still
        // accept any odd committee size, including 1. If the snapshot has
        // fewer disinterested members than majority_threshold (size-1 with
        // that member as a party; size-3 with both parties on the snapshot),
        // SelfVote makes a strict majority unreachable. reclaim_stalled_dispute
        // does not save this by default — stall timeout 0 is disabled — so
        // those disputes stay Disputed with both bonds frozen. See
        // test_size_one_conflicted_committee_cannot_resolve_when_stall_timeout_is_unset.
        if resolver == assertion.asserter || assertion.disputer.as_ref() == Some(&resolver) {
            return Err(Error::SelfVote);
        }

        assertion.voted.push_back(resolver);
        if agrees_with_asserter {
            assertion.votes_for_outcome += 1;
        } else {
            assertion.votes_against_outcome += 1;
        }

        let majority = Self::majority_threshold(assertion.resolvers.len());
        let winner_is_asserter = if assertion.votes_for_outcome >= majority {
            Some(true)
        } else if assertion.votes_against_outcome >= majority {
            Some(false)
        } else {
            None
        };

        let Some(winner_is_asserter) = winner_is_asserter else {
            Self::set_assertion(&env, id, &assertion);
            return Ok(None);
        };

        let token_id: Address = Self::get(&env, &DataKey::Token)?;
        let token_client = token::Client::new(&env, &token_id);
        let contract_balance = token_client.balance(&env.current_contract_address());

        let escrow = Self::get_assertion_escrow(&env, id, &assertion);

        let payout = assertion
            .bond
            .checked_mul(2)
            .ok_or(Error::TokenTransferMismatch)?
            .min(escrow)
            .min(contract_balance);

        let winner = if winner_is_asserter {
            assertion.asserter.clone()
        } else {
            assertion
                .disputer
                .clone()
                .expect("a Disputed assertion always has a disputer set by dispute()")
        };
        let final_outcome = if winner_is_asserter {
            assertion.outcome
        } else {
            !assertion.outcome
        };

        // State is written before the external token transfer below so that
        // a reentrant call from a non-standard token sees this assertion as
        // already resolved (and this resolver as already voted), rather than
        // still open for further votes.
        assertion.status = Status::Resolved;
        assertion.final_outcome = Some(final_outcome);
        Self::set_assertion(&env, id, &assertion);

        token_client.transfer(&env.current_contract_address(), &winner, &payout);
        Resolved {
            id,
            outcome: final_outcome,
        }
        .publish(&env);

        Ok(Some(final_outcome))
    }

    pub fn get_assertion_state(env: Env, id: u64) -> Result<Assertion, Error> {
        Self::get_assertion(&env, id)
    }

    /// Reads a question and its answer in one call. `answer` is `Some` only once
    /// the assertion is final.
    ///
    /// Fails with `AssertionNotFound` for an unknown id, and with
    /// `ClaimNotFound` for an assertion posted without a question.
    pub fn get_answer(env: Env, id: u64) -> Result<Answer, Error> {
        let assertion = Self::get_assertion(&env, id)?;
        let claim: Claim = env
            .storage()
            .persistent()
            .get(&DataKey::Claim(id))
            .ok_or(Error::ClaimNotFound)?;
        let window: u64 = Self::get(&env, &DataKey::ChallengeWindow)?;

        Ok(Answer {
            question: claim.question,
            source: claim.source,
            answer: assertion.final_outcome,
            status: assertion.status,
            asked_at: assertion.opened_at,
            challenge_ends_at: assertion.opened_at + window,
        })
    }

    fn get_assertion(env: &Env, id: u64) -> Result<Assertion, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Assertion(id))
            .ok_or(Error::AssertionNotFound)
    }

    /// Writes an assertion and extends its persistent storage TTL. Every
    /// write site uses this rather than a bare `.set()` so an assertion's
    /// ledger entry can't be archived out from under it while it's still
    /// `Pending` or `Disputed`.
    fn set_assertion(env: &Env, id: u64, assertion: &Assertion) {
        let key = DataKey::Assertion(id);
        env.storage().persistent().set(&key, assertion);
        env.storage().persistent().extend_ttl(
            &key,
            ASSERTION_LIFETIME_THRESHOLD,
            ASSERTION_BUMP_AMOUNT,
        );
        // The question has to stay readable for as long as its answer.
        let claim_key = DataKey::Claim(id);
        if env.storage().persistent().has(&claim_key) {
            env.storage().persistent().extend_ttl(
                &claim_key,
                ASSERTION_LIFETIME_THRESHOLD,
                ASSERTION_BUMP_AMOUNT,
            );
        }
    }

    fn get_assertion_escrow(env: &Env, id: u64, assertion: &Assertion) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::AssertionEscrow(id))
            .unwrap_or_else(|| {
                if assertion.status == Status::Disputed {
                    assertion.bond.checked_mul(2).unwrap_or(assertion.bond)
                } else {
                    assertion.bond
                }
            })
    }

    fn set_assertion_escrow(env: &Env, id: u64, amount: i128) {
        let key = DataKey::AssertionEscrow(id);
        env.storage().persistent().set(&key, &amount);
        env.storage().persistent().extend_ttl(
            &key,
            ASSERTION_LIFETIME_THRESHOLD,
            ASSERTION_BUMP_AMOUNT,
        );
    }

    /// Renews instance storage TTL. Called from every state-changing
    /// entrypoint besides `initialize` (which already extends TTL on the
    /// same write that creates the instance entries), mirroring how
    /// `set_assertion` renews the persistent side on every write. Without
    /// this, instance storage (admin, token, resolvers, paused flag) would
    /// only ever be extended once, at `initialize`, and would become
    /// eligible for archival once `INSTANCE_BUMP_AMOUNT` elapses.
    fn touch_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(
        env: &Env,
        key: &DataKey,
    ) -> Result<T, Error> {
        env.storage()
            .instance()
            .get(key)
            .ok_or(Error::NotInitialized)
    }

    /// The number of matching votes needed for a strict majority of `n`, i.e.
    /// `(n / 2) + 1`. Shared by `resolve`, `vote_rotation`, and
    /// `cancel_rotation`'s deadlock guard, which all decide against this same
    /// threshold and are exactly what `proptest_vote_counting` exercises.
    fn majority_threshold(n: u32) -> u32 {
        (n / 2) + 1
    }

    /// Rejects a resolver committee containing duplicate addresses.
    ///
    /// Called from `initialize` and `update_resolvers` to preserve the
    /// invariant documented on `initialize` (odd length → a simple majority
    /// can never tie): a committee like `[A, A, B]` passes the odd-length
    /// check while being an effective electorate of two, silently breaking
    /// that guarantee. Duplicates also make the majority denominator
    /// unreachable for cases like `[A, A, A, B, C]` (majority 3, only 3
    /// distinct voters), which would strand both bonds.
    ///
    /// O(n²) pairwise scan, bounded by `MAX_RESOLVERS` (21) → at most ~210
    /// comparisons, well within budget and cheaper than pulling a hashing
    /// dependency into `no_std`.
    fn assert_unique_resolvers(resolvers: &Vec<Address>) -> Result<(), Error> {
        let len = resolvers.len();
        for i in 0..len {
            let a = resolvers
                .get(i)
                .expect("i is bounded by resolvers.len() in the loop range above");
            for j in (i + 1)..len {
                if a == resolvers
                    .get(j)
                    .expect("j is bounded by resolvers.len() in the loop range above")
                {
                    return Err(Error::DuplicateResolvers);
                }
            }
        }
        Ok(())
    }
}

mod test;
