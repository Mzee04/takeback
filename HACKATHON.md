# Takeback — NEAR Hackathon 2026

Takeback is a NEAR payment the recipient receives only if they accept it. Until they do, the sender can take the full amount back. If the window ends with no acceptance, the money returns to the sender. A wrong account does not get paid because time ran out.

This is not a delayed auto-release send. Products in that category hold funds and then pay the recipient when a timer ends. Takeback does the opposite: expiry pays the sender.

## Where to look

| Path | What it is |
| --- | --- |
| `contract/` | Rust contract, near-sdk 5.30. Native NEAR only. |
| `web/` | Vite, React, TypeScript, NEAR Wallet Selector with Meteor and MyNearWallet. |
| `README.md` | Run, deploy, and the three testnet paths. |
| `scripts/deploy-testnet.sh` | Build and deploy. It does not contain a key. |

## Contract rules

- `create` escrows an exact amount. The caller also attaches a storage buffer; unused buffer is refunded in that transaction, and the bytes the record uses stay in the contract.
- `accept` can be called only by the recipient, only while the window is open. It is final.
- `take_back` can be called only by the sender, only while the window is open. The full payment returns.
- `finalize` can be called by anyone after the window. It returns the full payment to the sender, never to the recipient.
- A second payment between the same two accounts is a new id.

Windows are 15 minutes, 1 hour, and 24 hours. There is no owner key and no admin withdrawal.

## Try it

Follow the README to deploy to testnet, set `VITE_CONTRACT_ID`, and run the app. Then:

1. **Accept.** Sender creates a payment. Recipient clicks Accept. Take back is no longer available.
2. **Take back.** Sender creates a payment and clicks Take back before the recipient accepts. The recipient can no longer accept it.
3. **Expiry.** Sender creates a 15-minute payment and nobody accepts. After the window, either account clicks Return. The sender is paid, not the recipient.

`cargo test` in `contract/` covers those paths, including the wrong account, a third party, and a second transfer between the same pair.

NEP-141 tokens are not in this version. A failed fungible-token handoff would be a second way for funds to get stuck, so v1 stays on native NEAR.
