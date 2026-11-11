#!/usr/bin/env bash
# Build Takeback and deploy it to a NEAR testnet account you already control.
# No key is read from this repository. near-cli signs with your OS keychain.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ACCOUNT="${1:-${CONTRACT_ID:-}}"

if [[ -z "$ACCOUNT" ]]; then
  echo "Usage: scripts/deploy-testnet.sh <contract-account.testnet>"
  echo "Example: scripts/deploy-testnet.sh takeback.yourname.testnet"
  exit 1
fi

cd "$ROOT/contract"

if command -v cargo-near >/dev/null 2>&1; then
  if cargo near build non-reproducible-wasm; then
    :
  else
    echo "cargo near build non-reproducible-wasm failed; trying cargo near build"
    cargo near build
  fi
  WASM="$(find target/near -name '*.wasm' -print -quit)"
else
  echo "cargo-near is not installed; building with cargo. Install cargo-near for the smaller optimized artifact."
  rustup target add wasm32-unknown-unknown
  cargo build --release --target wasm32-unknown-unknown
  WASM="target/wasm32-unknown-unknown/release/takeback.wasm"
fi

if [[ -z "${WASM}" || ! -f "$WASM" ]]; then
  echo "Could not find the wasm artifact."
  exit 1
fi

WASM_PATH="$(cd "$(dirname "$WASM")" && pwd)/$(basename "$WASM")"
echo "Built ${WASM_PATH}"

DEPLOY=(
  near contract deploy "$ACCOUNT"
  use-file "$WASM_PATH"
  with-init-call new
  json-args '{}'
  prepaid-gas '30 Tgas'
  attached-deposit '0 NEAR'
  network-config testnet
  sign-with-keychain
  send
)

if ! command -v near >/dev/null 2>&1; then
  echo "near-cli-rs is not installed. After installing it, deploy with:"
  printf ' %q' "${DEPLOY[@]}"
  echo
  exit 1
fi

"${DEPLOY[@]}"
echo
echo "Set this in web/.env and restart the dev server:"
echo "VITE_CONTRACT_ID=${ACCOUNT}"
