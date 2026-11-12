# Takeback

A normal NEAR transfer is final in one transaction. Send it to the wrong account and the money is gone.

Takeback is the undo button crypto never had. You send a payment that waits for the recipient to accept it. Until they do, you can take it back. If they never accept, it comes back to you. Waiting does not pay the other person.

This is not a delayed auto-release. Those products hold funds and then pay the recipient when a timer ends. Takeback pays the recipient only if they accept. When the window ends, a permissionless `finalize` returns the full amount to the sender.

## Try it

The hosted demo is published by GitHub Actions to [https://mzee04.github.io/takeback/](https://mzee04.github.io/takeback/) after Pages is set to deploy from GitHub Actions. Locally, `npm run dev` in `web/` talks to the same contract with no env file.

Do this:

1. Open the demo and connect a testnet wallet. Meteor and MyNearWallet are in the selector. Use a full-access key. The deposit is the payment.
2. Enter another testnet account, an amount of at least 0.001 NEAR, and a window. 15 minutes is the default.
3. Create the pending payment. The wallet asks for the amount plus a 0.02 NEAR storage buffer. Unused buffer comes back in that transaction. The NEAR is in the contract, not in the recipient’s wallet.
4. On the recipient account, open Incoming and Accept. That payment is final, and Take back is gone.
5. Or, on the sender account, open Outgoing and Take back before they accept. The full amount returns, and they can no longer accept it.
6. Or do neither. When the window closes, the card says the window is closed. Either account presses Return. The sender receives the NEAR. The recipient does not.

You can watch the same three outcomes already on chain. Each payment below is 0.1 NEAR from `takeback-f87890.testnet` to `tbrecv-f87890.testnet`.

## Contract

`takeback-f87890.testnet` on NEAR testnet.

[Account on NearBlocks](https://testnet.nearblocks.io/address/takeback-f87890.testnet)

`get_config` returns standard `takeback`, version `1.0.0`, windows of 900, 3600, and 86400 seconds, a minimum of 0.001 NEAR, and a storage buffer of 0.02 NEAR.

## Transactions

| What | Id | Transaction |
| --- | --- | --- |
| Deploy and `new` | | [Q7GHfpEk8u8o1G1dESN3kzLQRLdq3dubqojLXbXAHUS](https://testnet.nearblocks.io/txns/Q7GHfpEk8u8o1G1dESN3kzLQRLdq3dubqojLXbXAHUS) |
| Create, 15-minute window | 1 | [8DFzaUiEGdXo7U91VaQPvpNztPeW1nKxtKK66gHiKWDp](https://testnet.nearblocks.io/txns/8DFzaUiEGdXo7U91VaQPvpNztPeW1nKxtKK66gHiKWDp) |
| Create, then accept | 2 | [41mbzGMxvMgwQMZC8LyccjSfu8mPsCbkzUEfwtswS2jG](https://testnet.nearblocks.io/txns/41mbzGMxvMgwQMZC8LyccjSfu8mPsCbkzUEfwtswS2jG) |
| Accept by `tbrecv-f87890.testnet` | 2 | [HxEfDqfEqah1zvZpFqUCvu2sdeDVXWuRKKPfChtKTBSq](https://testnet.nearblocks.io/txns/HxEfDqfEqah1zvZpFqUCvu2sdeDVXWuRKKPfChtKTBSq) |
| Create, then take back | 3 | [8nVUroC8VUg5p8rj4ySDm2xq73eAyPphY64T2iuj2oVJ](https://testnet.nearblocks.io/txns/8nVUroC8VUg5p8rj4ySDm2xq73eAyPphY64T2iuj2oVJ) |
| Take back by the sender | 3 | [H7oGZ8WDgV14UGenZ1zvapgsoQbPpfSVgxaWMPqauij2](https://testnet.nearblocks.io/txns/H7oGZ8WDgV14UGenZ1zvapgsoQbPpfSVgxaWMPqauij2) |
| `finalize` after the 15-minute window, called by the recipient | 1 | [2VsrfGtw4oV5ziQdNNNxYEWEYQR5fxvZPjR3DVuWz752](https://testnet.nearblocks.io/txns/2VsrfGtw4oV5ziQdNNNxYEWEYQR5fxvZPjR3DVuWz752) |

What was read back on chain:

- Payment 2 is `accepted`. `tbrecv-f87890.testnet` had 10.00 NEAR available before these calls and 10.10 NEAR after accept.
- Payment 3 is `taken_back`. The recipient balance stayed 10.10 NEAR. That 0.1 NEAR was not paid to them.
- Payment 1 is `returned`. `finalize` was sent by the recipient after the window. Their balance was still 10.10 NEAR afterward, so the expired payment was not paid to them. The sender of these three payments is the contract account, so the returned 0.1 NEAR is a transfer back onto that same account.

NEAR explorer copies of the same transactions:

- [Deploy](https://explorer.testnet.near.org/transactions/Q7GHfpEk8u8o1G1dESN3kzLQRLdq3dubqojLXbXAHUS)
- [Create 1](https://explorer.testnet.near.org/transactions/8DFzaUiEGdXo7U91VaQPvpNztPeW1nKxtKK66gHiKWDp)
- [Create 2](https://explorer.testnet.near.org/transactions/41mbzGMxvMgwQMZC8LyccjSfu8mPsCbkzUEfwtswS2jG)
- [Accept 2](https://explorer.testnet.near.org/transactions/HxEfDqfEqah1zvZpFqUCvu2sdeDVXWuRKKPfChtKTBSq)
- [Create 3](https://explorer.testnet.near.org/transactions/8nVUroC8VUg5p8rj4ySDm2xq73eAyPphY64T2iuj2oVJ)
- [Take back 3](https://explorer.testnet.near.org/transactions/H7oGZ8WDgV14UGenZ1zvapgsoQbPpfSVgxaWMPqauij2)
- [Finalize 1](https://explorer.testnet.near.org/transactions/2VsrfGtw4oV5ziQdNNNxYEWEYQR5fxvZPjR3DVuWz752)

## How it works

The contract has no owner and no method that withdraws to anyone except the sender or the recipient of that payment.

| Call | Who | What you see |
| --- | --- | --- |
| `create(recipient, amount, window_seconds)` | Sender. Attach the amount plus the storage buffer. | Status `pending`. The amount is the exact yoctoNEAR string you passed. |
| `accept(id)` | Recipient, before `expires_at`. Deposit 0. | Status `accepted`. Final. |
| `take_back(id)` | Sender, before `expires_at`. Deposit 0. | Status `taken_back`. The full amount returns to the sender. |
| `finalize(id)` | Anyone, at or after `expires_at`. Deposit 0. | Status `returned`. The full amount returns to the sender. |

`window_seconds` must be 900, 3600, or 86400. You cannot pay yourself. The minimum is 0.001 NEAR.

Accept, take back, and finalize set the payment to `settling`, transfer the NEAR, then `on_settled` records the result. If the transfer receipt fails, the payment goes back to `pending` instead of being marked final.

Storage for the record stays in the contract so `list_for_account` can show history without an indexer. Gas is paid by the signer, not subtracted from the escrowed amount.

Events are NEP-297 `EVENT_JSON` lines with standard `takeback` and version `1.0.0`: `create`, `settle_started`, `accepted`, `taken_back`, `returned`, `settle_failed`.

Native NEAR only. NEP-141 is not escrowed. A fungible-token transfer can fail when the recipient has no storage deposit, which would be a second way for a payment to get stuck.

## Tests

`cargo test` in `contract/` runs 16 unit tests. They cover create, the storage refund, accept, take back, expiry then `finalize`, take back after accept, accept after take back, accept after expiry, the wrong account, a third party, a second payment between the same pair, a short deposit, and the storage buffer on 64-character account ids.

On testnet, accept, take back, and finalize were executed against `takeback-f87890.testnet` and read back with `get_transfer` and `list_for_account`. The 15-minute preset is the shortest window the contract allows. `cargo test` also covers expiry without waiting, plus the wrong account, a third party, and a second payment between the same pair.

## Run locally

Requirements: Node 22, Rust stable (1.95 or newer).

```bash
cd web
npm install
npm run dev
```

Open http://127.0.0.1:4287/ . The dev server uses base `/`. The production build uses base `/takeback/` so GitHub Pages project hosting resolves assets.

```bash
cd contract
cargo test
```

To deploy your own copy, create two testnet accounts with the faucet, fund the contract account with at least 4 NEAR (the wasm locks about 1.97 NEAR for code), and run:

```bash
scripts/deploy-testnet.sh your-contract.testnet
```

That script builds the wasm and calls `new`. It reads no key from this repo. Keys stay in your keychain. Then set `VITE_CONTRACT_ID` in `web/.env` if you do not want the default `takeback-f87890.testnet`.

Build the wasm without deploying:

```bash
cd contract
cargo near build non-reproducible-wasm
```

Without cargo-near:

```bash
cd contract
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
```

The file is `contract/target/wasm32-unknown-unknown/release/takeback.wasm`.

## Hackathon

Development for the NEAR Hackathon ends 14 Nov 2026, 23:59 UTC.

Takeback fits the Real-World Money track (`realworld`): a person-to-person payment a sender can still undo, instead of a transfer that is permanent the moment it is sent. It does not use NEAR Intents or a stablecoin. The asset in this version is native NEAR.

It is not an agent spending-policy wallet, and it is not named Recall.

## Pages

`.github/workflows/pages.yml` builds `web/` on every push to `main` and deploys `web/dist` with `VITE_CONTRACT_ID=takeback-f87890.testnet`. In the GitHub repo, set Pages to GitHub Actions. The site is then [https://mzee04.github.io/takeback/](https://mzee04.github.io/takeback/).
