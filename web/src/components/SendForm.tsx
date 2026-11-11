import { useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { contractId } from "@/near/config";
import { formatNear, formatNearExact, isAccountId, parseNear, windowLabel } from "@/near/money";
import type { ContractConfig } from "@/near/types";
import { useWallet } from "@/near/wallet";

type SendFormProps = {
  config: ContractConfig | null;
  configError: string | null;
  contractReady: boolean;
  onCreated: (note: { text: string; hash: string | null }) => void;
};

export function SendForm({ config, configError, contractReady, onCreated }: SendFormProps) {
  const wallet = useWallet();
  const windows = config?.windows_seconds ?? [900, 3600, 86400];
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [windowSeconds, setWindowSeconds] = useState(900);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedWindow = windows.includes(windowSeconds) ? windowSeconds : windows[0] ?? 900;
  const parsed = parseNear(amount);
  const minimum = config ? BigInt(config.min_amount) : 1_000_000_000_000_000_000_000n;
  const buffer = config ? BigInt(config.storage_buffer) : 0n;
  const deposit = parsed !== null && config ? parsed + buffer : null;

  const preview = useMemo(() => {
    if (parsed === null || deposit === null || !config) return null;
    return {
      payment: formatNear(parsed),
      paymentExact: formatNearExact(parsed),
      buffer: formatNear(buffer),
      bufferExact: formatNearExact(buffer),
      total: formatNear(deposit),
      totalExact: formatNearExact(deposit),
    };
  }, [buffer, config, deposit, parsed]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const to = recipient.trim();
    if (!isAccountId(to)) {
      setError("Enter a testnet account, for example alice.testnet.");
      return;
    }
    if (wallet.accountId && to === wallet.accountId) {
      setError("Send it to someone else. You cannot accept your own payment.");
      return;
    }
    if (parsed === null) {
      setError("Enter an amount in NEAR, such as 1 or 0.5.");
      return;
    }
    if (parsed < minimum) {
      setError(`The minimum payment is ${formatNear(minimum)} NEAR.`);
      return;
    }
    if (!wallet.accountId) {
      wallet.connect();
      return;
    }
    if (!config || deposit === null) {
      setError(configError ?? "The contract config is still loading.");
      return;
    }
    setSubmitting(true);
    try {
      const hash = await wallet.callContract(
        "create",
        {
          recipient: to,
          amount: parsed.toString(),
          window_seconds: selectedWindow,
        },
        deposit,
        80,
      );
      setAmount("");
      onCreated({
        text: `Pending payment of ${formatNear(parsed)} NEAR to ${to}. They are not paid unless they accept.`,
        hash,
      });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "The payment was not created.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="ticket">
      <div className="mb-5 flex items-baseline justify-between gap-3">
        <h2 className="font-display text-3xl font-medium tracking-tight">New payment</h2>
        <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Not sent yet</p>
      </div>

      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="recipient">Recipient</Label>
          <Input
            id="recipient"
            name="recipient"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="alice.testnet"
            value={recipient}
            onChange={(event) => setRecipient(event.target.value)}
            className="h-11 bg-card text-base md:text-base"
            disabled={submitting}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="amount">Amount</Label>
          <div className="relative">
            <Input
              id="amount"
              name="amount"
              inputMode="decimal"
              placeholder="1"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="h-11 bg-card pr-16 text-base tabular-nums md:text-base"
              disabled={submitting}
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
              NEAR
            </span>
          </div>
        </div>

        <fieldset className="space-y-2" disabled={submitting}>
          <legend className="text-sm font-medium">Acceptance window</legend>
          <div role="radiogroup" aria-label="Acceptance window" className="grid grid-cols-3 gap-2">
            {windows.map((seconds) => {
              const selected = seconds === selectedWindow;
              return (
                <label
                  key={seconds}
                  className={`cursor-pointer rounded-lg border px-2 py-2 text-center text-sm ${
                    selected
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-card text-foreground"
                  }`}
                >
                  <input
                    type="radio"
                    name="window"
                    className="sr-only"
                    checked={selected}
                    onChange={() => setWindowSeconds(seconds)}
                  />
                  {windowLabel(seconds)}
                </label>
              );
            })}
          </div>
        </fieldset>
      </div>

      <p className="mt-4 text-sm leading-6 text-muted-foreground">
        This is not a delayed send. If the window ends first, the NEAR returns to you.
      </p>

      {preview ? (
        <p className="mt-3 text-sm leading-6" title={`${preview.totalExact} NEAR`}>
          The wallet will ask for {preview.total} NEAR: {preview.payment} for the payment and{" "}
          {preview.buffer} as a storage buffer. Unused buffer comes back in the same transaction.
          Taking it back returns the full payment.
        </p>
      ) : (
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          A small storage fee stays in the contract so the record can be kept. It is separate from
          the amount you can take back.
        </p>
      )}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <Button
        type="submit"
        size="lg"
        className="mt-5 h-11 w-full text-base"
        disabled={!contractReady || submitting || !config}
      >
        {!contractId
          ? "Contract not configured"
          : !config
            ? configError
              ? "Contract unavailable"
              : "Loading contract…"
            : submitting
              ? "Waiting for the wallet…"
              : wallet.accountId
                ? "Create pending payment"
                : "Connect wallet to send"}
      </Button>
      {wallet.accountId ? null : (
        <p className="mt-2 text-center text-xs text-muted-foreground">
          Meteor and MyNearWallet are available. The deposit is the payment, so the wallet uses
          your full access key.
        </p>
      )}
    </form>
  );
}
