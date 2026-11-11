# Takeback

Takeback is a NEAR payment you can still take back until the other person accepts it.

You choose a recipient, an amount, and a window (15 minutes, 1 hour, or 24 hours). The NEAR moves into the Takeback contract and sits there as a pending payment. It is not in the recipient’s wallet. While the window is open, you can take the full amount back. The recipient can accept, and that is final. If the window ends with no acceptance, anyone can finalize the payment and the full amount returns to you.

Expiry never pays the recipient. A mistyped account does not receive the money because time ran out.

## How this differs from a normal NEAR transfer

A normal transfer is final in the same transaction. The recipient’s balance increases immediately, and there is nothing to accept or undo. Takeback moves the funds into an escrow first. The recipient’s balance changes only if they accept.

## How this differs from a delayed auto-release send

Some NEAR apps hold a payment and then release it to the recipient when a timer ends. The recipient does not have to do anything; waiting is enough. Takeback is the other rule. The recipient is paid only by an explicit accept. When the timer ends, the contract returns the funds to the sender. Take back is not a delay before an automatic payout.

## Statuses

| What you see | Meaning |
| --- | --- |
| Pending | In the contract. The sender can take it back. The recipient can accept. |
| Accepting / Taking back / Returning | The transfer receipt is in flight. |
| Accepted | The recipient has the NEAR. Final. |
| Taken back | The sender took it back before acceptance. |
| Returned | The window ended and the NEAR went back to the sender. |

The amount you enter is the amount that moves. Gas is paid by the wallet, outside that amount. Creating a payment also attaches a storage buffer (2,000 bytes, currently 0.02 NEAR). The contract keeps only the bytes that record uses and refunds the rest of the buffer in the same transaction. Taking a payment back or finalizing it returns the full payment. The storage already used by the record stays in the contract so the history can be read without an indexer.

## Contract

Native NEAR only. NEP-141 tokens are not escrowed in this version: a fungible-token transfer can fail when the recipient is not storage-registered, and that is a second way for a payment to get stuck. v1 keeps one asset path and tests it.

There is no owner and no method that can redirect funds to a third party.

| Method | Who | Deposit |
| --- | --- | --- |
| `new` | Once, at deploy | 0 |
| `create(recipient, amount, window_seconds)` | Sender | Payment + storage buffer |
| `accept(id)` | Recipient, before expiry | 0 |
| `take_back(id)` | Sender, before expiry | 0 |
| `finalize(id)` | Anyone, after expiry | 0 |
| `get_config`, `get_transfer`, `list_for_account` | Anyone | view calls |

`amount` is yoctoNEAR, as a string. `window_seconds` must be `900`, `3600`, or `86400`. The minimum payment is 0.001 NEAR. You cannot pay yourself.

Settlement updates state to `settling`, transfers the NEAR, then `on_settled` records the outcome. If the transfer receipt fails, the payment goes back to pending instead of being marked final.

Events use the NEP-297 prefix `EVENT_JSON:` with standard `takeback` and version `1.0.0`: `create`, `settle_started`, `accepted`, `taken_back`, `returned`, `settle_failed`.

## Run the tests

Rust 1.95 or newer (stable is fine). From the repo root:

```bash
cd contract
cargo test
```

The tests cover create, accept, take back, expiry refund, take back after accept, accept after take back, accept after expiry, the wrong account, a third party, a second payment between the same pair, a short deposit, and the storage buffer.

## Build the contract

Preferred, with [cargo-near](https://github.com/near/cargo-near):

```bash
cd contract
cargo near build non-reproducible-wasm
```

The wasm is written under `contract/target/near/`. Without cargo-near:

```bash
cd contract
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
```

That file is `contract/target/wasm32-unknown-unknown/release/takeback.wasm`.

## Deploy to testnet

Install [near-cli-rs](https://docs.near.org/tools/cli). Nothing in this repo is a key, and the app is not pointed at a deployed contract until you set one.

Create a testnet account, then a contract account with enough NEAR for the code (the release wasm is about 200 KB, a little under 2 NEAR of storage, so fund the contract account with at least 4 NEAR):

```bash
near account create-account sponsor-by-faucet-service yourname.testnet \
  autogenerate-new-keypair save-to-keychain network-config testnet create

near account create-account fund-myself takeback.yourname.testnet '4 NEAR' \
  autogenerate-new-keypair save-to-keychain \
  sign-as yourname.testnet network-config testnet sign-with-keychain send
```

Deploy and initialize:

```bash
scripts/deploy-testnet.sh takeback.yourname.testnet
```

The script builds the wasm and runs:

```bash
near contract deploy takeback.yourname.testnet \
  use-file <path-to-takeback.wasm> \
  with-init-call new json-args '{}' \
  prepaid-gas '30 Tgas' attached-deposit '0 NEAR' \
  network-config testnet sign-with-keychain send
```

If the account already has Takeback state and you are only replacing code that still matches that state, deploy again with `without-init-call` instead of `with-init-call`. `new` panics once the contract is initialized.

Check it:

```bash
near contract call-function as-read-only takeback.yourname.testnet get_config \
  json-args '{}' network-config testnet now
```

`storage_buffer` is the yoctoNEAR string the wallet should add on top of the payment. At the current storage price that is 0.02 NEAR.

## Run the app

```bash
cd web
cp .env.example .env
```

Set `VITE_CONTRACT_ID` to the account you deployed, for example `takeback.yourname.testnet`. Leave it empty and the app still opens, with a notice that it is not pointed at a contract. It does not invent balances or transaction hashes.

```bash
npm install
npm run dev
```

The dev server listens on port 4287. Wallet choices are Meteor and MyNearWallet, on testnet. Sign-in does not create a function-call access key, because the deposit on create is the payment itself and has to come from a full access key.

`VITE_NEAR_RPC_URL` defaults to `https://test.rpc.fastnear.com`.

## Try the three paths

Use two testnet accounts. Below, the contract account is `$C`, the sender is `alice.testnet`, and the recipient is `bob.testnet`. The same calls are what the app buttons send. One NEAR is `1000000000000000000000000` yoctoNEAR. Attach the payment plus the storage buffer from `get_config` (0.02 NEAR with the current byte price).

### Accept

Alice creates a payment. Bob accepts it. Alice can no longer take it back.

```bash
near contract call-function as-transaction "$C" create \
  json-args '{"recipient":"bob.testnet","amount":"1000000000000000000000000","window_seconds":900}' \
  prepaid-gas '80 Tgas' attached-deposit '1.02 NEAR' \
  sign-as alice.testnet network-config testnet sign-with-keychain send

near contract call-function as-transaction "$C" accept \
  json-args '{"id":1}' \
  prepaid-gas '100 Tgas' attached-deposit '0 NEAR' \
  sign-as bob.testnet network-config testnet sign-with-keychain send
```

In the app, Bob’s Incoming list shows Accept. After it confirms, the payment moves to Closed as Accepted.

### Take back

Alice creates another payment and takes it back before Bob accepts. Bob can no longer accept that id.

```bash
near contract call-function as-transaction "$C" create \
  json-args '{"recipient":"bob.testnet","amount":"1000000000000000000000000","window_seconds":3600}' \
  prepaid-gas '80 Tgas' attached-deposit '1.02 NEAR' \
  sign-as alice.testnet network-config testnet sign-with-keychain send

near contract call-function as-transaction "$C" take_back \
  json-args '{"id":2}' \
  prepaid-gas '100 Tgas' attached-deposit '0 NEAR' \
  sign-as alice.testnet network-config testnet sign-with-keychain send
```

In the app, Alice uses Take back on the outgoing card. The card asks for a confirmation, then the full amount is returned.

### Expiry refund

Alice creates a 15-minute payment and neither person accepts or takes it back. The contract does not pay Bob when the timer ends. After the window, either account calls `finalize`. The NEAR goes to Alice.

```bash
near contract call-function as-transaction "$C" create \
  json-args '{"recipient":"bob.testnet","amount":"1000000000000000000000000","window_seconds":900}' \
  prepaid-gas '80 Tgas' attached-deposit '1.02 NEAR' \
  sign-as alice.testnet network-config testnet sign-with-keychain send

# after 15 minutes
near contract call-function as-transaction "$C" finalize \
  json-args '{"id":3}' \
  prepaid-gas '100 Tgas' attached-deposit '0 NEAR' \
  sign-as bob.testnet network-config testnet sign-with-keychain send
```

In the app, a pending card whose window has closed replaces Accept and Take back with Return to me (for the sender) or Return to sender (for the recipient). The shortest window is 15 minutes, because those three presets are the only ones the contract allows.

List what an account can see:

```bash
near contract call-function as-read-only "$C" list_for_account \
  json-args '{"account_id":"alice.testnet","skip":0,"limit":20}' \
  network-config testnet now
```

## Project layout

```
contract/     Rust crate and unit tests
web/          Vite + React + TypeScript app
scripts/      Testnet deploy script
HACKATHON.md  One-page brief
```

See `HACKATHON.md` for the short judging notes.
