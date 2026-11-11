import { actionCreators, setupWalletSelector } from "@near-wallet-selector/core";
import type { WalletSelector } from "@near-wallet-selector/core";
import { setupMeteorWallet } from "@near-wallet-selector/meteor-wallet";
import { setupModal } from "@near-wallet-selector/modal-ui";
import type { WalletSelectorModal } from "@near-wallet-selector/modal-ui";
import { setupMyNearWallet } from "@near-wallet-selector/my-near-wallet";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { contractId, networkId, rpcUrl } from "./config";
import { executionFailure, explainError, readTxHash } from "./rpc";

type WalletTools = {
  selector: WalletSelector;
  modal: WalletSelectorModal;
};

let loading: Promise<WalletTools> | null = null;

function loadWallet(): Promise<WalletTools> {
  if (!loading) {
    loading = (async () => {
      const selector = await setupWalletSelector({
        network: {
          networkId,
          nodeUrl: rpcUrl,
          helperUrl: "https://helper.testnet.near.org",
          explorerUrl: "https://testnet.nearblocks.io",
          indexerUrl: "https://test.api.fastnear.com/v0",
        },
        languageCode: "en",
        modules: [setupMeteorWallet(), setupMyNearWallet()],
      });
      const modal = setupModal(selector, {
        theme: "light",
        description: "Sign in with a testnet account to send or accept a payment.",
      });
      return { selector, modal };
    })().catch((error: unknown) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

type WalletContextValue = {
  ready: boolean;
  accountId: string | null;
  error: string | null;
  connect: () => void;
  disconnect: () => Promise<void>;
  callContract: (
    method: string,
    args: object,
    depositYocto: bigint,
    gasTgas: number,
  ) => Promise<string | null>;
};

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tools, setTools] = useState<WalletTools | null>(null);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    loadWallet()
      .then((loaded) => {
        if (!active) return;
        setTools(loaded);
        const apply = () => {
          const accounts = loaded.selector.store.getState().accounts;
          const activeAccount = accounts.find((account) => account.active) ?? accounts[0];
          setAccountId(activeAccount?.accountId ?? null);
        };
        apply();
        const subscription = loaded.selector.store.observable.subscribe(apply);
        unsubscribe = () => subscription.unsubscribe();
        setReady(true);
      })
      .catch((loadError: unknown) => {
        if (!active) return;
        setError(explainError(loadError));
        setReady(true);
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const connect = useCallback(() => {
    setError(null);
    tools?.modal.show();
  }, [tools]);

  const disconnect = useCallback(async () => {
    if (!tools) return;
    const wallet = await tools.selector.wallet();
    await wallet.signOut();
    setAccountId(null);
  }, [tools]);

  const callContract = useCallback(
    async (method: string, args: object, depositYocto: bigint, gasTgas: number) => {
      if (!tools || !accountId) throw new Error("Connect a wallet first.");
      if (!contractId) throw new Error("Set VITE_CONTRACT_ID to your testnet contract account.");
      const wallet = await tools.selector.wallet();
      const outcome = await wallet.signAndSendTransaction({
        signerId: accountId,
        receiverId: contractId,
        actions: [
          actionCreators.functionCall(
            method,
            args,
            BigInt(gasTgas) * 1_000_000_000_000n,
            depositYocto,
          ),
        ],
      });
      const failure = executionFailure(outcome);
      if (failure) throw new Error(failure);
      return readTxHash(outcome);
    },
    [accountId, tools],
  );

  const value = useMemo<WalletContextValue>(
    () => ({ ready, accountId, error, connect, disconnect, callContract }),
    [accountId, callContract, connect, disconnect, error, ready],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const value = useContext(WalletContext);
  if (!value) throw new Error("useWallet must be used inside WalletProvider");
  return value;
}
