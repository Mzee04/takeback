/** Live testnet deployment. Override with VITE_CONTRACT_ID if you deploy your own. */
const DEFAULT_CONTRACT_ID = "takeback-f87890.testnet";

const rawContractId = import.meta.env.VITE_CONTRACT_ID?.trim() || DEFAULT_CONTRACT_ID;

export const contractId = rawContractId.length > 0 ? rawContractId : null;

export const rpcUrl =
  import.meta.env.VITE_NEAR_RPC_URL?.trim() || "https://test.rpc.fastnear.com";

export const explorerUrl = "https://testnet.nearblocks.io";

export const networkId = "testnet";
