//! Takeback holds a native NEAR payment until the recipient accepts it.
//!
//! The amount sits in this contract. It is not a delayed send: when the
//! window ends, `finalize` returns the payment to the sender. The recipient
//! is paid only by an explicit `accept`. The sender may `take_back` any time
//! before acceptance and before the window ends.
//!
//! The payment amount is stored in full. Callers attach that amount plus a
//! storage buffer. This contract keeps only the bytes the record uses and
//! refunds the rest of the buffer in the same transaction. Gas is paid by
//! the signer, outside the escrowed amount.
//!
//! This version escrows native NEAR only. NEP-141 tokens are left out so a
//! failed fungible-token transfer cannot strand a payment.

use near_sdk::json_types::U128;
use near_sdk::store::LookupMap;
use near_sdk::{env, near, require, AccountId, Gas, NearToken, PanicOnDefault, Promise};

const VERSION: &str = "1.0.0";
const STANDARD: &str = "takeback";

/// Presets a caller may choose. Anything else is rejected.
pub const WINDOW_15_MIN: u32 = 15 * 60;
pub const WINDOW_1_HOUR: u32 = 60 * 60;
pub const WINDOW_24_HOURS: u32 = 24 * 60 * 60;
pub const ALLOWED_WINDOWS: [u32; 3] = [WINDOW_15_MIN, WINDOW_1_HOUR, WINDOW_24_HOURS];

/// 0.001 NEAR. Dust payments would still cost a storage record.
pub const MIN_AMOUNT: NearToken = NearToken::from_millinear(1);

/// Upper bound on the storage a single `create` may write, including a
/// first index for two 64-character account ids. `create` charges the
/// bytes it actually uses; wallets attach this buffer and receive the
/// unused portion back immediately.
const STORAGE_BUFFER_BYTES: u64 = 2_000;

const SETTLEMENT_GAS: Gas = Gas::from_tgas(30);
const NS_PER_MS: u64 = 1_000_000;
const NS_PER_SEC: u64 = 1_000_000_000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[near(serializers = [borsh, json])]
pub enum TransferStatus {
    Pending,
    Settling,
    Accepted,
    TakenBack,
    Returned,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[near(serializers = [borsh, json])]
pub enum Outcome {
    Accepted,
    TakenBack,
    Returned,
}

#[derive(Clone, Debug)]
#[near(serializers = [borsh])]
struct TransferRecord {
    id: u64,
    sender: AccountId,
    recipient: AccountId,
    amount: NearToken,
    storage_fee: NearToken,
    created_at_ns: u64,
    expires_at_ns: u64,
    resolved_at_ns: Option<u64>,
    status: TransferStatus,
    settling_toward: Option<Outcome>,
    window_seconds: u32,
}

#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferView {
    pub id: u64,
    pub sender: AccountId,
    pub recipient: AccountId,
    pub amount: U128,
    pub storage_fee: U128,
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
    pub resolved_at_ms: Option<u64>,
    pub status: String,
    pub settling_toward: Option<String>,
    pub window_seconds: u32,
}

#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccountPage {
    pub chain_now_ms: u64,
    pub transfers: Vec<TransferView>,
    pub has_more: bool,
}

#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfigView {
    pub standard: String,
    pub version: String,
    pub windows_seconds: Vec<u32>,
    pub min_amount: U128,
    pub storage_buffer: U128,
}

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Contract {
    next_id: u64,
    transfers: LookupMap<u64, TransferRecord>,
    by_sender: LookupMap<AccountId, Vec<u64>>,
    by_recipient: LookupMap<AccountId, Vec<u64>>,
}

#[near]
impl Contract {
    #[init]
    pub fn new() -> Self {
        Self {
            next_id: 1,
            transfers: LookupMap::new(b"t"),
            by_sender: LookupMap::new(b"s"),
            by_recipient: LookupMap::new(b"r"),
        }
    }

    /// Escrow `amount` for `recipient` until they accept, the sender takes it
    /// back, or the window ends. Attach `amount` plus `get_config.storage_buffer`.
    #[payable]
    pub fn create(
        &mut self,
        recipient: AccountId,
        amount: U128,
        window_seconds: u32,
    ) -> TransferView {
        let sender = env::predecessor_account_id();
        require!(
            sender != recipient,
            "Send to someone else. A Takeback payment cannot be addressed to you."
        );
        require!(
            allowed_window(window_seconds),
            "Choose a window of 15 minutes, 1 hour, or 24 hours."
        );

        let amount = NearToken::from_yoctonear(amount.0);
        require!(
            amount >= MIN_AMOUNT,
            "The amount is below the minimum of 0.001 NEAR."
        );

        self.flush_maps();
        let before = env::storage_usage();
        let id = self.next_id;
        self.next_id = id.checked_add(1).expect("payment id overflow");

        let now = env::block_timestamp();
        let window_ns = u64::from(window_seconds)
            .checked_mul(NS_PER_SEC)
            .expect("window overflow");
        let expires_at_ns = now.checked_add(window_ns).expect("expiry overflow");

        let record = TransferRecord {
            id,
            sender: sender.clone(),
            recipient: recipient.clone(),
            amount,
            storage_fee: NearToken::from_yoctonear(0),
            created_at_ns: now,
            expires_at_ns,
            resolved_at_ns: None,
            status: TransferStatus::Pending,
            settling_toward: None,
            window_seconds,
        };
        self.transfers.insert(id, record);

        let mut outgoing = self.by_sender.get(&sender).cloned().unwrap_or_default();
        outgoing.push(id);
        self.by_sender.insert(sender.clone(), outgoing);

        let mut incoming = self
            .by_recipient
            .get(&recipient)
            .cloned()
            .unwrap_or_default();
        incoming.push(id);
        self.by_recipient.insert(recipient.clone(), incoming);

        let storage_fee = self.charge_storage(before, id);
        let attached = env::attached_deposit();
        let required = amount
            .checked_add(storage_fee)
            .expect("attached deposit overflow");
        require!(
            attached >= required,
            "Attach the amount plus enough NEAR to cover contract storage."
        );

        let refund = attached.checked_sub(required).expect("refund");
        if !refund.is_zero() {
            Promise::new(sender).transfer(refund).detach();
        }

        let record = self.transfers.get(&id).expect("payment missing").clone();
        emit("create", &record);
        to_view(&record)
    }

    /// Recipient claims the payment. This is final.
    pub fn accept(&mut self, id: u64) -> Promise {
        self.begin_settlement(id, Outcome::Accepted)
    }

    /// Sender reclaims the full payment while it is still pending.
    pub fn take_back(&mut self, id: u64) -> Promise {
        self.begin_settlement(id, Outcome::TakenBack)
    }

    /// After the window, anyone may send the full payment back to the sender.
    /// Expiry never pays the recipient.
    pub fn finalize(&mut self, id: u64) -> Promise {
        self.begin_settlement(id, Outcome::Returned)
    }

    /// Completes or rolls back a settlement. Scheduled by this contract.
    #[private]
    pub fn on_settled(&mut self, id: u64) {
        require!(
            env::predecessor_account_id() == env::current_account_id(),
            "Only the contract can settle a payment."
        );
        if env::promise_results_count() == 0 {
            return;
        }

        let Some(mut record) = self.transfers.get(&id).cloned() else {
            return;
        };
        if record.status != TransferStatus::Settling {
            return;
        }

        // Native transfers resolve to an empty payload. `Failed` (and any
        // other error) means the NEAR did not move, so the payment stays open.
        let succeeded = env::promise_result_checked(0, 1024).is_ok();
        if succeeded {
            record.status = match record.settling_toward {
                Some(Outcome::Accepted) => TransferStatus::Accepted,
                Some(Outcome::TakenBack) => TransferStatus::TakenBack,
                Some(Outcome::Returned) => TransferStatus::Returned,
                None => {
                    record.status = TransferStatus::Pending;
                    record.settling_toward = None;
                    self.transfers.insert(id, record);
                    return;
                }
            };
            record.resolved_at_ns = Some(env::block_timestamp());
            let event = match record.status {
                TransferStatus::Accepted => "accepted",
                TransferStatus::TakenBack => "taken_back",
                TransferStatus::Returned => "returned",
                _ => "settled",
            };
            record.settling_toward = None;
            self.transfers.insert(id, record.clone());
            emit(event, &record);
        } else {
            record.status = TransferStatus::Pending;
            record.settling_toward = None;
            self.transfers.insert(id, record.clone());
            emit("settle_failed", &record);
        }
    }

    pub fn get_transfer(&self, id: u64) -> Option<TransferView> {
        self.transfers.get(&id).map(to_view)
    }

    /// Newest payments first, for an account that is either party.
    pub fn list_for_account(&self, account_id: AccountId, skip: u32, limit: u32) -> AccountPage {
        let limit = if limit == 0 { 20 } else { limit.min(50) } as usize;
        let skip = skip as usize;

        let mut ids = Vec::new();
        if let Some(outgoing) = self.by_sender.get(&account_id) {
            ids.extend(outgoing.iter().copied());
        }
        if let Some(incoming) = self.by_recipient.get(&account_id) {
            ids.extend(incoming.iter().copied());
        }
        ids.sort_unstable_by(|a, b| b.cmp(a));
        ids.dedup();

        let has_more = ids.len() > skip.saturating_add(limit);
        let transfers = ids
            .into_iter()
            .skip(skip)
            .take(limit)
            .filter_map(|id| self.transfers.get(&id).map(to_view))
            .collect();

        AccountPage {
            chain_now_ms: env::block_timestamp() / NS_PER_MS,
            transfers,
            has_more,
        }
    }

    pub fn get_config(&self) -> ConfigView {
        ConfigView {
            standard: STANDARD.to_string(),
            version: VERSION.to_string(),
            windows_seconds: ALLOWED_WINDOWS.to_vec(),
            min_amount: U128(MIN_AMOUNT.as_yoctonear()),
            storage_buffer: U128(storage_buffer().as_yoctonear()),
        }
    }
}

impl Contract {
    #[cfg(test)]
    fn isolated(salt: u64) -> Self {
        Self {
            next_id: 1,
            transfers: LookupMap::new(test_prefix(b't', salt)),
            by_sender: LookupMap::new(test_prefix(b's', salt)),
            by_recipient: LookupMap::new(test_prefix(b'r', salt)),
        }
    }

    fn flush_maps(&mut self) {
        self.transfers.flush();
        self.by_sender.flush();
        self.by_recipient.flush();
    }

    /// Write the measured storage fee onto the record. Repeats if recording
    /// the fee itself grows the trie, which a fixed-width integer should not.
    fn charge_storage(&mut self, before: u64, id: u64) -> NearToken {
        let mut fee = NearToken::from_yoctonear(0);
        for _ in 0..5 {
            self.flush_maps();
            let used = env::storage_usage().saturating_sub(before);
            let next = env::storage_byte_cost().saturating_mul(u128::from(used));
            if next == fee {
                return fee;
            }
            fee = next;
            let mut record = self.transfers.get(&id).expect("payment missing").clone();
            record.storage_fee = fee;
            self.transfers.insert(id, record);
        }
        env::panic_str("Could not measure storage for this payment.");
    }

    fn begin_settlement(&mut self, id: u64, toward: Outcome) -> Promise {
        require!(
            env::attached_deposit().is_zero(),
            "Do not attach NEAR to this call. The payment is already in the contract."
        );

        let mut record = self
            .transfers
            .get(&id)
            .cloned()
            .unwrap_or_else(|| env::panic_str("There is no Takeback payment with that id."));

        match record.status {
            TransferStatus::Pending => {}
            TransferStatus::Settling => {
                env::panic_str("This payment is already being settled.");
            }
            _ => env::panic_str("This payment is not pending."),
        }

        let caller = env::predecessor_account_id();
        let expired = env::block_timestamp() >= record.expires_at_ns;
        let receiver = match toward {
            Outcome::Accepted => {
                require!(
                    caller == record.recipient,
                    "Only the recipient can accept this payment."
                );
                require!(
                    !expired,
                    "The window has ended. Anyone can finalize it so the funds return to the sender."
                );
                record.recipient.clone()
            }
            Outcome::TakenBack => {
                require!(
                    caller == record.sender,
                    "Only the sender can take this payment back."
                );
                require!(
                    !expired,
                    "The window has ended. Anyone can finalize it so the funds return to the sender."
                );
                record.sender.clone()
            }
            Outcome::Returned => {
                require!(
                    expired,
                    "The window is still open. The sender can take it back, or the recipient can accept it."
                );
                record.sender.clone()
            }
        };

        record.status = TransferStatus::Settling;
        record.settling_toward = Some(toward);
        let amount = record.amount;
        self.transfers.insert(id, record.clone());
        emit("settle_started", &record);

        // State is committed before the transfer. `on_settled` restores
        // Pending if the transfer receipt fails, so a missing account cannot
        // stick the payment in a final status.
        Promise::new(receiver).transfer(amount).then(
            Self::ext_self()
                .with_static_gas(SETTLEMENT_GAS)
                .on_settled(id),
        )
    }
}

fn allowed_window(window_seconds: u32) -> bool {
    ALLOWED_WINDOWS.contains(&window_seconds)
}

#[cfg(test)]
fn test_prefix(tag: u8, salt: u64) -> Vec<u8> {
    let mut prefix = vec![tag];
    prefix.extend_from_slice(&salt.to_le_bytes());
    prefix
}

fn storage_buffer() -> NearToken {
    env::storage_byte_cost().saturating_mul(u128::from(STORAGE_BUFFER_BYTES))
}

fn to_view(record: &TransferRecord) -> TransferView {
    TransferView {
        id: record.id,
        sender: record.sender.clone(),
        recipient: record.recipient.clone(),
        amount: U128(record.amount.as_yoctonear()),
        storage_fee: U128(record.storage_fee.as_yoctonear()),
        created_at_ms: record.created_at_ns / NS_PER_MS,
        expires_at_ms: record.expires_at_ns / NS_PER_MS,
        resolved_at_ms: record.resolved_at_ns.map(|ns| ns / NS_PER_MS),
        status: status_name(record.status).to_string(),
        settling_toward: record
            .settling_toward
            .map(|outcome| outcome_name(outcome).to_string()),
        window_seconds: record.window_seconds,
    }
}

fn status_name(status: TransferStatus) -> &'static str {
    match status {
        TransferStatus::Pending => "pending",
        TransferStatus::Settling => "settling",
        TransferStatus::Accepted => "accepted",
        TransferStatus::TakenBack => "taken_back",
        TransferStatus::Returned => "returned",
    }
}

fn outcome_name(outcome: Outcome) -> &'static str {
    match outcome {
        Outcome::Accepted => "accepted",
        Outcome::TakenBack => "taken_back",
        Outcome::Returned => "returned",
    }
}

fn emit(event: &str, record: &TransferRecord) {
    let payload = near_sdk::serde_json::json!({
        "standard": STANDARD,
        "version": VERSION,
        "event": event,
        "data": [{
            "id": record.id,
            "sender": record.sender.to_string(),
            "recipient": record.recipient.to_string(),
            "amount": record.amount.as_yoctonear().to_string(),
            "storage_fee": record.storage_fee.as_yoctonear().to_string(),
            "status": status_name(record.status),
            "settling_toward": record.settling_toward.map(outcome_name),
            "window_seconds": record.window_seconds,
            "expires_at_ms": record.expires_at_ns / NS_PER_MS,
        }],
    });
    env::log_str(&format!("EVENT_JSON:{payload}"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use near_sdk::mock::{MockAction, Receipt};
    use near_sdk::test_utils::{get_created_receipts, get_logs, VMContextBuilder};
    use near_sdk::{test_vm_config, testing_env, PromiseResult, RuntimeFeesConfig};
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};

    const START: u64 = 1_700_000_000_000_000_000;

    fn account(name: &str) -> AccountId {
        name.parse().expect("account id")
    }

    fn alice() -> AccountId {
        account("alice.testnet")
    }

    fn bob() -> AccountId {
        account("bob.testnet")
    }

    fn carol() -> AccountId {
        account("carol.testnet")
    }

    fn contract_account() -> AccountId {
        account("takeback.testnet")
    }

    fn near(whole: u128) -> NearToken {
        NearToken::from_near(whole)
    }

    struct Harness {
        contract: Contract,
        now: u64,
    }

    impl Harness {
        fn new() -> Self {
            static SALT: AtomicU64 = AtomicU64::new(1);
            let now = START;
            // Install the environment before constructing collections. Each
            // harness uses its own storage prefix because the mock trie is
            // process-wide and would otherwise leak between tests.
            install(
                &contract_account(),
                NearToken::from_yoctonear(0),
                now,
                Vec::new(),
            );
            Self {
                contract: Contract::isolated(SALT.fetch_add(1, Ordering::Relaxed)),
                now,
            }
        }

        fn activate(
            &mut self,
            predecessor: &AccountId,
            deposit: NearToken,
            results: Vec<PromiseResult>,
        ) {
            self.contract.flush_maps();
            install(predecessor, deposit, self.now, results);
        }

        fn create(
            &mut self,
            sender: &AccountId,
            recipient: &AccountId,
            amount: NearToken,
            window_seconds: u32,
        ) -> TransferView {
            let buffer = {
                self.activate(sender, NearToken::from_yoctonear(0), Vec::new());
                storage_buffer()
            };
            let deposit = amount.checked_add(buffer).unwrap();
            self.activate(sender, deposit, Vec::new());
            self.contract.create(
                recipient.clone(),
                U128(amount.as_yoctonear()),
                window_seconds,
            )
        }

        fn create_with_deposit(
            &mut self,
            sender: &AccountId,
            recipient: &AccountId,
            amount: NearToken,
            window_seconds: u32,
            deposit: NearToken,
        ) -> TransferView {
            self.activate(sender, deposit, Vec::new());
            self.contract.create(
                recipient.clone(),
                U128(amount.as_yoctonear()),
                window_seconds,
            )
        }

        fn call_as(&mut self, caller: &AccountId) {
            self.activate(caller, NearToken::from_yoctonear(0), Vec::new());
        }

        fn finish(&mut self, id: u64, success: bool) {
            let result = if success {
                PromiseResult::Successful(Vec::new())
            } else {
                PromiseResult::Failed
            };
            self.activate(
                &contract_account(),
                NearToken::from_yoctonear(0),
                vec![result],
            );
            self.contract.on_settled(id);
        }
    }

    fn install(predecessor: &AccountId, deposit: NearToken, now: u64, results: Vec<PromiseResult>) {
        let mut builder = VMContextBuilder::new();
        builder
            .current_account_id(contract_account())
            .signer_account_id(predecessor.clone())
            .predecessor_account_id(predecessor.clone())
            .block_timestamp(now)
            .attached_deposit(deposit)
            .prepaid_gas(Gas::from_tgas(300))
            .account_balance(near(100));
        let context = builder.build();
        if results.is_empty() {
            testing_env!(context);
        } else {
            testing_env!(
                context,
                test_vm_config(),
                RuntimeFeesConfig::test(),
                HashMap::<String, NearToken>::new(),
                results,
            );
        }
    }

    fn paid_to(receipts: &[Receipt], to: &AccountId) -> Vec<NearToken> {
        let mut amounts = Vec::new();
        for receipt in receipts {
            if &receipt.receiver_id != to {
                continue;
            }
            for action in &receipt.actions {
                if let MockAction::Transfer { deposit, .. } = action {
                    amounts.push(*deposit);
                }
            }
        }
        amounts
    }

    fn has_callback(receipts: &[Receipt], method: &str) -> bool {
        let needle = method.as_bytes();
        receipts.iter().any(|receipt| {
            receipt.actions.iter().any(|action| match action {
                MockAction::FunctionCallWeight { method_name, .. } => method_name == needle,
                _ => false,
            })
        })
    }

    fn assert_paid(receipts: &[Receipt], to: &AccountId, amount: NearToken) {
        let amounts = paid_to(receipts, to);
        assert!(
            amounts.contains(&amount),
            "expected transfer of {amount:?} to {to}, receipts {receipts:#?}"
        );
    }

    fn events() -> Vec<String> {
        get_logs()
            .into_iter()
            .filter_map(|line| {
                let json = line.strip_prefix("EVENT_JSON:")?;
                let value: near_sdk::serde_json::Value =
                    near_sdk::serde_json::from_str(json).ok()?;
                value["event"].as_str().map(str::to_string)
            })
            .collect()
    }

    #[test]
    fn create_escrows_exact_amount_and_refunds_unused_storage() {
        let mut harness = Harness::new();
        let amount = near(1);
        let view = harness.create(&alice(), &bob(), amount, WINDOW_15_MIN);

        assert_eq!(view.id, 1);
        assert_eq!(view.sender, alice());
        assert_eq!(view.recipient, bob());
        assert_eq!(view.amount.0, amount.as_yoctonear());
        assert!(view.storage_fee.0 > 0, "storage must be charged");
        assert_eq!(view.status, "pending");
        assert_eq!(view.settling_toward, None);
        assert_eq!(view.window_seconds, WINDOW_15_MIN);
        assert_eq!(view.created_at_ms, START / NS_PER_MS);
        assert_eq!(
            view.expires_at_ms,
            (START + u64::from(WINDOW_15_MIN) * NS_PER_SEC) / NS_PER_MS
        );

        // Read receipts before any later `activate` call replaces the mock.
        let receipts = get_created_receipts();
        let logged = events();
        let buffer = storage_buffer();
        assert!(view.storage_fee.0 <= buffer.as_yoctonear());
        let refund = buffer.as_yoctonear() - view.storage_fee.0;
        assert!(
            refund > 0,
            "the buffer should exceed the bytes actually used"
        );
        assert_paid(&receipts, &alice(), NearToken::from_yoctonear(refund));
        assert!(
            paid_to(&receipts, &bob()).is_empty(),
            "recipient is not paid on create"
        );
        assert_eq!(logged, vec!["create".to_string()]);

        let json = near_sdk::serde_json::to_string(&view).unwrap();
        assert!(json.contains("\"status\":\"pending\""), "{json}");
        assert!(
            json.contains(&format!("\"amount\":\"{}\"", amount.as_yoctonear())),
            "{json}"
        );
    }

    #[test]
    fn storage_buffer_covers_long_account_ids_and_a_second_record() {
        let mut harness = Harness::new();
        let sender: AccountId = format!("{}.near", "a".repeat(59)).parse().unwrap();
        let recipient: AccountId = "b".repeat(64).parse().unwrap();
        let first = harness.create(&sender, &recipient, near(1), WINDOW_1_HOUR);
        let second = harness.create(&sender, &recipient, near(2), WINDOW_24_HOURS);
        let byte_cost = {
            harness.call_as(&alice());
            env::storage_byte_cost().as_yoctonear()
        };
        for view in [&first, &second] {
            let bytes = view.storage_fee.0 / byte_cost;
            assert!(
                bytes > 100,
                "storage measurement looked empty: {bytes} bytes"
            );
            assert!(
                bytes <= u128::from(STORAGE_BUFFER_BYTES),
                "storage used {bytes} bytes, above the {STORAGE_BUFFER_BYTES} byte buffer"
            );
        }
    }

    #[test]
    fn second_transfer_between_the_same_pair_is_independent() {
        let mut harness = Harness::new();
        let first = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        let second = harness.create(&alice(), &bob(), near(2), WINDOW_1_HOUR);
        assert_ne!(first.id, second.id);

        harness.call_as(&bob());
        harness.contract.accept(first.id).detach();
        let accept_receipts = get_created_receipts();
        assert_paid(&accept_receipts, &bob(), near(1));
        assert!(has_callback(&accept_receipts, "on_settled"));
        harness.finish(first.id, true);

        harness.call_as(&alice());
        harness.contract.take_back(second.id).detach();
        let take_receipts = get_created_receipts();
        assert_paid(&take_receipts, &alice(), near(2));
        harness.finish(second.id, true);

        let first = harness.contract.get_transfer(first.id).unwrap();
        let second = harness.contract.get_transfer(second.id).unwrap();
        assert_eq!(first.status, "accepted");
        assert_eq!(second.status, "taken_back");
        assert_eq!(first.amount.0, near(1).as_yoctonear());
        assert_eq!(second.amount.0, near(2).as_yoctonear());

        let page = harness.contract.list_for_account(alice(), 0, 10);
        assert_eq!(page.transfers.len(), 2);
        assert_eq!(page.transfers[0].id, second.id);
        assert!(!page.has_more);
        assert_eq!(page.chain_now_ms, harness.now / NS_PER_MS);
    }

    #[test]
    fn accept_pays_the_recipient_and_blocks_take_back() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(3), WINDOW_24_HOURS);

        harness.call_as(&bob());
        harness.contract.accept(view.id).detach();
        let receipts = get_created_receipts();
        assert_paid(&receipts, &bob(), near(3));
        assert!(paid_to(&receipts, &alice()).is_empty());
        assert_eq!(
            harness.contract.get_transfer(view.id).unwrap().status,
            "settling"
        );
        assert_eq!(
            harness
                .contract
                .get_transfer(view.id)
                .unwrap()
                .settling_toward
                .as_deref(),
            Some("accepted")
        );

        harness.finish(view.id, true);
        let done = harness.contract.get_transfer(view.id).unwrap();
        assert_eq!(done.status, "accepted");
        assert_eq!(done.resolved_at_ms, Some(harness.now / NS_PER_MS));
        assert_eq!(events(), vec!["accepted".to_string()]);

        harness.call_as(&alice());
        let error = panic_message(|| harness.contract.take_back(view.id));
        assert!(error.contains("not pending"), "{error}");
    }

    #[test]
    fn take_back_returns_the_full_amount_and_blocks_accept() {
        let mut harness = Harness::new();
        let amount = NearToken::from_millinear(1500);
        let view = harness.create(&alice(), &bob(), amount, WINDOW_15_MIN);

        harness.call_as(&alice());
        harness.contract.take_back(view.id).detach();
        assert_paid(&get_created_receipts(), &alice(), amount);
        harness.finish(view.id, true);
        assert_eq!(
            harness.contract.get_transfer(view.id).unwrap().status,
            "taken_back"
        );
        assert_eq!(events(), vec!["taken_back".to_string()]);

        harness.call_as(&bob());
        let error = panic_message(|| harness.contract.accept(view.id));
        assert!(error.contains("not pending"), "{error}");
    }

    #[test]
    fn wrong_account_cannot_accept() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        harness.call_as(&carol());
        let error = panic_message(|| harness.contract.accept(view.id));
        assert!(error.contains("Only the recipient"), "{error}");
        harness.call_as(&alice());
        let error = panic_message(|| harness.contract.accept(view.id));
        assert!(error.contains("Only the recipient"), "{error}");
        assert_eq!(
            harness.contract.get_transfer(view.id).unwrap().status,
            "pending"
        );
    }

    #[test]
    fn third_party_cannot_take_back() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        harness.call_as(&carol());
        let error = panic_message(|| harness.contract.take_back(view.id));
        assert!(error.contains("Only the sender"), "{error}");
        harness.call_as(&bob());
        let error = panic_message(|| harness.contract.take_back(view.id));
        assert!(error.contains("Only the sender"), "{error}");
        assert_eq!(
            harness.contract.get_transfer(view.id).unwrap().status,
            "pending"
        );
    }

    #[test]
    fn expiry_returns_the_full_amount_to_the_sender_and_blocks_accept() {
        let mut harness = Harness::new();
        let amount = near(4);
        let view = harness.create(&alice(), &bob(), amount, WINDOW_15_MIN);
        harness.now = START + u64::from(WINDOW_15_MIN) * NS_PER_SEC;

        harness.call_as(&bob());
        let error = panic_message(|| harness.contract.accept(view.id));
        assert!(error.contains("window has ended"), "{error}");

        harness.call_as(&alice());
        let error = panic_message(|| harness.contract.take_back(view.id));
        assert!(error.contains("window has ended"), "{error}");

        harness.call_as(&carol());
        harness.contract.finalize(view.id).detach();
        let receipts = get_created_receipts();
        assert_paid(&receipts, &alice(), amount);
        assert!(
            paid_to(&receipts, &bob()).is_empty(),
            "expiry must not pay the recipient"
        );
        assert!(
            paid_to(&receipts, &carol()).is_empty(),
            "caller is not paid for finalizing"
        );
        harness.finish(view.id, true);

        let done = harness.contract.get_transfer(view.id).unwrap();
        assert_eq!(done.status, "returned");
        assert_eq!(done.amount.0, amount.as_yoctonear());
        assert_eq!(events(), vec!["returned".to_string()]);

        harness.call_as(&bob());
        let error = panic_message(|| harness.contract.accept(view.id));
        assert!(error.contains("not pending"), "{error}");
    }

    #[test]
    fn last_nanosecond_can_still_be_accepted_or_taken_back() {
        let mut harness = Harness::new();
        let pending = harness.create(&alice(), &bob(), near(1), WINDOW_1_HOUR);
        harness.now = START + u64::from(WINDOW_1_HOUR) * NS_PER_SEC - 1;
        harness.call_as(&bob());
        harness.contract.accept(pending.id).detach();
        assert_eq!(
            harness.contract.get_transfer(pending.id).unwrap().status,
            "settling"
        );
        harness.finish(pending.id, true);

        let mut harness = Harness::new();
        let pending = harness.create(&alice(), &bob(), near(1), WINDOW_1_HOUR);
        harness.now = START + u64::from(WINDOW_1_HOUR) * NS_PER_SEC - 1;
        harness.call_as(&alice());
        harness.contract.take_back(pending.id).detach();
        assert_paid(&get_created_receipts(), &alice(), near(1));
    }

    #[test]
    fn finalize_before_expiry_is_rejected() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_24_HOURS);
        harness.now = START + u64::from(WINDOW_24_HOURS) * NS_PER_SEC - 1;
        harness.call_as(&alice());
        let error = panic_message(|| harness.contract.finalize(view.id));
        assert!(error.contains("window is still open"), "{error}");
        assert_eq!(
            harness.contract.get_transfer(view.id).unwrap().status,
            "pending"
        );
    }

    #[test]
    fn failed_settlement_restores_pending_so_it_can_be_accepted() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        harness.call_as(&bob());
        harness.contract.accept(view.id).detach();
        harness.finish(view.id, false);
        let restored = harness.contract.get_transfer(view.id).unwrap();
        assert_eq!(restored.status, "pending");
        assert_eq!(restored.settling_toward, None);
        assert_eq!(events(), vec!["settle_failed".to_string()]);

        harness.call_as(&bob());
        harness.contract.accept(view.id).detach();
        harness.finish(view.id, true);
        assert_eq!(
            harness.contract.get_transfer(view.id).unwrap().status,
            "accepted"
        );
    }

    #[test]
    fn cannot_settle_twice_while_the_first_receipt_is_in_flight() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        harness.call_as(&alice());
        harness.contract.take_back(view.id).detach();
        let error = panic_message(|| harness.contract.take_back(view.id));
        assert!(error.contains("already being settled"), "{error}");
    }

    #[test]
    fn outsider_cannot_call_the_settlement_callback() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        harness.call_as(&carol());
        let error = panic_message(|| harness.contract.on_settled(view.id));
        assert!(error.contains("Only the contract"), "{error}");
    }

    #[test]
    fn create_rejects_bad_inputs_and_a_short_deposit() {
        let mut harness = Harness::new();
        let amount = near(1);

        harness.call_as(&alice());
        let error = panic_message(|| {
            harness
                .contract
                .create(alice(), U128(amount.as_yoctonear()), WINDOW_15_MIN);
        });
        assert!(error.contains("someone else"), "{error}");

        let error = panic_message(|| {
            harness
                .contract
                .create(bob(), U128(amount.as_yoctonear()), 60);
        });
        assert!(error.contains("15 minutes"), "{error}");

        let error = panic_message(|| {
            harness.contract.create(
                bob(),
                U128(NearToken::from_millinear(0).as_yoctonear()),
                WINDOW_15_MIN,
            );
        });
        assert!(error.contains("minimum"), "{error}");

        let error = panic_message(|| {
            harness.create_with_deposit(&alice(), &bob(), amount, WINDOW_15_MIN, amount);
        });
        assert!(error.contains("contract storage"), "{error}");
    }

    #[test]
    fn config_lists_the_three_windows_and_history_paginates() {
        let mut harness = Harness::new();
        harness.call_as(&alice());
        let config = harness.contract.get_config();
        assert_eq!(config.standard, "takeback");
        assert_eq!(config.version, "1.0.0");
        assert_eq!(
            config.windows_seconds,
            vec![WINDOW_15_MIN, WINDOW_1_HOUR, WINDOW_24_HOURS]
        );
        assert_eq!(config.min_amount.0, MIN_AMOUNT.as_yoctonear());
        assert!(config.storage_buffer.0 > 0);

        for _ in 0..3 {
            harness.create(
                &alice(),
                &bob(),
                NearToken::from_millinear(10),
                WINDOW_15_MIN,
            );
        }
        let page = harness.contract.list_for_account(bob(), 0, 2);
        assert_eq!(page.transfers.len(), 2);
        assert!(page.has_more);
        assert_eq!(page.transfers[0].id, 3);
        let rest = harness.contract.list_for_account(bob(), 2, 2);
        assert_eq!(rest.transfers.len(), 1);
        assert!(!rest.has_more);
        assert!(harness
            .contract
            .list_for_account(carol(), 0, 20)
            .transfers
            .is_empty());
    }

    #[test]
    fn attached_deposit_is_rejected_on_settlement_calls() {
        let mut harness = Harness::new();
        let view = harness.create(&alice(), &bob(), near(1), WINDOW_15_MIN);
        harness.activate(&bob(), near(1), Vec::new());
        let error = panic_message(|| harness.contract.accept(view.id));
        assert!(error.contains("Do not attach"), "{error}");
    }

    fn panic_message<T>(f: impl FnOnce() -> T) -> String {
        let err = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
            Ok(_) => panic!("expected a panic"),
            Err(err) => err,
        };
        if let Some(message) = err.downcast_ref::<&str>() {
            (*message).to_string()
        } else if let Some(message) = err.downcast_ref::<String>() {
            message.clone()
        } else {
            panic!("panic payload was not a string");
        }
    }
}
