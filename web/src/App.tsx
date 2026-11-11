import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PaymentCard } from "@/components/PaymentCard";
import { SendForm } from "@/components/SendForm";
import { contractId, explorerUrl } from "@/near/config";
import { shortAccount } from "@/near/money";
import { explainError, fetchAccount, fetchConfig } from "@/near/rpc";
import type { ContractConfig, Transfer } from "@/near/types";
import { useWallet, WalletProvider } from "@/near/wallet";

type Note = { text: string; hash: string | null };
type Tab = "send" | "incoming" | "outgoing" | "closed";

function Mark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className="size-8">
      <rect width="32" height="32" rx="8" fill="currentColor" />
      <path
        d="M20 10v6.5a4.5 4.5 0 0 1-4.5 4.5H12"
        fill="none"
        stroke="var(--background)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M14.5 17.5 11 21l3.5 3.5"
        fill="none"
        stroke="var(--background)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AppShell() {
  const wallet = useWallet();
  const [tab, setTab] = useState<Tab>("send");
  const [config, setConfig] = useState<ContractConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [clock, setClock] = useState<{ chainNowMs: number; fetchedAt: number } | null>(null);
  const [tick, setTick] = useState(() => Date.now());
  const [note, setNote] = useState<Note | null>(null);
  const requestId = useRef(0);
  const transfersRef = useRef(transfers);
  transfersRef.current = transfers;

  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!contractId) return;
    let cancelled = false;
    fetchConfig()
      .then((next) => {
        if (cancelled) return;
        if (next.standard !== "takeback") {
          setConfig(null);
          setConfigError("That account is not a Takeback contract.");
          return;
        }
        setConfig(next);
        setConfigError(null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setConfigError(explainError(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadPayments = useCallback(
    async (mode: "reset" | "more") => {
      if (!contractId || !wallet.accountId) {
        setTransfers([]);
        setHasMore(false);
        return;
      }
      const request = ++requestId.current;
      setListLoading(true);
      try {
        const skip = mode === "more" ? transfersRef.current.length : 0;
        const page = await fetchAccount(wallet.accountId, skip, 20);
        if (request !== requestId.current) return;
        setClock({ chainNowMs: page.chain_now_ms, fetchedAt: Date.now() });
        setTransfers((current) => (mode === "more" ? [...current, ...page.transfers] : page.transfers));
        setHasMore(page.has_more);
        setListError(null);
      } catch (error) {
        if (request !== requestId.current) return;
        setListError(explainError(error));
      } finally {
        if (request === requestId.current) setListLoading(false);
      }
    },
    [wallet.accountId],
  );

  useEffect(() => {
    void loadPayments("reset");
  }, [loadPayments]);

  useEffect(() => {
    if (!wallet.accountId || !contractId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadPayments("reset");
    }, 12000);
    return () => window.clearInterval(timer);
  }, [contractId, loadPayments, wallet.accountId]);

  const nowMs = clock ? clock.chainNowMs + (tick - clock.fetchedAt) : tick;
  const groups = useMemo(() => {
    const incoming: Transfer[] = [];
    const outgoing: Transfer[] = [];
    const closed: Transfer[] = [];
    if (!wallet.accountId) return { incoming, outgoing, closed };
    for (const transfer of transfers) {
      const open = transfer.status === "pending" || transfer.status === "settling";
      if (!open) {
        closed.push(transfer);
      } else if (transfer.recipient === wallet.accountId) {
        incoming.push(transfer);
      } else if (transfer.sender === wallet.accountId) {
        outgoing.push(transfer);
      }
    }
    return { incoming, outgoing, closed };
  }, [transfers, wallet.accountId]);

  function onActivity(next: Note) {
    setNote(next);
    window.setTimeout(() => void loadPayments("reset"), 600);
    window.setTimeout(() => void loadPayments("reset"), 2500);
  }

  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: "send", label: "Send" },
    { id: "incoming", label: "Incoming", count: groups.incoming.length },
    { id: "outgoing", label: "Outgoing", count: groups.outgoing.length },
    { id: "closed", label: "Closed", count: groups.closed.length },
  ];

  return (
    <div className="mx-auto min-h-dvh max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-col gap-4 border-b border-foreground/15 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3">
          <Mark />
          <div>
            <h1 className="font-display text-4xl leading-none tracking-tight sm:text-5xl">Takeback</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground sm:text-base">
              A payment stays yours until the other person accepts it.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {wallet.accountId ? (
            <>
              <p className="max-w-56 truncate text-sm" title={wallet.accountId}>
                {shortAccount(wallet.accountId)}
              </p>
              <Button variant="outline" className="bg-card" onClick={() => void wallet.disconnect()}>
                Disconnect
              </Button>
            </>
          ) : (
            <Button onClick={wallet.connect} disabled={!wallet.ready} className="h-10">
              {wallet.ready ? "Connect wallet" : "Starting wallet…"}
            </Button>
          )}
        </div>
      </header>

      {wallet.error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {wallet.error}
        </p>
      ) : null}
      {!contractId ? (
        <p role="status" className="mt-4 rounded-lg border border-dashed border-foreground/30 bg-card px-4 py-3 text-sm leading-6">
          This app is not pointed at a contract yet. Set <code>VITE_CONTRACT_ID</code> to the testnet
          account where you deployed Takeback, then restart the dev server. Nothing here is simulated.
        </p>
      ) : null}
      {configError ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {configError}
        </p>
      ) : null}
      {note ? (
        <p role="status" className="mt-4 rounded-lg bg-card px-4 py-3 text-sm leading-6">
          {note.text}
          {note.hash ? (
            <>
              {" "}
              <a href={`${explorerUrl}/txns/${note.hash}`} target="_blank" rel="noreferrer">
                View transaction
              </a>
            </>
          ) : (
            " It can take a few seconds to show in the list."
          )}
        </p>
      ) : null}

      <dl className="mt-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border bg-card/80 px-3 py-3">
          <dt className="font-display text-lg">Held here</dt>
          <dd className="mt-1 text-sm leading-5 text-muted-foreground">
            The NEAR moves into the contract. It is not in their wallet yet.
          </dd>
        </div>
        <div className="rounded-lg border border-border bg-card/80 px-3 py-3">
          <dt className="font-display text-lg">Their choice</dt>
          <dd className="mt-1 text-sm leading-5 text-muted-foreground">
            They can accept. Until they do, you can take the full amount back.
          </dd>
        </div>
        <div className="rounded-lg border border-border bg-card/80 px-3 py-3">
          <dt className="font-display text-lg">If time runs out</dt>
          <dd className="mt-1 text-sm leading-5 text-muted-foreground">
            The payment returns to you. A wrong account does not receive it because the window ended.
          </dd>
        </div>
      </dl>

      <div role="tablist" aria-label="Sections" className="sticky top-0 z-10 -mx-4 mt-6 flex gap-1 border-b border-border bg-background/95 px-4 py-2 backdrop-blur lg:hidden">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`rounded-md px-3 py-2 text-sm ${tab === item.id ? "bg-foreground text-background" : "text-muted-foreground"}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.count ? ` ${item.count}` : ""}
          </button>
        ))}
      </div>

      <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <section className={tab === "send" ? "block" : "hidden lg:block"} aria-label="Send a payment">
          <SendForm
            config={config}
            configError={configError}
            contractReady={Boolean(contractId) && !configError}
            onCreated={onActivity}
          />
        </section>

        <div className="space-y-8">
          <PaymentSection
            title="For you to accept"
            tab="incoming"
            activeTab={tab}
            empty={
              wallet.accountId
                ? "Nothing is waiting for your acceptance."
                : "Connect a wallet to see payments addressed to you."
            }
            transfers={groups.incoming}
            viewer={wallet.accountId}
            nowMs={nowMs}
            onChanged={onActivity}
          />
          <PaymentSection
            title="Waiting on them"
            tab="outgoing"
            activeTab={tab}
            empty={
              wallet.accountId
                ? "You have no payments waiting on someone else."
                : "Connect a wallet to see payments you have sent."
            }
            transfers={groups.outgoing}
            viewer={wallet.accountId}
            nowMs={nowMs}
            onChanged={onActivity}
          />
          <PaymentSection
            title="Closed"
            tab="closed"
            activeTab={tab}
            empty={
              wallet.accountId
                ? "Accepted, taken back, and returned payments show up here."
                : "Connect a wallet to see your closed payments."
            }
            transfers={groups.closed}
            viewer={wallet.accountId}
            nowMs={nowMs}
            onChanged={onActivity}
          />
          {wallet.accountId && contractId ? (
            <div className="flex items-center gap-3">
              <Button variant="ghost" onClick={() => void loadPayments("reset")} disabled={listLoading}>
                {listLoading ? "Refreshing…" : "Refresh"}
              </Button>
              {hasMore ? (
                <Button variant="outline" className="bg-card" onClick={() => void loadPayments("more")}>
                  Show older
                </Button>
              ) : null}
            </div>
          ) : null}
          {listError ? (
            <p role="alert" className="text-sm text-destructive">
              {listError}
            </p>
          ) : null}
        </div>
      </div>

      <footer className="mt-10 border-t border-foreground/15 pt-4 text-xs leading-5 text-muted-foreground">
        Testnet · native NEAR
        {contractId ? (
          <>
            {" · "}
            <a href={`${explorerUrl}/address/${contractId}`} target="_blank" rel="noreferrer">
              {contractId}
            </a>
          </>
        ) : (
          " · no contract configured"
        )}
        {config ? ` · contract v${config.version}` : ""}
      </footer>
    </div>
  );
}

function PaymentSection({
  title,
  tab,
  activeTab,
  empty,
  transfers,
  viewer,
  nowMs,
  onChanged,
}: {
  title: string;
  tab: Tab;
  activeTab: Tab;
  empty: string;
  transfers: Transfer[];
  viewer: string | null;
  nowMs: number;
  onChanged: (note: Note) => void;
}) {
  const hidden = activeTab !== tab;
  return (
    <section className={hidden ? "hidden lg:block" : "block"} aria-label={title}>
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="font-display text-2xl">{title}</h2>
        <p className="text-sm tabular-nums text-muted-foreground">{transfers.length}</p>
      </div>
      {transfers.length === 0 || !viewer ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          {empty}
        </p>
      ) : (
        <div className="space-y-3">
          {transfers.map((transfer) => (
            <PaymentCard
              key={transfer.id}
              transfer={transfer}
              viewer={viewer}
              nowMs={nowMs}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export default function App() {
  return (
    <WalletProvider>
      <AppShell />
    </WalletProvider>
  );
}
