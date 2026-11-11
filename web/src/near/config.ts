const rawContractId = import.meta.env.VITE_CONTRACT_ID?.trim() ?? "";

export const contractId = rawContractId.length > 0 ? rawContractId : null;

export const rpcUrl =
  import.meta.env.VITE_NEAR_RPC_URL?.trim() || "https://test.rpc.fastnear.com";

export const explorerUrl = "https://testnet.nearblocks.io";

export const networkId = "testnet";
