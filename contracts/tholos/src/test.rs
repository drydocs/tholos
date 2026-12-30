#![cfg(test)]

use super::*;
use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger, MockAuth, MockAuthInvoke};
use soroban_sdk::{Event as _, IntoVal};

const DEFAULT_BOND: i128 = 100;
const DEFAULT_WINDOW: u64 = 3600;
const DEFAULT_MINT: i128 = 1_000;

/// A registered but uninitialized token and resolver committee, for the
/// handful of tests that need to call `initialize` themselves (to test bad
/// init parameters, or that it can't be called twice).
fn setup(env: &Env) -> (Address, Vec<Address>) {
    let token_admin = Address::generate(env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let resolvers = Vec::from_array(
        env,
        [
            Address::generate(env),
            Address::generate(env),
            Address::generate(env),
        ],
    );
    (token_id, resolvers)
}

/// A ready-to-use, already-initialized Tholos instance with a 3-member
/// resolver committee and its backing token (bond 100, window 3600), used by
/// most tests. Tests that need an *uninitialized* contract, or non-default
/// init parameters, use `setup` directly instead.
struct Fixture {
    env: Env,
    client: TholosClient<'static>,
    token: token::Client<'static>,
    token_id: Address,
    resolvers: Vec<Address>,
}

impl Fixture {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();

        let (token_id, resolvers) = setup(&env);
        let token = token::Client::new(&env, &token_id);

        let admin = Address::generate(&env);
        let contract_id = env.register(Tholos, (admin.clone(),));
        let client = TholosClient::new(&env, &contract_id);

        client.initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);

        Fixture {
            env,
            client,
            token,
            token_id,
            resolvers,
        }
    }

    fn generate(&self) -> Address {
        Address::generate(&self.env)
    }

    /// Generates a fresh address and mints it the default test balance.
    fn funded_address(&self) -> Address {
        let addr = self.generate();
        self.mint(&addr, DEFAULT_MINT);
        addr
    }

    fn mint(&self, addr: &Address, amount: i128) {
        token::StellarAssetClient::new(&self.env, &self.token_id).mint(addr, &amount);
    }

    fn advance_past_window(&self) {
        self.env
            .ledger()
            .with_mut(|l| l.timestamp += DEFAULT_WINDOW + 1);
    }
}

#[test]
fn test_uncontested_assertion_finalizes() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let caller = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);
    assert_eq!(f.token.balance(&asserter), 900);
    assert_eq!(f.client.get_assertion_state(&id).final_outcome, None);

    f.advance_past_window();

    // Zero reward bps (the default): full bond back to asserter, caller gets
    // nothing. Auth is still required unconditionally so the recorded
    // finalizer is always a verified address.
    let outcome = f.client.finalize(&caller, &id);
    assert!(outcome);
    assert_eq!(f.client.get_assertion_state(&id).final_outcome, Some(true));
    assert_eq!(f.token.balance(&asserter), 1_000);
    assert_eq!(f.token.balance(&caller), 0);

    // Finalizer is always recorded now — caller required auth unconditionally.
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.finalizer, Some(caller));
}

#[test]
fn test_assertion_storage_ttl_is_extended_on_every_write() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let ttl_of = |id: u64| {
        f.env.as_contract(&f.client.address, || {
            f.env
                .storage()
                .persistent()
                .get_ttl(&DataKey::Assertion(id))
        })
    };

    let id = f.client.assert_outcome(&asserter, &true);
    assert_eq!(ttl_of(id), ASSERTION_BUMP_AMOUNT);

    // Advance close to expiry, then confirm disputing (a write) bumps the
    // TTL back up rather than leaving the entry to lapse.
    f.env
        .ledger()
        .with_mut(|l| l.sequence_number += ASSERTION_BUMP_AMOUNT - 10);
    f.client.dispute(&disputer, &id);
    assert_eq!(ttl_of(id), ASSERTION_BUMP_AMOUNT);
}

#[test]
fn test_instance_storage_ttl_is_extended_by_state_changing_calls() {
    let f = Fixture::new();
    let asserter = f.funded_address();

    let instance_ttl = || {
        f.env
            .as_contract(&f.client.address, || f.env.storage().instance().get_ttl())
    };

    assert_eq!(instance_ttl(), INSTANCE_BUMP_AMOUNT);

    // Advance close to expiry, then confirm a plain state-changing call
    // (not initialize) bumps the TTL back up rather than leaving the
    // instance entry to lapse.
    f.env
        .ledger()
        .with_mut(|l| l.sequence_number += INSTANCE_BUMP_AMOUNT - 10);
    f.client.assert_outcome(&asserter, &true);
    assert_eq!(instance_ttl(), INSTANCE_BUMP_AMOUNT);
}

#[test]
fn test_disputed_assertion_pays_winner() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);
    assert_eq!(f.token.balance(&asserter), 900);
    assert_eq!(f.token.balance(&disputer), 900);

    f.client.resolve(&f.resolvers.get(0).unwrap(), &id, &false);
    f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &false);

    assert_eq!(f.client.get_assertion_state(&id).final_outcome, Some(false));
    assert_eq!(f.token.balance(&disputer), 1_100);
    assert_eq!(f.token.balance(&asserter), 900);
}

#[test]
fn test_resolve_records_asserted_outcome_when_asserter_wins() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &false);
    f.client.dispute(&disputer, &id);
    f.client.resolve(&f.resolvers.get(0).unwrap(), &id, &true);
    let outcome = f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &true);

    assert_eq!(outcome, Some(false));
    assert_eq!(f.client.get_assertion_state(&id).final_outcome, Some(false));
}

#[test]
fn test_cannot_initialize_with_even_resolver_count() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let even_resolvers = Vec::from_array(&env, [Address::generate(&env), Address::generate(&env)]);

    let result = client.try_initialize(
        &token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &even_resolvers,
        &0u32,
    );
    assert!(result.is_err());
}

#[test]
fn test_cannot_initialize_with_too_many_resolvers() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    // +2, not +1: must stay odd (MAX_RESOLVERS is odd) so this isolates the
    // TooManyResolvers check rather than tripping InvalidResolverCount first.
    let mut too_many = Vec::new(&env);
    for _ in 0..(MAX_RESOLVERS + 2) {
        too_many.push_back(Address::generate(&env));
    }

    let result = client.try_initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &too_many, &0u32);
    assert_eq!(result, Err(Ok(Error::TooManyResolvers)));
}

#[test]
fn test_cannot_initialize_with_zero_bond_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(&token_id, &0, &DEFAULT_WINDOW, &resolvers, &0u32);
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_cannot_initialize_with_negative_bond_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(&token_id, &-1, &DEFAULT_WINDOW, &resolvers, &0u32);
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_cannot_initialize_with_bond_amount_above_max() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(
        &token_id,
        &(MAX_BOND_AMOUNT + 1),
        &DEFAULT_WINDOW,
        &resolvers,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_can_initialize_with_bond_amount_exactly_at_max() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(
        &token_id,
        &MAX_BOND_AMOUNT,
        &DEFAULT_WINDOW,
        &resolvers,
        &0u32,
    );
    assert_eq!(result, Ok(Ok(())));
}

/// A third boundary-check variant on top of
/// `test_cannot_initialize_with_bond_amount_above_max`: rejecting
/// `MAX_BOND_AMOUNT + 1` doesn't just return the right error, it also
/// leaves the contract's storage untouched (still uninitialized), so no
/// partial state survives a rejected `initialize` call. This does not
/// exercise `assert_outcome`, `dispute`, `resolve`, or `finalize` — for
/// confirmation that the guard actually prevents the overflows it exists to
/// stop, see `test_bond_amount_overflow_blocked_before_dispute_balance_accumulation`
/// (dispute-balance-sum) and
/// `test_finalize_reward_multiply_does_not_overflow_at_max_bond_and_max_reward_bps`
/// (finalize reward-multiply).
#[test]
fn test_rejecting_overflow_prone_bond_amount_leaves_contract_uninitialized() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let overflowing_bond = MAX_BOND_AMOUNT + 1;
    let result = client.try_initialize(
        &token_id,
        &overflowing_bond,
        &DEFAULT_WINDOW,
        &resolvers,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));

    // Nothing was persisted: initialize can still succeed (AlreadyInitialized
    // was never set). set_paused can't prove this anymore, since it's gated
    // on DataKey::Admin alone, which __constructor already set (#158).
    assert_eq!(
        client.try_initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32),
        Ok(Ok(()))
    );
}

/// Confirmed by direct experiment (temporarily reverting `initialize`'s
/// `MAX_BOND_AMOUNT` check and driving a real `assert_outcome` -> `dispute`
/// -> `resolve` sequence with `overflowing_bond`): the panic this bound
/// exists to prevent does not happen in `resolve`'s
/// `assertion.bond * 2`. It happens one step earlier, inside `dispute`,
/// when the SAC token's `receive_balance` sums the asserter's and
/// disputer's bonds and that sum exceeds `i128::MAX` — `HostError:
/// Error(Contract, #12)`, "balance overflow in receive_balance". `resolve`
/// is never reached; the assertion never leaves the disputed state.
///
/// This test proves `initialize`'s guard closes the door before any of
/// that can happen: the overflow-prone `bond_amount` is rejected up
/// front, so no `assert_outcome`, `dispute`, or `resolve` call referencing
/// it can ever run.
#[test]
fn test_bond_amount_overflow_blocked_before_dispute_balance_accumulation() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    // One more than the configured limit. `MAX_BOND_AMOUNT` is now sized by
    // the tighter of two constraints (see its doc comment in lib.rs), but
    // this test's concern is specifically the dispute-balance-sum one: even
    // at the old, looser `i128::MAX / 2` bound this value's doubling --  via
    // the asserter's and disputer's bonds both landing in the contract's
    // token balance across assert_outcome and dispute -- would overflow
    // i128.
    let overflowing_bond = MAX_BOND_AMOUNT + 1;
    let result = client.try_initialize(
        &token_id,
        &overflowing_bond,
        &DEFAULT_WINDOW,
        &resolvers,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));

    // Nothing was persisted: initialize can still succeed (AlreadyInitialized
    // was never set), so assert_outcome -- which would fund the first half
    // of the overflowing sum -- was never reachable either. set_paused can't
    // prove this anymore, since it's gated on DataKey::Admin alone, which
    // __constructor already set (#158).
    assert_eq!(
        client.try_initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32),
        Ok(Ok(()))
    );
}

/// Regression test for the finalize reward-multiply overflow found when
/// this branch's `MAX_BOND_AMOUNT` bound (`i128::MAX / 2`, sized only for
/// the dispute-balance-sum constraint) was merged alongside
/// `finalize_reward_bps` (which multiplies `assertion.bond` by `reward_bps`
/// before dividing by `10_000`). `i128::MAX / 2` was the pre-fix
/// `MAX_BOND_AMOUNT` and was accepted on its own (see the now-updated
/// `test_can_initialize_with_bond_amount_exactly_at_max`), but combined with
/// a nonzero `finalize_reward_bps` it overflows the reward multiply well
/// before `finalize` gets to divide. It must be rejected now that
/// `MAX_BOND_AMOUNT` accounts for both constraints.
#[test]
fn test_cannot_initialize_with_bond_amount_safe_under_old_bound_but_unsafe_for_reward_multiply() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let old_bound_bond_amount = i128::MAX / 2;
    let result = client.try_initialize(
        &token_id,
        &old_bound_bond_amount,
        &DEFAULT_WINDOW,
        &resolvers,
        &MAX_FINALIZE_REWARD_BPS,
    );
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_cannot_initialize_with_zero_challenge_window() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(&token_id, &DEFAULT_BOND, &0, &resolvers, &0u32);
    assert_eq!(result, Err(Ok(Error::InvalidChallengeWindow)));
}

#[test]
fn test_cannot_initialize_with_challenge_window_too_large() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(
        &token_id,
        &DEFAULT_BOND,
        &(MAX_CHALLENGE_WINDOW_SECS + 1),
        &resolvers,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::InvalidChallengeWindow)));
}

/// #158: `initialize` used to take `admin` as a caller-supplied parameter
/// and only check *that* address's signature, so whoever's `initialize`
/// call landed first, not necessarily the party who paid to deploy, became
/// the permanent admin. Admin is now pinned by `__constructor`, atomically
/// with contract creation, and `initialize` no longer accepts an `admin`
/// parameter at all: it authenticates against whatever `__constructor`
/// already fixed. This test mocks auth for an `attacker` distinct from the
/// real constructor-time admin and confirms `initialize` still can't go
/// through, because the admin it checks was never up to the caller to name.
#[test]
#[should_panic]
fn test_initialize_rejects_caller_other_than_constructor_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let real_admin = Address::generate(&env);
    let attacker = Address::generate(&env);
    let (token_id, resolvers) = setup(&env);

    let contract_id = env.register(Tholos, (real_admin,));
    let client = TholosClient::new(&env, &contract_id);

    // Narrow auth mocking to only `attacker`'s signature for this specific
    // `initialize` invocation (replacing the blanket `mock_all_auths` used
    // to get the contract constructed above). `initialize` reads its admin
    // from storage, `real_admin`, fixed by `__constructor`, and that
    // address has no authorization on record here, so its
    // `require_auth()` must reject the call regardless of who's calling.
    client
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "initialize",
                args: (&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);
}

#[test]
fn test_cannot_initialize_twice() {
    let f = Fixture::new();

    let result = f.client.try_initialize(
        &f.token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &f.resolvers,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn test_cannot_finalize_before_window_closes() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let caller = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);

    let result = f.client.try_finalize(&caller, &id);
    assert_eq!(result, Err(Ok(Error::ChallengeWindowOpen)));
}

#[test]
fn test_cannot_dispute_after_window_closes() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.advance_past_window();

    let result = f.client.try_dispute(&disputer, &id);
    assert_eq!(result, Err(Ok(Error::ChallengeWindowClosed)));
}

#[test]
fn test_cannot_dispute_an_already_disputed_assertion() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();
    let second_disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let result = f.client.try_dispute(&second_disputer, &id);
    assert_eq!(result, Err(Ok(Error::NotPending)));
}

#[test]
fn test_asserter_cannot_dispute_own_assertion() {
    // An asserter disputing their own assertion would consume the one dispute
    // slot while facing no economic risk (they receive both bonds back
    // regardless of the resolver vote), nullifying the bond-forfeiture
    // deterrent. The fix adds `Error::SelfDispute = 22` and rejects the call
    // before any state is mutated or any bond is transferred.
    let f = Fixture::new();
    let asserter = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    let asserter_balance_after_assert = f.token.balance(&asserter);

    let result = f.client.try_dispute(&asserter, &id);

    // Must return SelfDispute and leave the assertion untouched.
    assert_eq!(result, Err(Ok(Error::SelfDispute)));
    assert_eq!(
        f.client.get_assertion_state(&id).status,
        Status::Pending,
        "assertion must still be Pending after a rejected self-dispute"
    );
    assert_eq!(
        f.client.get_assertion_state(&id).disputer,
        None,
        "disputer must remain None after a rejected self-dispute"
    );
    // No second bond transfer must have occurred.
    assert_eq!(
        f.token.balance(&asserter),
        asserter_balance_after_assert,
        "asserter balance must be unchanged after a rejected self-dispute"
    );
}

#[test]
fn test_resolver_cannot_vote_as_asserter() {
    let f = Fixture::new();
    let asserter = f.resolvers.get(0).unwrap();
    f.mint(&asserter, DEFAULT_MINT);
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let result = f.client.try_resolve(&asserter, &id, &true);
    assert_eq!(result, Err(Ok(Error::SelfVote)));
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.status, Status::Disputed);
    assert_eq!(state.voted.len(), 0);
    assert_eq!(state.votes_for_outcome, 0);
    assert_eq!(state.votes_against_outcome, 0);
}

#[test]
fn test_resolver_cannot_vote_as_disputer() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.resolvers.get(0).unwrap();
    f.mint(&disputer, DEFAULT_MINT);

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let result = f.client.try_resolve(&disputer, &id, &false);
    assert_eq!(result, Err(Ok(Error::SelfVote)));
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.status, Status::Disputed);
    assert_eq!(state.voted.len(), 0);
    assert_eq!(state.votes_for_outcome, 0);
    assert_eq!(state.votes_against_outcome, 0);
}

#[test]
fn test_neutral_resolver_can_still_vote() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let resolver = f.resolvers.get(0).unwrap();
    let outcome = f.client.resolve(&resolver, &id, &true);
    assert_eq!(outcome, None);
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.status, Status::Disputed);
    assert_eq!(state.voted.len(), 1);
    assert_eq!(state.votes_for_outcome, 1);
}

#[test]
fn test_size_one_conflicted_committee_cannot_resolve_when_stall_timeout_is_unset() {
    // Documented trade-off, not a committee-size change: initialize still
    // accepts a size-1 committee. If that sole resolver is later the
    // asserter, SelfVote blocks the only possible vote, an outsider is
    // NotAResolver, and reclaim_stalled_dispute is disabled at stall
    // timeout 0 (the default). The dispute stays Disputed with both bonds
    // frozen.
    let env = Env::default();
    env.mock_all_auths();

    let token_admin = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let token = token::Client::new(&env, &token_id);

    let sole = Address::generate(&env);
    let resolvers = Vec::from_array(&env, [sole.clone()]);

    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);
    client.initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);

    token::StellarAssetClient::new(&env, &token_id).mint(&sole, &DEFAULT_MINT);
    let disputer = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token_id).mint(&disputer, &DEFAULT_MINT);

    let id = client.assert_outcome(&sole, &true);
    client.dispute(&disputer, &id);

    assert_eq!(
        client.try_resolve(&sole, &id, &true),
        Err(Ok(Error::SelfVote))
    );
    let outsider = Address::generate(&env);
    assert_eq!(
        client.try_resolve(&outsider, &id, &true),
        Err(Ok(Error::NotAResolver))
    );

    let state = client.get_assertion_state(&id);
    assert_eq!(state.status, Status::Disputed);
    assert_eq!(state.voted.len(), 0);
    assert_eq!(state.votes_for_outcome, 0);
    assert_eq!(state.votes_against_outcome, 0);
    assert_eq!(token.balance(&client.address), 2 * DEFAULT_BOND);

    env.ledger().with_mut(|l| l.timestamp += 30 * 24 * 3600);
    let trigger = Address::generate(&env);
    assert_eq!(
        client.try_reclaim_stalled_dispute(&trigger, &id),
        Err(Ok(Error::StallTimeoutNotConfigured))
    );
    assert_eq!(
        client.get_assertion_state(&id).status,
        Status::Disputed,
        "bonds remain frozen: no majority is reachable and reclaim is disabled"
    );
    assert_eq!(token.balance(&client.address), 2 * DEFAULT_BOND);
}

#[test]
fn test_size_three_both_parties_on_committee_cannot_reach_majority_when_stall_timeout_is_unset() {
    // Same freeze on a larger odd committee: both parties on a size-3
    // snapshot leave one disinterested resolver, below majority (2). Their
    // vote records but never finalizes, and reclaim is still off at timeout 0.
    let f = Fixture::new();
    let asserter = f.resolvers.get(0).unwrap();
    let disputer = f.resolvers.get(1).unwrap();
    let remaining = f.resolvers.get(2).unwrap();
    f.mint(&asserter, DEFAULT_MINT);
    f.mint(&disputer, DEFAULT_MINT);

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    assert_eq!(
        f.client.try_resolve(&asserter, &id, &true),
        Err(Ok(Error::SelfVote))
    );
    assert_eq!(
        f.client.try_resolve(&disputer, &id, &false),
        Err(Ok(Error::SelfVote))
    );

    let outcome = f.client.resolve(&remaining, &id, &true);
    assert_eq!(outcome, None);
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.status, Status::Disputed);
    assert_eq!(state.voted.len(), 1);
    assert_eq!(state.votes_for_outcome, 1);

    f.env.ledger().with_mut(|l| l.timestamp += 30 * 24 * 3600);
    let trigger = f.generate();
    assert_eq!(
        f.client.try_reclaim_stalled_dispute(&trigger, &id),
        Err(Ok(Error::StallTimeoutNotConfigured))
    );
    assert_eq!(f.client.get_assertion_state(&id).status, Status::Disputed);
}

#[test]
fn test_non_resolver_cannot_vote() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();
    let outsider = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let result = f.client.try_resolve(&outsider, &id, &true);
    assert_eq!(result, Err(Ok(Error::NotAResolver)));
}

#[test]
fn test_resolver_cannot_vote_twice() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let resolver = f.resolvers.get(0).unwrap();
    f.client.resolve(&resolver, &id, &true);

    let result = f.client.try_resolve(&resolver, &id, &true);
    assert_eq!(result, Err(Ok(Error::AlreadyVoted)));
}

#[test]
fn test_cannot_resolve_a_non_disputed_assertion() {
    let f = Fixture::new();
    let asserter = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);

    let result = f
        .client
        .try_resolve(&f.resolvers.get(0).unwrap(), &id, &true);
    assert_eq!(result, Err(Ok(Error::NotDisputed)));
}

#[test]
fn test_split_resolver_vote_does_not_finalize() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let outcome = f.client.resolve(&f.resolvers.get(0).unwrap(), &id, &true);
    assert_eq!(outcome, None);
    assert_eq!(f.token.balance(&asserter), 900);
    assert_eq!(f.token.balance(&disputer), 900);
}

#[test]
fn test_admin_can_update_resolvers() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let new_resolvers = Vec::from_array(&f.env, [f.generate(), f.generate(), f.generate()]);
    f.client.update_resolvers(&new_resolvers);

    // The old committee can no longer vote.
    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);
    let result = f
        .client
        .try_resolve(&f.resolvers.get(0).unwrap(), &id, &true);
    assert_eq!(result, Err(Ok(Error::NotAResolver)));

    // The new committee can.
    f.client
        .resolve(&new_resolvers.get(0).unwrap(), &id, &false);
    f.client
        .resolve(&new_resolvers.get(1).unwrap(), &id, &false);
    assert_eq!(f.token.balance(&disputer), 1_100);
}

#[test]
fn test_admin_rotation_updates_authority() {
    let env = Env::default();
    // Covers __constructor's admin.require_auth() below; every subsequent
    // call narrows auth again with its own env.mock_auths(...), so this
    // blanket grant only ever matters for construction itself.
    env.mock_all_auths();
    let (token_id, resolvers) = setup(&env);
    let old_admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (old_admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);
    let new_admin = Address::generate(&env);
    let arbitrary = Address::generate(&env);

    env.mock_auths(&[MockAuth {
        address: &old_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "initialize",
            args: (
                token_id.clone(),
                DEFAULT_BOND,
                DEFAULT_WINDOW,
                resolvers.clone(),
                0u32,
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);

    // An arbitrary address cannot authorize a rotation: propose_admin always
    // requires the admin currently stored by the contract.
    env.mock_auths(&[MockAuth {
        address: &arbitrary,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "propose_admin",
            args: (new_admin.clone(),).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_propose_admin(&new_admin).is_err());

    env.mock_auths(&[MockAuth {
        address: &old_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "propose_admin",
            args: (new_admin.clone(),).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.propose_admin(&new_admin);

    // The old admin cannot complete the proposal because the new admin must
    // explicitly authorize acceptance.
    env.mock_auths(&[MockAuth {
        address: &old_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "accept_admin",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_accept_admin().is_err());

    env.mock_auths(&[MockAuth {
        address: &new_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "accept_admin",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.accept_admin();

    // After acceptance the previous admin can no longer use an admin-only
    // entrypoint, while the new admin can.
    env.mock_auths(&[MockAuth {
        address: &old_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_paused",
            args: (true,).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_set_paused(&true).is_err());

    env.mock_auths(&[MockAuth {
        address: &new_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_paused",
            args: (true,).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_paused(&true);
}

#[test]
fn test_resolvers_updated_mid_dispute_do_not_affect_it() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    // The dispute is opened, snapshotting the original committee, before the
    // committee changes.
    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    let new_resolvers = Vec::from_array(&f.env, [f.generate(), f.generate(), f.generate()]);
    f.client.update_resolvers(&new_resolvers);

    // A member of the new (current) committee cannot vote on this dispute:
    // it was snapshotted to the old committee before they joined.
    assert_eq!(
        f.client
            .try_resolve(&new_resolvers.get(0).unwrap(), &id, &true),
        Err(Ok(Error::NotAResolver))
    );

    // The original committee, though no longer the live committee, can
    // still decide this dispute, since it was snapshotted at dispute time.
    f.client.resolve(&f.resolvers.get(0).unwrap(), &id, &false);
    f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &false);
    assert_eq!(f.token.balance(&disputer), 1_100);
}
// ---------------------------------------------------------------------------
// set_bond_amount tests
// ---------------------------------------------------------------------------

/// Covers both the happy path and the regression the issue calls for: a bond
/// change never retroactively affects an assertion opened before it.
#[test]
fn test_admin_can_set_bond_amount_and_it_only_affects_future_assertions() {
    let f = Fixture::new();
    let asserter_a = f.funded_address();
    let caller = f.generate();

    // Assertion A opens under the original bond (100).
    let id_a = f.client.assert_outcome(&asserter_a, &true);
    assert_eq!(f.client.get_assertion_state(&id_a).bond, DEFAULT_BOND);

    f.client.set_bond_amount(&200);

    // Assertion B, opened after the change, uses the new bond.
    let asserter_b = f.funded_address(); // funded with 1_000, plenty for 200
    let id_b = f.client.assert_outcome(&asserter_b, &true);
    assert_eq!(f.client.get_assertion_state(&id_b).bond, 200);

    // Assertion A is untouched: still pinned at 100, and its payout reflects
    // that, not the live (now 200) bond amount.
    assert_eq!(f.client.get_assertion_state(&id_a).bond, DEFAULT_BOND);
    f.advance_past_window();
    f.client.finalize(&caller, &id_a);
    assert_eq!(f.token.balance(&asserter_a), 1_000); // 900 + 100, not + 200
}

#[test]
fn test_set_bond_amount_requires_admin_auth() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);
    client.initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);

    client.set_bond_amount(&200);

    // env.auths() returns every require_auth invocation from the last call;
    // the admin's must appear, proving set_bond_amount is admin-gated.
    let auths = env.auths();
    let admin_was_authed = auths.iter().any(|(addr, _)| *addr == admin);
    assert!(
        admin_was_authed,
        "admin's require_auth was not invoked during set_bond_amount"
    );
}

#[test]
fn test_cannot_set_bond_amount_to_zero() {
    let f = Fixture::new();
    let result = f.client.try_set_bond_amount(&0);
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_cannot_set_bond_amount_negative() {
    let f = Fixture::new();
    let result = f.client.try_set_bond_amount(&-1);
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_cannot_set_bond_amount_above_max() {
    let f = Fixture::new();
    let result = f.client.try_set_bond_amount(&(MAX_BOND_AMOUNT + 1));
    assert_eq!(result, Err(Ok(Error::InvalidBondAmount)));
}

#[test]
fn test_can_set_bond_amount_exactly_at_max() {
    let f = Fixture::new();
    let result = f.client.try_set_bond_amount(&MAX_BOND_AMOUNT);
    assert_eq!(result, Ok(Ok(())));
}

#[test]
fn test_can_set_bond_amount_before_initialization() {
    // set_bond_amount only ever checks that DataKey::Admin exists, and
    // __constructor now sets that atomically with deployment (#158), so
    // there's no longer a window where a live contract has no admin. This
    // call succeeds before initialize is ever called, same as v2's
    // set_admin under the equivalent fix (#154).
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_set_bond_amount(&DEFAULT_BOND);
    assert_eq!(result, Ok(Ok(())));
}

#[test]
fn test_paused_blocks_assert_dispute_and_finalize() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();

    let pending_id = f.client.assert_outcome(&asserter, &true);

    f.client.set_paused(&true);

    assert_eq!(
        f.client.try_assert_outcome(&asserter, &true),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.client.try_dispute(&disputer, &pending_id),
        Err(Ok(Error::Paused))
    );

    // A pending assertion may have had no real opportunity to be disputed
    // during a challenge window that overlapped a pause (dispute is also
    // blocked above), so it must not finalize uncontested while still paused.
    f.advance_past_window();
    assert_eq!(
        f.client.try_finalize(&asserter, &pending_id),
        Err(Ok(Error::Paused))
    );

    f.client.set_paused(&false);
    let outcome = f.client.finalize(&asserter, &pending_id);
    assert!(outcome);
    assert_eq!(f.token.balance(&asserter), 1_000);

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);
    assert_eq!(
        f.client
            .try_resolve(&f.resolvers.get(0).unwrap(), &id, &true),
        Ok(Ok(None))
    );
}

#[test]
fn test_can_pause_before_initialization() {
    // set_paused only ever checks that DataKey::Admin exists, and
    // __constructor now sets that atomically with deployment (#158), so
    // there's no longer a window where a live contract has no admin.
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);

    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    assert_eq!(client.try_set_paused(&true), Ok(Ok(())));
}

#[test]
fn test_cannot_update_resolvers_to_even_count() {
    let f = Fixture::new();

    let even_resolvers = Vec::from_array(&f.env, [f.generate(), f.generate()]);
    let result = f.client.try_update_resolvers(&even_resolvers);
    assert_eq!(result, Err(Ok(Error::InvalidResolverCount)));
}

#[test]
fn test_cannot_update_resolvers_to_too_many() {
    let f = Fixture::new();

    let mut too_many = Vec::new(&f.env);
    for _ in 0..(MAX_RESOLVERS + 2) {
        too_many.push_back(f.generate());
    }

    let result = f.client.try_update_resolvers(&too_many);
    assert_eq!(result, Err(Ok(Error::TooManyResolvers)));
}

#[test]
fn test_can_update_resolvers_before_initialization() {
    // update_resolvers only ever checks that DataKey::Admin exists, and
    // __constructor now sets that atomically with deployment (#158), so
    // there's no longer a window where a live contract has no admin.
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);

    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let resolvers = Vec::from_array(
        &env,
        [
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
        ],
    );
    let result = client.try_update_resolvers(&resolvers);
    assert_eq!(result, Ok(Ok(())));
}

#[test]
fn test_cannot_initialize_with_duplicate_resolvers() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    // The same address twice, plus a third: odd length and within
    // MAX_RESOLVERS, so this isolates the duplicate check.
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    let duplicated = Vec::from_array(&env, [a.clone(), a.clone(), b]);

    let result = client.try_initialize(
        &token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &duplicated,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::DuplicateResolvers)));
}

#[test]
fn test_initialize_accepts_distinct_committee() {
    // Sanity check that the duplicate rejection doesn't reject the happy path:
    // a fully distinct committee still initializes successfully.
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result =
        client.try_initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);
    assert_eq!(result, Ok(Ok(())));
}

#[test]
fn test_initialize_rejects_duplicate_at_end_of_vector() {
    // A duplicate at the very end of an otherwise-distinct, odd-length,
    // within-bounds committee, to prove the inner scan runs to the end.
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let d = Address::generate(&env);
    let resolvers = Vec::from_array(
        &env,
        [
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
            d.clone(),
            d.clone(),
        ],
    );

    let result =
        client.try_initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);
    assert_eq!(result, Err(Ok(Error::DuplicateResolvers)));
}

#[test]
fn test_initialize_reports_invalid_count_before_duplicates() {
    // `[A, A]` is both even-length and duplicate-heavy. The even-length check
    // runs first, so InvalidResolverCount is reported, not DuplicateResolvers.
    // Documents the precedence of the cheaper check over the O(n²) scan.
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let a = Address::generate(&env);
    let even_and_duplicated = Vec::from_array(&env, [a.clone(), a.clone()]);

    let result = client.try_initialize(
        &token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &even_and_duplicated,
        &0u32,
    );
    assert_eq!(result, Err(Ok(Error::InvalidResolverCount)));
}

#[test]
fn test_cannot_update_resolvers_to_duplicates() {
    let f = Fixture::new();

    let a = f.generate();
    let d = f.generate();
    let duplicated = Vec::from_array(&f.env, [a.clone(), a.clone(), d]);

    let result = f.client.try_update_resolvers(&duplicated);
    assert_eq!(result, Err(Ok(Error::DuplicateResolvers)));

    // The rejected update must not have overwritten the stored committee: a
    // member of the original committee can still be looked up as a resolver.
    let asserter = f.funded_address();
    let disputer = f.funded_address();
    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);
    f.client.resolve(&f.resolvers.get(0).unwrap(), &id, &false);
    f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &false);
    assert_eq!(f.token.balance(&disputer), 1_100);
}

#[test]
fn test_operations_on_unknown_assertion_fail() {
    let f = Fixture::new();
    let disputer = f.generate();

    assert_eq!(
        f.client.try_dispute(&disputer, &42),
        Err(Ok(Error::AssertionNotFound))
    );
    assert_eq!(
        f.client.try_finalize(&disputer, &42),
        Err(Ok(Error::AssertionNotFound))
    );
    assert_eq!(
        f.client
            .try_resolve(&f.resolvers.get(0).unwrap(), &42, &true),
        Err(Ok(Error::AssertionNotFound))
    );
    assert_eq!(
        f.client.try_get_assertion_state(&42),
        Err(Ok(Error::AssertionNotFound))
    );
}

// ---------------------------------------------------------------------------
// Finalize reward tests
// ---------------------------------------------------------------------------

/// Helper: build a Tholos instance configured with the given reward bps.
fn fixture_with_reward(bps: u32) -> (Fixture, Address) {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let token = token::Client::new(&env, &token_id);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);
    client.initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &bps);
    let f = Fixture {
        env,
        client,
        token,
        token_id,
        resolvers,
    };
    let contract_addr = f.client.address.clone();
    (f, contract_addr)
}

#[test]
fn test_finalize_with_reward_pays_caller_and_asserter() {
    // 500 bps = 5 % of bond (100) = 5 tokens to caller; 95 back to asserter.
    let (f, _) = fixture_with_reward(500);
    let asserter = f.funded_address();
    let caller = f.generate(); // no tokens yet

    let id = f.client.assert_outcome(&asserter, &true);
    assert_eq!(f.token.balance(&asserter), 900); // bond deducted

    f.advance_past_window();
    let outcome = f.client.finalize(&caller, &id);

    assert!(outcome);
    assert_eq!(f.token.balance(&caller), 5); // 500 bps of 100
    assert_eq!(f.token.balance(&asserter), 995); // 900 + 95

    // State reflects finalizer.
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.finalizer, Some(caller));
    assert_eq!(state.status, Status::Resolved);
}

#[test]
fn test_finalize_zero_reward_full_bond_returned() {
    // Explicit zero bps: full bond back to asserter, caller gets nothing.
    // Auth is still required; the finalizer is recorded.
    let (f, _) = fixture_with_reward(0);
    let asserter = f.funded_address();
    let caller = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);
    f.advance_past_window();
    f.client.finalize(&caller, &id);

    assert_eq!(f.token.balance(&asserter), 1_000);
    // finalizer is now always recorded — caller must authorize unconditionally.
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.finalizer, Some(caller));
}

#[test]
fn test_finalize_max_reward_bps() {
    // 1000 bps = 10 % of bond (100) = 10 tokens to caller; 90 to asserter.
    let (f, _) = fixture_with_reward(MAX_FINALIZE_REWARD_BPS);
    let asserter = f.funded_address();
    let caller = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);
    f.advance_past_window();
    f.client.finalize(&caller, &id);

    assert_eq!(f.token.balance(&caller), 10);
    assert_eq!(f.token.balance(&asserter), 990);
}

/// The test that would have caught the finalize reward-multiply overflow
/// before this merge: `finalize` computes
/// `assertion.bond * (reward_bps as i128) / 10_000`, multiplying before it
/// divides. With `bond_amount` at `MAX_BOND_AMOUNT` and `reward_bps` at
/// `MAX_FINALIZE_REWARD_BPS`, that intermediate product must not overflow
/// `i128`. Unlike the dispute/resolve overflow this bound also guards
/// against, this path never touches `dispute` or `resolve` at all --
/// `assert_outcome` straight into `finalize` is enough to hit it.
#[test]
fn test_finalize_reward_multiply_does_not_overflow_at_max_bond_and_max_reward_bps() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let token = token::Client::new(&env, &token_id);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);
    client.initialize(
        &token_id,
        &MAX_BOND_AMOUNT,
        &DEFAULT_WINDOW,
        &resolvers,
        &MAX_FINALIZE_REWARD_BPS,
    );

    let asserter = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token_id).mint(&asserter, &MAX_BOND_AMOUNT);
    let caller = Address::generate(&env);

    let id = client.assert_outcome(&asserter, &true);
    env.ledger().with_mut(|l| l.timestamp += DEFAULT_WINDOW + 1);
    let outcome = client.finalize(&caller, &id);

    assert!(outcome);
    // 1000 bps of MAX_BOND_AMOUNT = MAX_BOND_AMOUNT / 10, computed without
    // overflowing the intermediate `bond * reward_bps` product.
    let expected_reward = MAX_BOND_AMOUNT / 10;
    assert_eq!(token.balance(&caller), expected_reward);
    assert_eq!(token.balance(&asserter), MAX_BOND_AMOUNT - expected_reward);
}

#[test]
fn test_cannot_initialize_with_reward_bps_over_max() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, resolvers) = setup(&env);
    let admin = Address::generate(&env);
    let contract_id = env.register(Tholos, (admin.clone(),));
    let client = TholosClient::new(&env, &contract_id);

    let result = client.try_initialize(
        &token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &resolvers,
        &(MAX_FINALIZE_REWARD_BPS + 1),
    );
    assert_eq!(result, Err(Ok(Error::InvalidFinalizeReward)));
}

#[test]
fn test_finalize_requires_auth_when_reward_bps_is_zero() {
    // The core fix for the flagged review comment: finalize requires
    // caller.require_auth() unconditionally, even when finalize_reward_bps is
    // 0 (no reward configured). Verify via env.auths() that the auth was
    // actually invoked for the caller's address.
    let (f, _) = fixture_with_reward(0);
    let asserter = f.funded_address();
    let caller = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);
    f.advance_past_window();
    f.client.finalize(&caller, &id);

    // env.auths() returns every require_auth invocation that occurred during
    // the last contract call. The caller's auth must appear in this list,
    // proving it was checked even with zero reward bps.
    let auths = f.env.auths();
    let caller_was_authed = auths.iter().any(|(addr, _)| *addr == caller);
    assert!(
        caller_was_authed,
        "caller's require_auth was not invoked during finalize with 0 bps"
    );

    // Confirm finalizer is recorded (not None) since auth was verified.
    let state = f.client.get_assertion_state(&id);
    assert_eq!(state.finalizer, Some(caller));
}

#[test]
fn test_finalize_with_reward_blocked_while_paused_then_succeeds_after_unpause() {
    // Finalize is blocked while paused, same as assert_outcome and dispute;
    // reward payout still works normally once unpaused.
    let (f, _) = fixture_with_reward(200); // 2 % = 2 tokens
    let asserter = f.funded_address();
    let caller = f.generate();

    let id = f.client.assert_outcome(&asserter, &true);
    f.client.set_paused(&true);
    f.advance_past_window();

    assert_eq!(f.client.try_finalize(&caller, &id), Err(Ok(Error::Paused)));

    f.client.set_paused(&false);
    let outcome = f.client.finalize(&caller, &id);
    assert!(outcome);
    assert_eq!(f.token.balance(&caller), 2);
    assert_eq!(f.token.balance(&asserter), 998);
}

// ---- Resolver self-rotation ----

#[test]
fn test_cannot_propose_rotation_by_non_resolver() {
    let f = Fixture::new();
    let outsider = f.generate();

    let result =
        f.client
            .try_propose_rotation(&outsider, &f.resolvers.get(0).unwrap(), &f.generate());
    assert_eq!(result, Err(Ok(Error::NotAResolver)));
}

#[test]
fn test_cannot_propose_rotation_for_non_member() {
    let f = Fixture::new();
    let outsider = f.generate();

    let result = f.client.try_propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &outsider, // not on the committee
        &f.generate(),
    );
    assert_eq!(result, Err(Ok(Error::ResolverNotInCommittee)));
}

#[test]
fn test_cannot_propose_rotation_with_duplicate_new() {
    let f = Fixture::new();

    let result = f.client.try_propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(1).unwrap(),
        &f.resolvers.get(2).unwrap(), // already on the committee
    );
    assert_eq!(result, Err(Ok(Error::RotationTargetAlreadyResolver)));
}

#[test]
fn test_rotation_in_progress_blocks_second_proposal() {
    let f = Fixture::new();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );

    let result = f.client.try_propose_rotation(
        &f.resolvers.get(1).unwrap(),
        &f.resolvers.get(1).unwrap(),
        &f.generate(),
    );
    assert_eq!(result, Err(Ok(Error::RotationInProgress)));
}

#[test]
fn test_rotation_requires_majority_then_executes() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();
    let new_resolver = f.generate();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(), // rotate R1 out
        &new_resolver,
    );

    // One yes of three: not yet a majority, proposal stays open.
    let r = f
        .client
        .try_vote_rotation(&f.resolvers.get(1).unwrap(), &true);
    assert_eq!(r, Ok(Ok(None)));

    // A second yes reaches the 2/3 majority and executes the rotation.
    let r = f
        .client
        .try_vote_rotation(&f.resolvers.get(2).unwrap(), &true);
    assert_eq!(r, Ok(Ok(Some(true))));

    // The rotated-out member can no longer vote on a fresh dispute...
    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);
    assert_eq!(
        f.client
            .try_resolve(&f.resolvers.get(0).unwrap(), &id, &true),
        Err(Ok(Error::NotAResolver))
    );

    // ...and the new member, with one holdover, can decide it.
    f.client.resolve(&new_resolver, &id, &false);
    f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &false);
    assert_eq!(f.token.balance(&disputer), 1_100);
}

#[test]
fn test_rotation_vote_still_open_emits_rotation_voted_event() {
    let f = Fixture::new();
    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );

    let voter = f.resolvers.get(1).unwrap();
    // One yes of three: not yet a majority (needs 2), proposal stays open.
    let r = f.client.try_vote_rotation(&voter, &true);
    assert_eq!(r, Ok(Ok(None)));

    let expected = RotationVoted {
        resolver: voter,
        approve: true,
        yes_count: 1,
        no_count: 0,
    }
    .to_xdr(&f.env, &f.client.address);
    assert_eq!(f.env.events().all().events(), &[expected][..]);
}

#[test]
fn test_rotation_vote_twice_fails() {
    let f = Fixture::new();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );

    let voter = f.resolvers.get(1).unwrap();
    f.client.vote_rotation(&voter, &true);

    let result = f.client.try_vote_rotation(&voter, &true);
    assert_eq!(result, Err(Ok(Error::AlreadyVoted)));
}

#[test]
fn test_non_resolver_cannot_vote_rotation() {
    let f = Fixture::new();
    let outsider = f.generate();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );

    let result = f.client.try_vote_rotation(&outsider, &true);
    assert_eq!(result, Err(Ok(Error::NotAResolver)));
}

#[test]
fn test_rotation_does_not_affect_in_flight_dispute() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();
    let new_resolver = f.generate();

    // Open a dispute, snapshotting the original committee, before rotating.
    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);

    // Self-rotate R1 -> new_resolver via the other two members.
    f.client.propose_rotation(
        &f.resolvers.get(1).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &new_resolver,
    );
    f.client.vote_rotation(&f.resolvers.get(1).unwrap(), &true);
    f.client.vote_rotation(&f.resolvers.get(2).unwrap(), &true);

    // The new member is NOT on this dispute's snapshot, so can't vote on it...
    assert_eq!(
        f.client.try_resolve(&new_resolver, &id, &true),
        Err(Ok(Error::NotAResolver))
    );

    // ...but R1, though rotated out of the live committee, is still on the
    // snapshot and can help decide this in-flight dispute.
    f.client.resolve(&f.resolvers.get(0).unwrap(), &id, &false);
    f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &false);
    assert_eq!(f.token.balance(&disputer), 1_100);
}

#[test]
fn test_admin_update_resolvers_cancels_open_rotation() {
    let f = Fixture::new();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );

    // Admin override supersedes the in-flight rotation: the proposal is cleared.
    let replacement = Vec::from_array(&f.env, [f.generate(), f.generate(), f.generate()]);
    f.client.update_resolvers(&replacement);

    // A fresh proposal is now allowed (the old one was cancelled, not still open).
    let r = f.client.try_propose_rotation(
        &replacement.get(0).unwrap(),
        &replacement.get(0).unwrap(),
        &f.generate(),
    );
    assert_eq!(r, Ok(Ok(())));
}

#[test]
fn test_proposer_can_cancel_rotation() {
    let f = Fixture::new();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );
    f.client.cancel_rotation(&f.resolvers.get(0).unwrap());

    // Proposal gone: a new one can be opened.
    let r = f.client.try_propose_rotation(
        &f.resolvers.get(1).unwrap(),
        &f.resolvers.get(1).unwrap(),
        &f.generate(),
    );
    assert_eq!(r, Ok(Ok(())));
}

#[test]
fn test_non_proposer_cannot_cancel_passable_rotation() {
    let f = Fixture::new();

    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );
    // One yes, no nos: 1 + 1 remaining = 2 = majority, so still passable.
    f.client.vote_rotation(&f.resolvers.get(1).unwrap(), &true);

    // A non-proposer may not cancel a still-passable proposal.
    let result = f.client.try_cancel_rotation(&f.resolvers.get(2).unwrap());
    assert_eq!(result, Err(Ok(Error::NotProposer)));
}

#[test]
fn test_deadlock_autocancels_rotation() {
    let f = Fixture::new();

    // Proposing doesn't cast a vote, so in a 3-member committee the first no
    // leaves yes(0) + remaining(2) = 2 = majority: still passable, stays open.
    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &f.generate(),
    );
    let r = f
        .client
        .try_vote_rotation(&f.resolvers.get(1).unwrap(), &false);
    assert_eq!(r, Ok(Ok(None)));

    // A second no makes it mathematically dead: yes(0) + remaining(1, the
    // proposer) = 1 < majority(2), so this vote auto-cancels the proposal.
    let r = f
        .client
        .try_vote_rotation(&f.resolvers.get(2).unwrap(), &false);
    assert_eq!(r, Ok(Ok(Some(false))));

    // Proposal cleared: a new one can be opened.
    let r = f.client.try_propose_rotation(
        &f.resolvers.get(2).unwrap(),
        &f.resolvers.get(2).unwrap(),
        &f.generate(),
    );
    assert_eq!(r, Ok(Ok(())));
}

#[test]
fn test_rotation_is_pause_exempt() {
    let f = Fixture::new();
    let asserter = f.funded_address();
    let disputer = f.funded_address();
    let new_resolver = f.generate();

    f.client.set_paused(&true);

    // Propose and vote to execute even while paused: no Paused error.
    f.client.propose_rotation(
        &f.resolvers.get(0).unwrap(),
        &f.resolvers.get(0).unwrap(),
        &new_resolver,
    );
    f.client.vote_rotation(&f.resolvers.get(1).unwrap(), &true);
    let r = f
        .client
        .try_vote_rotation(&f.resolvers.get(2).unwrap(), &true);
    assert_eq!(r, Ok(Ok(Some(true))));

    f.client.set_paused(&false);

    // The rotated committee works on a fresh dispute.
    let id = f.client.assert_outcome(&asserter, &true);
    f.client.dispute(&disputer, &id);
    f.client.resolve(&new_resolver, &id, &false);
    f.client.resolve(&f.resolvers.get(1).unwrap(), &id, &false);
    assert_eq!(f.token.balance(&disputer), 1_100);
}

#[test]
fn test_cannot_vote_rotation_without_proposal() {
    let f = Fixture::new();
    // Calling vote_rotation without an open proposal returns NoRotationProposal.
    let result = f
        .client
        .try_vote_rotation(&f.resolvers.get(0).unwrap(), &true);
    assert_eq!(result, Err(Ok(Error::NoRotationProposal)));
}

#[test]
fn test_cannot_cancel_rotation_without_proposal() {
    let f = Fixture::new();
    // Calling cancel_rotation without an open proposal returns NoRotationProposal.
    let result = f.client.try_cancel_rotation(&f.resolvers.get(0).unwrap());
    assert_eq!(result, Err(Ok(Error::NoRotationProposal)));
}

/// A minimal token that reenters a Tholos call from inside its own
/// `transfer`, before doing its own balance bookkeeping. Models a malicious
/// or merely non-standard (e.g. hook-bearing) SEP-41 token, to prove state is
/// written before the external transfer rather than after it.
///
/// The evil-token tests initialize Tholos with `finalize_reward_bps = 0`, so
/// `finalize` pays no reward in this context. Because `finalize` requires
/// `caller.require_auth()` unconditionally, a reentrant token attempting to
/// call `finalize` from inside its own `transfer` is rejected by Soroban's
/// auth model (the same first-layer protection that applies to `assert_outcome`,
/// `dispute`, and `resolve`). The state-before-transfer ordering is a second
/// layer of defense in case a colluding, pre-authorized signer ever got one
/// through.
mod evil_token {
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, Map};

    /// Which Tholos call to attempt reentrantly, and with what arguments.
    /// `transfer` disarms this (sets it back to `None`) before acting on it,
    /// so a reentrant call that itself triggers another `transfer` (e.g. a
    /// successful reentrant `assert_outcome`) doesn't recurse indefinitely.
    #[contracttype]
    #[derive(Clone)]
    pub enum Reentry {
        None,
        AssertOutcome(Address, bool),
        Dispute(Address, u64),
        Resolve(Address, u64, bool),
        Finalize(Address, u64),
    }

    /// Storage keys for `EvilToken`, mirroring the `DataKey` pattern used by
    /// the real Tholos contract instead of ad hoc `symbol_short!` strings.
    #[contracttype]
    pub enum DataKey {
        Tholos,
        Reentry,
        Balances,
    }

    #[contract]
    pub struct EvilToken;

    #[contractimpl]
    impl EvilToken {
        pub fn configure(env: Env, tholos_id: Address, reentry: Reentry) {
            env.storage().instance().set(&DataKey::Tholos, &tholos_id);
            env.storage().instance().set(&DataKey::Reentry, &reentry);
        }

        pub fn credit(env: Env, addr: Address, amount: i128) {
            let mut balances = Self::balances(&env);
            let current = balances.get(addr.clone()).unwrap_or(0);
            balances.set(addr, current + amount);
            env.storage().instance().set(&DataKey::Balances, &balances);
        }

        pub fn balance(env: Env, addr: Address) -> i128 {
            Self::balances(&env).get(addr).unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            if let Some(tholos_id) = env.storage().instance().get::<_, Address>(&DataKey::Tholos) {
                let reentry: Reentry = env
                    .storage()
                    .instance()
                    .get(&DataKey::Reentry)
                    .unwrap_or(Reentry::None);
                env.storage()
                    .instance()
                    .set(&DataKey::Reentry, &Reentry::None);

                let client = super::TholosClient::new(&env, &tholos_id);
                // A well-behaved caller would fail cleanly here if Tholos has
                // already written its state; that's exactly what these tests
                // verify. Ignore the result either way.
                match reentry {
                    Reentry::None => {}
                    Reentry::AssertOutcome(asserter, outcome) => {
                        let _ = client.try_assert_outcome(&asserter, &outcome);
                    }
                    Reentry::Dispute(disputer, id) => {
                        let _ = client.try_dispute(&disputer, &id);
                    }
                    Reentry::Resolve(resolver, id, agrees_with_asserter) => {
                        let _ = client.try_resolve(&resolver, &id, &agrees_with_asserter);
                    }
                    Reentry::Finalize(caller, id) => {
                        let _ = client.try_finalize(&caller, &id);
                    }
                }
            }

            let mut balances = Self::balances(&env);
            let from_bal = balances.get(from.clone()).unwrap_or(0);
            let to_bal = balances.get(to.clone()).unwrap_or(0);
            balances.set(from, from_bal - amount);
            balances.set(to, to_bal + amount);
            env.storage().instance().set(&DataKey::Balances, &balances);
        }

        fn balances(env: &Env) -> Map<Address, i128> {
            env.storage()
                .instance()
                .get(&DataKey::Balances)
                .unwrap_or(Map::new(env))
        }
    }
}

/// Shared setup for the reentrancy tests below: a Tholos instance backed by
/// `EvilToken` instead of a real SAC, so each test can arm a specific
/// reentrant call and verify Tholos's state-before-transfer ordering holds
/// for it.
fn evil_fixture(
    env: &Env,
) -> (
    evil_token::EvilTokenClient<'static>,
    TholosClient<'static>,
    Address,
    Vec<Address>,
) {
    use evil_token::EvilToken;

    let evil_token_id = env.register(EvilToken, ());
    let evil_token = evil_token::EvilTokenClient::new(env, &evil_token_id);

    let resolvers = Vec::from_array(
        env,
        [
            Address::generate(env),
            Address::generate(env),
            Address::generate(env),
        ],
    );
    let admin = Address::generate(env);
    let contract_id = env.register(Tholos, (admin,));
    let client = TholosClient::new(env, &contract_id);

    client.initialize(
        &evil_token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &resolvers,
        &0u32,
    );

    (evil_token, client, contract_id, resolvers)
}

#[test]
fn test_assert_outcome_is_not_reentrant() {
    use evil_token::Reentry;

    let env = Env::default();
    env.mock_all_auths();
    let (evil_token, client, contract_id, _resolvers) = evil_fixture(&env);

    let asserter = Address::generate(&env);
    let reentrant_asserter = Address::generate(&env);
    evil_token.credit(&asserter, &1_000);
    evil_token.credit(&reentrant_asserter, &1_000);

    // Arm the trap before the only externally triggered assert_outcome call:
    // EvilToken.transfer will try to reenter assert_outcome with a different
    // asserter, before this call's own transfer even returns. Soroban's auth
    // model itself rejects a dynamically-triggered nested `require_auth`
    // like this one, regardless of which address it's for, so the reentrant
    // call never gets far enough to matter. This still guards against a
    // regression: if it ever did get through (e.g. via a colluding signer
    // who pre-authorized the whole call tree), the id-reservation-before-
    // transfer ordering in `assert_outcome` is what would stop it from
    // colliding with the outer call's id.
    evil_token.configure(
        &contract_id,
        &Reentry::AssertOutcome(reentrant_asserter.clone(), true),
    );

    let id = client.assert_outcome(&asserter, &true);

    // No second assertion was created, and the reentrant asserter was never
    // charged.
    let original = client.get_assertion_state(&id);
    assert_eq!(original.asserter, asserter);
    assert_eq!(evil_token.balance(&asserter), 900);
    assert_eq!(evil_token.balance(&reentrant_asserter), 1_000);
}

#[test]
fn test_dispute_is_not_reentrant() {
    use evil_token::Reentry;

    let env = Env::default();
    env.mock_all_auths();
    let (evil_token, client, contract_id, _resolvers) = evil_fixture(&env);

    let asserter = Address::generate(&env);
    let disputer = Address::generate(&env);
    let second_disputer = Address::generate(&env);
    evil_token.credit(&asserter, &1_000);
    evil_token.credit(&disputer, &1_000);
    evil_token.credit(&second_disputer, &1_000);

    let id = client.assert_outcome(&asserter, &true);

    // Arm the trap: EvilToken.transfer will try to reenter dispute(id) with
    // a different disputer, before this dispute call's own transfer returns.
    // As with assert_outcome, Soroban's auth model rejects this nested
    // require_auth on its own; this guards against a regression in the
    // state-before-transfer ordering for the case where it didn't.
    evil_token.configure(&contract_id, &Reentry::Dispute(second_disputer.clone(), id));

    client.dispute(&disputer, &id);

    // The reentrant dispute did not happen: the second disputer was never
    // charged, and the assertion still records the original disputer.
    assert_eq!(evil_token.balance(&disputer), 900);
    assert_eq!(evil_token.balance(&second_disputer), 1_000);
    let state = client.get_assertion_state(&id);
    assert_eq!(state.disputer, Some(disputer));
}

#[test]
fn test_resolve_is_not_reentrant() {
    use evil_token::Reentry;

    let env = Env::default();
    env.mock_all_auths();
    let (evil_token, client, contract_id, resolvers) = evil_fixture(&env);

    let asserter = Address::generate(&env);
    let disputer = Address::generate(&env);
    evil_token.credit(&asserter, &1_000);
    evil_token.credit(&disputer, &1_000);

    let id = client.assert_outcome(&asserter, &true);
    client.dispute(&disputer, &id);
    client.resolve(&resolvers.get(0).unwrap(), &id, &false);

    // Arm the trap right before the majority-triggering vote: EvilToken.transfer
    // will try to reenter resolve() with the third, not-yet-voted resolver,
    // during the payout transfer of this second, majority-triggering vote.
    // As with the other auth-gated functions, Soroban's auth model rejects
    // this nested require_auth on its own; this guards against a regression
    // in the state-before-transfer ordering for the case where it didn't.
    evil_token.configure(
        &contract_id,
        &Reentry::Resolve(resolvers.get(2).unwrap(), id, false),
    );

    client.resolve(&resolvers.get(1).unwrap(), &id, &false);

    // Exactly one payout (both bonds) went to the disputer, not two.
    assert_eq!(evil_token.balance(&disputer), 1_100);
}

#[test]
fn test_finalize_is_not_reentrant() {
    use evil_token::Reentry;

    let env = Env::default();
    env.mock_all_auths();
    let (evil_token, client, contract_id, _resolvers) = evil_fixture(&env);

    let asserter = Address::generate(&env);
    let caller = Address::generate(&env);
    evil_token.credit(&asserter, &1_000);

    // The reentrancy trap isn't armed yet, so this assert_outcome call's own
    // transfer doesn't try to reenter anything.
    let id = client.assert_outcome(&asserter, &true);
    assert_eq!(evil_token.balance(&asserter), 900);

    env.ledger().with_mut(|l| l.timestamp += DEFAULT_WINDOW + 1);

    // Arm the trap: EvilToken.transfer will now try to reenter finalize(id)
    // on itself, before finalize's own transfer call even returns. Because
    // finalize requires caller.require_auth() unconditionally, Soroban's auth
    // model rejects the reentrant nested require_auth; the state-before-
    // transfer ordering is a second layer of defense.
    evil_token.configure(&contract_id, &Reentry::Finalize(caller.clone(), id));

    let outcome = client.finalize(&caller, &id);
    assert!(outcome);

    // Exactly one bond's worth was returned, not two. If Tholos wrote state
    // after the transfer instead of before, the reentrant finalize call
    // would have seen the assertion as still `Pending` and paid out again.
    assert_eq!(evil_token.balance(&asserter), 1_000);
}

// ---------------------------------------------------------------------------
// Fee-on-transfer token tests
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Fee-on-transfer token tests
// ---------------------------------------------------------------------------

mod fee_token {
    use super::*;
    use soroban_sdk::Map;

    #[contracttype]
    pub enum DataKey {
        Balances,
        FeeBps,
    }

    #[contract]
    pub struct FeeToken;

    #[contractimpl]
    impl FeeToken {
        pub fn set_fee_bps(env: Env, bps: u32) {
            env.storage().instance().set(&DataKey::FeeBps, &bps);
        }

        pub fn credit(env: Env, addr: Address, amount: i128) {
            let mut balances = Self::balances(&env);
            let current = balances.get(addr.clone()).unwrap_or(0);
            balances.set(addr, current + amount);
            env.storage().instance().set(&DataKey::Balances, &balances);
        }

        pub fn balance(env: Env, addr: Address) -> i128 {
            Self::balances(&env).get(addr).unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            let fee_bps: u32 = env.storage().instance().get(&DataKey::FeeBps).unwrap_or(0);

            let fee = amount * (fee_bps as i128) / 10_000;
            let received = amount - fee;

            let mut balances = Self::balances(&env);
            let from_balance = balances.get(from.clone()).unwrap_or(0);
            assert!(from_balance >= amount, "insufficient balance");

            let to_balance = balances.get(to.clone()).unwrap_or(0);

            balances.set(from, from_balance - amount);
            balances.set(to, to_balance + received);

            env.storage().instance().set(&DataKey::Balances, &balances);
        }

        fn balances(env: &Env) -> Map<Address, i128> {
            env.storage()
                .instance()
                .get(&DataKey::Balances)
                .unwrap_or(Map::new(env))
        }
    }
}

fn fee_fixture(
    env: &Env,
    fee_bps: u32,
) -> (
    fee_token::FeeTokenClient<'static>,
    TholosClient<'static>,
    Address,
    Vec<Address>,
) {
    let fee_token_id = env.register(fee_token::FeeToken, ());
    let fee_token = fee_token::FeeTokenClient::new(env, &fee_token_id);
    fee_token.set_fee_bps(&fee_bps);

    let resolvers = Vec::from_array(
        env,
        [
            Address::generate(env),
            Address::generate(env),
            Address::generate(env),
        ],
    );

    let admin = Address::generate(env);
    let contract_id = env.register(Tholos, (admin,));
    let client = TholosClient::new(env, &contract_id);

    client.initialize(
        &fee_token_id,
        &DEFAULT_BOND,
        &DEFAULT_WINDOW,
        &resolvers,
        &0u32,
    );

    (fee_token, client, contract_id, resolvers)
}

#[test]
fn test_fee_on_transfer_records_actual_bond() {
    let env = Env::default();
    env.mock_all_auths();

    let (fee_token, client, contract_id, _resolvers) = fee_fixture(&env, 1_000);

    let asserter = Address::generate(&env);
    fee_token.credit(&asserter, &1_000);

    let id = client.assert_outcome(&asserter, &true);
    let assertion = client.get_assertion_state(&id);
    assert_eq!(assertion.bond, 90);

    // 100 bond requested -> 90 received after the 10% fee.
    assert_eq!(assertion.bond, 90);
    assert_eq!(fee_token.balance(&contract_id), 90);
    assert_eq!(fee_token.balance(&asserter), 900);
}
#[test]
fn test_fee_on_transfer_dispute_uses_actual_deposit() {
    let env = Env::default();
    env.mock_all_auths();

    let (fee_token, client, contract_id, _resolvers) = fee_fixture(&env, 1_000);

    let asserter = Address::generate(&env);
    let disputer = Address::generate(&env);

    fee_token.credit(&asserter, &1_000);
    fee_token.credit(&disputer, &1_000);

    let id = client.assert_outcome(&asserter, &true);

    assert_eq!(fee_token.balance(&contract_id), 90);

    client.dispute(&disputer, &id);
    // 100 bond -> 90 received.
    // 90 dispute deposit -> 81 received.
    // Total = 171.
    assert_eq!(fee_token.balance(&contract_id), 171);
    assert_eq!(fee_token.balance(&disputer), 910);
}
#[test]
fn test_fee_on_transfer_resolve_uses_available_balance() {
    let env = Env::default();
    env.mock_all_auths();

    let (fee_token, client, contract_id, resolvers) = fee_fixture(&env, 1_000);

    let asserter = Address::generate(&env);
    let disputer = Address::generate(&env);

    fee_token.credit(&asserter, &1_000);
    fee_token.credit(&disputer, &1_000);

    let id = client.assert_outcome(&asserter, &true);
    client.dispute(&disputer, &id);

    // The contract has 171 tokens:
    // 100 -> 90 received
    // 90 -> 81 received
    assert_eq!(fee_token.balance(&contract_id), 171);

    // Cast enough resolver votes to reach the majority.
    client.resolve(&resolvers.get(0).unwrap(), &id, &true);
    client.resolve(&resolvers.get(1).unwrap(), &id, &true);

    // The payout is capped by the actual escrow (171), not the nominal
    // 2 x bond (200): the contract sends its entire escrow to the winning
    // asserter and is drained to exactly zero. The fee token also charges
    // its fee on the outgoing transfer, so the asserter receives
    // 171 - 17 = 154 on top of the 900 left after posting the bond.
    assert_eq!(fee_token.balance(&contract_id), 0);
    assert_eq!(fee_token.balance(&asserter), 900 + 154);
}
// ---------------------------------------------------------------------------
// Property-based tests for resolver vote counting and majority logic
// ---------------------------------------------------------------------------
//
// These tests complement the hand-written scenarios above by generating random
// odd-length resolver committees and random vote sequences, then asserting the
// invariant: resolution happens if and only if one side has reached a strict
// majority at that step. This guards against off-by-one errors in the
// `(resolvers.len() / 2) + 1` majority formula across all valid committee sizes.
//
// Because Soroban's `Env` and `Address::generate` are not `Send`, the proptest
// tests run in-process (no forking).  `proptest!` is configured with
// `fork = false` for that reason.

mod proptest_vote_counting {
    use super::*;
    use proptest::prelude::*;

    // Use the standard-library vec for test-side bookkeeping to avoid
    // confusion with soroban_sdk::Vec (which is in scope from `super::*`
    // via the wildcard import of the contract types).
    extern crate alloc;
    use alloc::vec::Vec as StdVec;

    // Odd committee sizes from 1 to MAX_RESOLVERS (1, 3, 5, … 21).
    fn odd_committee_size() -> impl Strategy<Value = usize> {
        (0u32..=(MAX_RESOLVERS / 2)).prop_map(|n| (2 * n + 1) as usize)
    }

    // A sequence of boolean votes, length 0 to `max_len`.
    fn vote_sequence(max_len: usize) -> impl Strategy<Value = StdVec<bool>> {
        proptest::collection::vec(any::<bool>(), 0..=max_len)
    }

    /// Core fixture builder that accepts an arbitrary committee size rather
    /// than the default three resolvers.  Returns a tuple of
    /// `(Fixture, resolvers)` where `resolvers` is a plain `StdVec<Address>`
    /// for easy indexed access inside proptest closures.
    fn fixture_with_committee(committee_size: usize) -> (Fixture, StdVec<Address>) {
        let env = Env::default();
        env.mock_all_auths();

        let token_admin = Address::generate(&env);
        let token_id = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();

        // Build both a Soroban Vec (for the contract call) and a plain
        // std Vec (for indexed access in tests).
        let mut resolvers_sdk = soroban_sdk::Vec::new(&env);
        let mut resolvers_std: StdVec<Address> = StdVec::new();
        for _ in 0..committee_size {
            let addr = Address::generate(&env);
            resolvers_sdk.push_back(addr.clone());
            resolvers_std.push(addr);
        }

        let admin = Address::generate(&env);
        let contract_id = env.register(Tholos, (admin.clone(),));
        let client = TholosClient::new(&env, &contract_id);
        let token = token::Client::new(&env, &token_id);

        client.initialize(
            &token_id,
            &DEFAULT_BOND,
            &DEFAULT_WINDOW,
            &resolvers_sdk,
            &0u32,
        );

        let fixture = Fixture {
            env,
            client,
            token,
            token_id,
            resolvers: resolvers_sdk,
        };

        (fixture, resolvers_std)
    }

    proptest! {
        // Don't fork: Soroban's Env internals are not Send.
        #![proptest_config(ProptestConfig {
            fork: false,
            cases: 256,
            ..ProptestConfig::default()
        })]

        /// For every odd committee size and every vote sequence at most as
        /// long as the committee, the contract's return value after each cast
        /// vote matches a manually computed majority check.
        ///
        /// Votes are consumed one at a time.  After each vote the test checks
        /// whether the contract returned `Some(outcome)` (resolution reached)
        /// or `None` (no majority yet), comparing to the reference.  Once the
        /// contract resolves (returns `Some`) the assertion is in `Resolved`
        /// state and no further votes are valid or tested.
        #[test]
        fn prop_resolve_iff_majority_reached(
            committee_size in odd_committee_size(),
            // Generate up to MAX_RESOLVERS booleans; the test trims to
            // committee_size so we never exceed the number of resolvers.
            all_votes in vote_sequence(MAX_RESOLVERS as usize),
        ) {
            // Trim to at most committee_size votes (can't exceed # resolvers).
            let votes: StdVec<bool> = all_votes
                .into_iter()
                .take(committee_size)
                .collect();

            let (f, resolvers) = fixture_with_committee(committee_size);

            let asserter = f.funded_address();
            let disputer = f.funded_address();
            let id = f.client.assert_outcome(&asserter, &true);
            f.client.dispute(&disputer, &id);

            let majority = (committee_size / 2) + 1;
            let mut for_count: usize = 0;
            let mut against_count: usize = 0;
            let mut already_resolved = false;

            for (step, &agrees_with_asserter) in votes.iter().enumerate() {
                // Once resolved the assertion is closed; stop.
                if already_resolved {
                    break;
                }

                let result = f.client.resolve(&resolvers[step], &id, &agrees_with_asserter);

                if agrees_with_asserter {
                    for_count += 1;
                } else {
                    against_count += 1;
                }

                // Reference: has either side reached a strict majority?
                let expected: Option<bool> = if for_count >= majority {
                    // Asserter wins; contract emits the asserted outcome (true).
                    Some(true)
                } else if against_count >= majority {
                    // Disputer wins; contract emits the negation (!true == false).
                    Some(false)
                } else {
                    None
                };

                prop_assert_eq!(
                    result,
                    expected,
                    "step {}, committee {}, for {}, against {}, majority {}",
                    step, committee_size, for_count, against_count, majority
                );

                if expected.is_some() {
                    already_resolved = true;
                }
            }
        }

        /// Resolution never occurs with fewer votes than the strict majority
        /// threshold, regardless of which side they favour.
        ///
        /// For every odd committee size N cast exactly `majority - 1` votes
        /// all for the same side and verify the contract has not resolved.
        #[test]
        fn prop_no_resolution_below_majority(
            committee_size in odd_committee_size(),
            all_for in any::<bool>(),
        ) {
            let majority = (committee_size / 2) + 1;
            // `majority - 1` votes must never resolve; for size 1 that is 0
            // votes, so there is nothing to cast and the test trivially passes.
            let votes_to_cast = majority.saturating_sub(1);

            let (f, resolvers) = fixture_with_committee(committee_size);

            let asserter = f.funded_address();
            let disputer = f.funded_address();
            let id = f.client.assert_outcome(&asserter, &true);
            f.client.dispute(&disputer, &id);

            for (i, resolver) in resolvers.iter().enumerate().take(votes_to_cast) {
                let result = f.client.resolve(resolver, &id, &all_for);
                prop_assert_eq!(
                    result,
                    None,
                    "committee {}, majority {}, after {} of {} pre-majority votes",
                    committee_size, majority, i + 1, votes_to_cast
                );
            }
        }

        /// The majority-triggering vote always resolves the assertion.
        ///
        /// For every odd committee size N cast exactly `majority` votes all
        /// for the same side and verify the final vote returns `Some`.
        #[test]
        fn prop_resolution_at_exact_majority(
            committee_size in odd_committee_size(),
            all_for in any::<bool>(),
        ) {
            let majority = (committee_size / 2) + 1;

            let (f, resolvers) = fixture_with_committee(committee_size);

            let asserter = f.funded_address();
            let disputer = f.funded_address();
            let id = f.client.assert_outcome(&asserter, &true);
            f.client.dispute(&disputer, &id);

            // Cast majority - 1 votes: none must trigger resolution.
            for (i, resolver) in resolvers.iter().enumerate().take(majority - 1) {
                let result = f.client.resolve(resolver, &id, &all_for);
                prop_assert_eq!(
                    result,
                    None,
                    "committee {}, pre-majority vote {} returned Some unexpectedly",
                    committee_size, i
                );
            }

            // The majority-th vote must resolve.
            let final_result = f.client.resolve(&resolvers[majority - 1], &id, &all_for);
            prop_assert!(
                final_result.is_some(),
                "committee {}, majority {}: the {}-th vote must resolve the assertion",
                committee_size, majority, majority
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Property-based tests for `initialize`'s bond_amount / challenge_window_secs
// boundaries
// ---------------------------------------------------------------------------
//
// The hand-written tests above (`test_cannot_initialize_with_zero_bond_amount`
// and friends) only cover a handful of picked values (0, -1, exactly the max,
// max+1). These tests fuzz the full `i128` and `u64` domains for those two
// parameters, with a fixed valid resolver committee, asserting `initialize`
// never panics (it is called via `try_initialize`, so a panic would surface
// as a test failure rather than a silently-passed `Result`) and always
// returns exactly the `Result` predicted by the validation order in
// `initialize`: `bond_amount` is checked before `challenge_window_secs`, so
// an invalid bond always yields `InvalidBondAmount` regardless of the window.
//
// Same in-process rationale as `proptest_vote_counting`: `fork = false`
// because Soroban's `Env` is not `Send`.
mod proptest_initialize_bounds {
    use super::*;
    use proptest::prelude::*;

    /// Reference implementation of `initialize`'s bond/window validation,
    /// mirroring the checks in `Tholos::initialize` (resolver count is held
    /// fixed and valid by every call site here, so it is not modeled).
    fn expected_result(bond_amount: i128, challenge_window_secs: u64) -> Result<(), Error> {
        if bond_amount <= 0 || bond_amount > MAX_BOND_AMOUNT {
            return Err(Error::InvalidBondAmount);
        }
        if challenge_window_secs == 0 || challenge_window_secs > MAX_CHALLENGE_WINDOW_SECS {
            return Err(Error::InvalidChallengeWindow);
        }
        Ok(())
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            fork: false,
            cases: 512,
            ..ProptestConfig::default()
        })]

        /// For any `bond_amount` and `challenge_window_secs` drawn from their
        /// full domains, `initialize` returns exactly what the reference
        /// validation predicts and never panics.
        #[test]
        fn prop_initialize_matches_reference_validation(
            bond_amount in any::<i128>(),
            challenge_window_secs in any::<u64>(),
        ) {
            let env = Env::default();
            env.mock_all_auths();

            let (token_id, resolvers) = setup(&env);
            let admin = Address::generate(&env);
            let contract_id = env.register(Tholos, (admin.clone(),));
            let client = TholosClient::new(&env, &contract_id);

            let result = client.try_initialize(
                &token_id,
                &bond_amount,
                &challenge_window_secs,
                &resolvers,
                &0u32,
            );

            match expected_result(bond_amount, challenge_window_secs) {
                Ok(()) => prop_assert!(
                    result.is_ok(),
                    "bond {}, window {}: expected success, got {:?}",
                    bond_amount, challenge_window_secs, result
                ),
                Err(expected_err) => prop_assert_eq!(
                    result,
                    Err(Ok(expected_err)),
                    "bond {}, window {}",
                    bond_amount, challenge_window_secs
                ),
            }
        }

        /// Values right around the `challenge_window_secs` boundary
        /// (`MAX_CHALLENGE_WINDOW_SECS` +/- a small delta), combined with a
        /// fuzzed bond amount, to weight coverage toward the edge the
        /// hand-written tests already probe at single points.
        #[test]
        fn prop_initialize_near_challenge_window_boundary(
            bond_amount in any::<i128>(),
            delta in -5i64..=5i64,
        ) {
            let challenge_window_secs = MAX_CHALLENGE_WINDOW_SECS.saturating_add_signed(delta);

            let env = Env::default();
            env.mock_all_auths();

            let (token_id, resolvers) = setup(&env);
            let admin = Address::generate(&env);
            let contract_id = env.register(Tholos, (admin.clone(),));
            let client = TholosClient::new(&env, &contract_id);

            let result = client.try_initialize(
                &token_id,
                &bond_amount,
                &challenge_window_secs,
                &resolvers,
                &0u32,
            );

            match expected_result(bond_amount, challenge_window_secs) {
                Ok(()) => prop_assert!(
                    result.is_ok(),
                    "bond {}, window {}: expected success, got {:?}",
                    bond_amount, challenge_window_secs, result
                ),
                Err(expected_err) => prop_assert_eq!(
                    result,
                    Err(Ok(expected_err)),
                    "bond {}, window {}",
                    bond_amount, challenge_window_secs
                ),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// #166: stalled-dispute liveness fallback.
// -----------------------------------------------------------------------

mod stalled_dispute {
    use super::*;

    /// Standalone helper that creates a full fixture with a known admin,
    /// configurable bond/window, and a stall timeout.
    fn stalled_fixture(
        stall_timeout: u64,
    ) -> (
        Env,
        TholosClient<'static>,
        token::Client<'static>,
        Address,
        Address,
        Vec<Address>,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let (token_id, resolvers) = setup(&env);
        let token = token::Client::new(&env, &token_id);
        let admin = Address::generate(&env);
        let contract_id = env.register(Tholos, (admin.clone(),));
        let client = TholosClient::new(&env, &contract_id);
        // Nonzero base timestamp so the stall-timeout comparison is
        // meaningful. Env::default()'s timestamp is 0, which is a valid
        // ledger value now that disputed_at uses Option<u64> (None is the
        // sentinel, not 0), but a nonzero base keeps the test realistic.
        env.ledger().with_mut(|l| l.timestamp = 1_000_000);
        client.initialize(&token_id, &DEFAULT_BOND, &DEFAULT_WINDOW, &resolvers, &0u32);
        client.set_stall_timeout(&stall_timeout);
        token::StellarAssetClient::new(&env, &token_id).mint(&admin, &DEFAULT_MINT);
        (env, client, token, admin, token_id, resolvers)
    }

    /// Disputed assertion with both bonds locked in.
    fn disputed(
        env: &Env,
        client: &TholosClient,
        token: &token::Client,
        token_id: &Address,
    ) -> (Address, Address, u64) {
        let asserter = Address::generate(env);
        let disputer = Address::generate(env);
        token::StellarAssetClient::new(env, token_id).mint(&asserter, &DEFAULT_MINT);
        token::StellarAssetClient::new(env, token_id).mint(&disputer, &DEFAULT_MINT);
        let id = client.assert_outcome(&asserter, &true);
        client.dispute(&disputer, &id);
        let _ = token;
        (asserter, disputer, id)
    }

    #[test]
    fn test_set_stall_timeout_validates_bounds() {
        let (env, client, _token, _admin, _tid, _) = stalled_fixture(0);
        let _ = &env;
        // within bounds (max is now 7 days, not 30, to leave TTL headroom)
        assert!(client.try_set_stall_timeout(&3600).is_ok());
        assert!(client.try_set_stall_timeout(&(7 * 24 * 3600)).is_ok());
        // out of bounds
        let too_big = 7 * 24 * 3600 + 1;
        let result = client.try_set_stall_timeout(&too_big);
        assert_eq!(result, Err(Ok(Error::InvalidStallTimeout)));
    }

    #[test]
    fn test_reclaim_before_timeout_requires_normal_resolution() {
        // After the dispute opens but before the stall timeout elapses, the
        // fallback is not callable and normal resolution is still required.
        let (env, client, token, admin, token_id, resolvers) = stalled_fixture(3600);
        let _ = admin;
        let (asserter, disputer, id) = disputed(&env, &client, &token, &token_id);
        let _ = disputer;

        // Not yet stalled: ledger timestamp is ~0 (Env::default), dispute
        // opened at the same timestamp, timeout 3600 not elapsed.
        let trigger = Address::generate(&env);
        let result = client.try_reclaim_stalled_dispute(&trigger, &id);
        assert_eq!(result, Err(Ok(Error::DisputeNotStalled)));

        // The committee can still resolve normally in the meantime.
        let r1 = resolvers.get(0).unwrap().clone();
        let r2 = resolvers.get(1).unwrap().clone();
        client.resolve(&r1, &id, &true);
        client.resolve(&r2, &id, &true);
        assert_eq!(client.get_assertion_state(&id).final_outcome, Some(true));
        // Winner (asserter) got both bonds; resolution closed the dispute.
        assert_eq!(token.balance(&asserter), DEFAULT_MINT + DEFAULT_BOND);

        // Post-resolution reclaim fails with NotDisputed.
        let result = client.try_reclaim_stalled_dispute(&trigger, &id);
        assert_eq!(result, Err(Ok(Error::NotDisputed)));
    }

    #[test]
    fn test_reclaim_after_timeout_returns_both_bonds_no_winner() {
        let (env, client, token, _admin, token_id, _resolvers) = stalled_fixture(3600);
        let (asserter, disputer, id) = disputed(&env, &client, &token, &token_id);

        // Each side posted one bond of DEFAULT_BOND.
        assert_eq!(token.balance(&asserter), DEFAULT_MINT - DEFAULT_BOND);
        assert_eq!(token.balance(&disputer), DEFAULT_MINT - DEFAULT_BOND);
        assert_eq!(token.balance(&client.address), 2 * DEFAULT_BOND);

        // Elapse the stall timeout.
        env.ledger().with_mut(|l| l.timestamp += 3600);

        let trigger = Address::generate(&env);
        client.reclaim_stalled_dispute(&trigger, &id);

        // Both bonds returned in full; no winner, no forfeiture.
        assert_eq!(token.balance(&asserter), DEFAULT_MINT);
        assert_eq!(token.balance(&disputer), DEFAULT_MINT);
        assert_eq!(token.balance(&client.address), 0);
        // Trigger got nothing: no reward on this path.
        assert_eq!(token.balance(&trigger), 0);

        // Terminal state: Resolved with final_outcome None (voided).
        let state = client.get_assertion_state(&id);
        assert_eq!(state.status, Status::Resolved);
        assert_eq!(state.final_outcome, None);

        // Idempotence: a second reclaim now fails NotDisputed.
        let result = client.try_reclaim_stalled_dispute(&trigger, &id);
        assert_eq!(result, Err(Ok(Error::NotDisputed)));
    }

    #[test]
    fn test_reclaim_disabled_with_zero_timeout() {
        // stall timeout 0 = fallback disabled (pre-#166 behavior).
        let (env, client, token, _admin, token_id, _resolvers) = stalled_fixture(0);
        let (asserter, disputer, id) = disputed(&env, &client, &token, &token_id);
        let _ = (asserter, disputer);

        // Even far past any plausible timeout, reclaim is disabled.
        env.ledger().with_mut(|l| l.timestamp += 30 * 24 * 3600);
        let trigger = Address::generate(&env);
        let result = client.try_reclaim_stalled_dispute(&trigger, &id);
        assert_eq!(result, Err(Ok(Error::StallTimeoutNotConfigured)));
    }

    #[test]
    fn test_reclaim_blocked_while_paused() {
        let (env, client, token, _admin, token_id, _resolvers) = stalled_fixture(3600);
        let (asserter, disputer, id) = disputed(&env, &client, &token, &token_id);
        let _ = (asserter, disputer);

        env.ledger().with_mut(|l| l.timestamp += 3600);

        // Freeze the deployment. The fallback races a normal resolve that
        // never got a chance to act — it must be blocked until unpaused.
        client.set_paused(&true);
        let trigger = Address::generate(&env);
        let result = client.try_reclaim_stalled_dispute(&trigger, &id);
        assert_eq!(result, Err(Ok(Error::Paused)));

        // Unpause: now the fallback fires.
        client.set_paused(&false);
        client.reclaim_stalled_dispute(&trigger, &id);
        assert_eq!(token.balance(&client.address), 0);
    }

    #[test]
    fn test_reclaim_stalled_dispute_fee_on_transfer() {
        // #207: with a fee-on-transfer token, reclaim must refund each side
        // what they actually deposited (the escrow), not the nominal bond,
        // and must not trap on insufficient balance.
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_000_000);

        let (fee_token, client, contract_id, _resolvers) = super::fee_fixture(&env, 1_000);
        client.set_stall_timeout(&3600);

        let asserter = Address::generate(&env);
        let disputer = Address::generate(&env);
        fee_token.credit(&asserter, &1_000);
        fee_token.credit(&disputer, &1_000);

        let id = client.assert_outcome(&asserter, &true);
        client.dispute(&disputer, &id);

        // 100 bond -> 90 received; dispute transfers the recorded 90 -> 81
        // received. Escrow = 171, less than the nominal 2 x 100.
        assert_eq!(fee_token.balance(&contract_id), 171);

        // Let it stall and reclaim.
        env.ledger().with_mut(|l| l.timestamp += 3600);
        let trigger = Address::generate(&env);
        client.reclaim_stalled_dispute(&trigger, &id);

        // Each side gets their actual deposit back, minus the fee on the
        // outgoing transfer: asserter 90 - 9, disputer 81 - 8. The
        // contract is drained to exactly zero rather than trapping on the
        // nominal 200 it never held.
        assert_eq!(fee_token.balance(&contract_id), 0);
        assert_eq!(fee_token.balance(&asserter), 1_000 - 100 + 81);
        assert_eq!(fee_token.balance(&disputer), 1_000 - 90 + 73);

        // Terminal state, same as the standard-token path.
        let state = client.get_assertion_state(&id);
        assert_eq!(state.status, Status::Resolved);
        assert_eq!(state.final_outcome, None);
    }
}

mod claims {
    use super::*;

    const QUESTION: &str = "Did Brazil beat Ghana on 29 December 2026?";
    const SOURCE: &str = "https://example.com/results";

    fn text(f: &Fixture, s: &str) -> String {
        String::from_str(&f.env, s)
    }

    fn ask(f: &Fixture, asserter: &Address, answer: bool) -> u64 {
        f.client
            .assert_claim(asserter, &text(f, QUESTION), &text(f, SOURCE), &answer)
    }

    #[test]
    fn test_claim_publishes_the_question_after_asserted() {
        let f = Fixture::new();
        let asserter = f.funded_address();
        let id = ask(&f, &asserter, true);

        assert_eq!(
            f.env.events().all().filter_by_contract(&f.client.address),
            [
                Asserted {
                    id,
                    asserter,
                    outcome: true,
                }
                .to_xdr(&f.env, &f.client.address),
                Claimed {
                    id,
                    question: text(&f, QUESTION),
                    source: text(&f, SOURCE),
                }
                .to_xdr(&f.env, &f.client.address),
            ]
        );
    }

    #[test]
    fn test_answer_is_withheld_until_the_window_closes() {
        let f = Fixture::new();
        let asserter = f.funded_address();
        let asked_at = f.env.ledger().timestamp();
        let id = ask(&f, &asserter, true);
        assert_eq!(f.token.balance(&asserter), DEFAULT_MINT - DEFAULT_BOND);

        let open = Answer {
            question: text(&f, QUESTION),
            source: text(&f, SOURCE),
            answer: None,
            status: Status::Pending,
            asked_at,
            challenge_ends_at: asked_at + DEFAULT_WINDOW,
        };
        assert_eq!(f.client.get_answer(&id), open);

        // Past the window but not finalized: still no answer to act on.
        f.advance_past_window();
        assert_eq!(f.client.get_answer(&id), open);

        f.client.finalize(&f.generate(), &id);
        assert_eq!(
            f.client.get_answer(&id),
            Answer {
                answer: Some(true),
                status: Status::Resolved,
                ..open
            }
        );
        assert_eq!(f.token.balance(&asserter), DEFAULT_MINT);
    }

    #[test]
    fn test_a_wrong_answer_is_corrected_by_the_committee() {
        let f = Fixture::new();
        let asserter = f.funded_address();
        let disputer = f.funded_address();
        let id = ask(&f, &asserter, false);

        f.client.dispute(&disputer, &id);
        let disputed = f.client.get_answer(&id);
        assert_eq!((disputed.status, disputed.answer), (Status::Disputed, None));

        f.client.resolve(&f.resolvers.get_unchecked(0), &id, &false);
        assert_eq!(f.client.get_answer(&id).answer, None);
        f.client.resolve(&f.resolvers.get_unchecked(1), &id, &false);

        let resolved = f.client.get_answer(&id);
        assert_eq!(resolved.question, text(&f, QUESTION));
        assert_eq!(resolved.answer, Some(true));
        assert_eq!(f.token.balance(&disputer), DEFAULT_MINT + DEFAULT_BOND);
        assert_eq!(f.token.balance(&asserter), DEFAULT_MINT - DEFAULT_BOND);
    }

    #[test]
    fn test_a_reclaimed_dispute_leaves_the_question_unanswered() {
        let f = Fixture::new();
        f.client.set_stall_timeout(&DEFAULT_WINDOW);
        let id = ask(&f, &f.funded_address(), true);
        f.client.dispute(&f.funded_address(), &id);
        f.advance_past_window();
        f.client.reclaim_stalled_dispute(&f.generate(), &id);

        let void = f.client.get_answer(&id);
        assert_eq!((void.status, void.answer), (Status::Resolved, None));
    }

    #[test]
    fn test_claim_text_limits() {
        let f = Fixture::new();
        let asserter = f.funded_address();
        let post = |question: usize, source: usize| {
            f.client.try_assert_claim(
                &asserter,
                &text(&f, &"q".repeat(question)),
                &text(&f, &"s".repeat(source)),
                &true,
            )
        };
        let (q, s) = (MAX_QUESTION_BYTES as usize, MAX_SOURCE_BYTES as usize);

        assert_eq!(post(0, 0), Err(Ok(Error::InvalidClaim)));
        assert_eq!(post(q + 1, 0), Err(Ok(Error::InvalidClaim)));
        assert_eq!(post(1, s + 1), Err(Ok(Error::InvalidClaim)));
        assert_eq!(f.token.balance(&asserter), DEFAULT_MINT);

        // A rejected claim uses up no id.
        assert_eq!(post(q, s), Ok(Ok(0)));
        assert_eq!(post(1, 0), Ok(Ok(1)));
    }

    #[test]
    fn test_claims_and_plain_assertions_share_ids_but_not_answers() {
        let f = Fixture::new();
        let asserter = f.funded_address();
        let plain = f.client.assert_outcome(&asserter, &true);
        let claim = ask(&f, &asserter, true);

        assert_eq!((plain, claim), (0, 1));
        assert_eq!(
            f.client.try_get_answer(&plain),
            Err(Ok(Error::ClaimNotFound))
        );
        assert_eq!(
            f.client.try_get_answer(&2),
            Err(Ok(Error::AssertionNotFound))
        );
    }

    #[test]
    fn test_paused_blocks_claims() {
        let f = Fixture::new();
        f.client.set_paused(&true);
        assert_eq!(
            f.client.try_assert_claim(
                &f.funded_address(),
                &text(&f, QUESTION),
                &text(&f, SOURCE),
                &true
            ),
            Err(Ok(Error::Paused))
        );
    }

    /// The signature covers the question, so nobody can relay an asserter's
    /// answer under a different one.
    #[test]
    fn test_the_asserter_signs_the_question() {
        let f = Fixture::new();
        let asserter = f.funded_address();
        let id = ask(&f, &asserter, true);
        let bond = MockAuthInvoke {
            contract: &f.token_id,
            fn_name: "transfer",
            args: (asserter.clone(), f.client.address.clone(), DEFAULT_BOND).into_val(&f.env),
            sub_invokes: &[],
        };
        let signed = MockAuthInvoke {
            contract: &f.client.address,
            fn_name: "assert_claim",
            args: (asserter.clone(), text(&f, QUESTION), text(&f, SOURCE), true).into_val(&f.env),
            sub_invokes: &[bond],
        };
        let auth = [MockAuth {
            address: &asserter,
            invoke: &signed,
        }];

        assert!(f
            .client
            .mock_auths(&auth)
            .try_assert_claim(
                &asserter,
                &text(&f, "Did Ghana beat Brazil?"),
                &text(&f, SOURCE),
                &true
            )
            .is_err());
        assert_eq!(
            f.client.mock_auths(&auth).assert_claim(
                &asserter,
                &text(&f, QUESTION),
                &text(&f, SOURCE),
                &true
            ),
            id + 1
        );
    }

    /// Finalizing renews the question's TTL together with the assertion's.
    #[test]
    fn test_the_question_lives_as_long_as_its_answer() {
        let f = Fixture::new();
        let id = ask(&f, &f.funded_address(), true);
        f.env.ledger().with_mut(|l| {
            l.timestamp += DEFAULT_WINDOW + 1;
            l.sequence_number += 2 * DAY_IN_LEDGERS;
        });
        f.client.finalize(&f.generate(), &id);

        f.env.as_contract(&f.client.address, || {
            let ttl = |key: DataKey| f.env.storage().persistent().get_ttl(&key);
            assert_eq!(ttl(DataKey::Claim(id)), ASSERTION_BUMP_AMOUNT);
            assert_eq!(ttl(DataKey::Claim(id)), ttl(DataKey::Assertion(id)));
        });
    }
}
