import { contractId, rpcUrl } from "./config";
import type { AccountPage, ContractConfig } from "./types";

function encodeArgs(args: object): string {
  const bytes = new TextEncoder().encode(JSON.stringify(args));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function explainError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const panic = raw.match(/Smart contract panicked: ([^\n]+)/);
  if (panic?.[1]) return panic[1].replace(/^assertion failed: /i, "");
  if (/user rejected|user cancelled|user canceled|closed the prompt|User closed/i.test(raw)) {
    return "The wallet closed before approving.";
  }
  if (/does not exist|Account does not exist|unknown account/i.test(raw)) {
    return contractId
      ? `No account named ${contractId} is on testnet yet. Deploy Takeback, then set VITE_CONTRACT_ID.`
      : "That account was not found on testnet.";
  }
  if (/MethodNotFound|method not found|Contract method is not found/i.test(raw)) {
    return "That account does not expose the Takeback methods. Check the contract id and that new() was called.";
  }
  if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) {
    return "Could not reach the testnet RPC.";
  }
  return raw.length > 320 ? `${raw.slice(0, 320)}…` : raw;
}

export function readTxHash(outcome: unknown): string | null {
  if (!outcome || typeof outcome !== "object") return null;
  const transaction = (outcome as { transaction?: { hash?: unknown } }).transaction;
  const hash = transaction?.hash;
  if (typeof hash === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,64}$/.test(hash)) return hash;
  return null;
}

export function executionFailure(outcome: unknown): string | null {
  if (!outcome || typeof outcome !== "object") return null;
  const record = outcome as {
    status?: { Failure?: { error_message?: string } } | string;
    receipts_outcome?: Array<{
      outcome?: { status?: { Failure?: { error_message?: string } } };
    }>;
  };
  if (typeof record.status === "object" && record.status.Failure?.error_message) {
    return explainError(new Error(record.status.Failure.error_message));
  }
  for (const receipt of record.receipts_outcome ?? []) {
    const message = receipt.outcome?.status?.Failure?.error_message;
    if (message) return explainError(new Error(message));
  }
  return null;
}

export async function viewCall<T>(method: string, args: object): Promise<T> {
  if (!contractId) {
    throw new Error("Set VITE_CONTRACT_ID to your testnet contract account.");
  }
  let response: Response;
  try {
    response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "takeback",
        method: "query",
        params: {
          request_type: "call_function",
          account_id: contractId,
          method_name: method,
          args_base64: encodeArgs(args),
          finality: "optimistic",
        },
      }),
    });
  } catch (error) {
    throw new Error(explainError(error));
  }
  if (!response.ok) {
    throw new Error(`The testnet RPC responded with ${response.status}.`);
  }
  const body = (await response.json()) as {
    error?: { message?: string; data?: unknown };
    result?: { result?: number[] };
  };
  if (body.error) {
    const detail = typeof body.error.data === "string" ? body.error.data : body.error.message;
    throw new Error(detail || "The testnet RPC rejected the query.");
  }
  const bytes = new Uint8Array(body.result?.result ?? []);
  const text = new TextDecoder().decode(bytes);
  if (!text) throw new Error("The contract returned an empty result.");
  return JSON.parse(text) as T;
}

export function fetchConfig(): Promise<ContractConfig> {
  return viewCall<ContractConfig>("get_config", {});
}

export function fetchAccount(accountId: string, skip: number, limit: number): Promise<AccountPage> {
  return viewCall<AccountPage>("list_for_account", {
    account_id: accountId,
    skip,
    limit,
  });
}
