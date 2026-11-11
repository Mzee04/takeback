import { useState } from "react";
import { Button } from "@/components/ui/button";
import { explorerUrl } from "@/near/config";
import { formatNear, formatRemaining, formatWhen, windowLabel } from "@/near/money";
import type { Transfer } from "@/near/types";
import { useWallet } from "@/near/wallet";

type PaymentCardProps = {
  transfer: Transfer;
  viewer: string;
  nowMs: number;
  onChanged: (note: { text: string; hash: string | null }) => void;
};

function statusWord(transfer: Transfer, closedByTime: boolean): string {
  if (transfer.status === "settling") {
    if (transfer.settling_toward === "accepted") return "Accepting";
    if (transfer.settling_toward === "taken_back") return "Taking back";
    if (transfer.settling_toward === "returned") return "Returning";
    return "Confirming";
  }
  if (transfer.status === "pending" && closedByTime) return "Window closed";
  if (transfer.status === "pending") return "Pending";
  if (transfer.status === "accepted") return "Accepted";
  if (transfer.status === "taken_back") return "Taken back";
  return "Returned";
}

function tone(transfer: Transfer, closedByTime: boolean): string {
  if (transfer.status === "accepted" || transfer.settling_toward === "accepted") return "accepted";
  if (transfer.status === "taken_back" || transfer.settling_toward === "taken_back") return "taken";
  if (transfer.status === "returned" || transfer.settling_toward === "returned" || closedByTime) {
    return "returned";
  }
  return "pending";
}

function relation(transfer: Transfer, viewer: string): string {
  const other = transfer.sender === viewer ? transfer.recipient : transfer.sender;
  if (transfer.status === "accepted") {
    return transfer.recipient === viewer ? `You accepted this from ${other}` : `${other} accepted`;
  }
  if (transfer.status === "taken_back") {
    return transfer.sender === viewer ? "You took this back" : `${other} took this back`;
  }
  if (transfer.status === "returned") {
    return transfer.sender === viewer ? "Returned to you" : "Returned to the sender";
  }
  return transfer.sender === viewer ? `To ${transfer.recipient}` : `From ${transfer.sender}`;
}

export function PaymentCard({ transfer, viewer, nowMs, onChanged }: PaymentCardProps) {
  const wallet = useWallet();
  const [confirm, setConfirm] = useState<"accept" | "take_back" | "finalize" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = BigInt(transfer.amount);
  const open = transfer.status === "pending" || transfer.status === "settling";
  const expired = open && nowMs >= transfer.expires_at_ms;
  const settling = transfer.status === "settling";
  const mineToAccept = transfer.recipient === viewer && transfer.status === "pending" && !expired;
  const mineToTake = transfer.sender === viewer && transfer.status === "pending" && !expired;
  const canFinalize = transfer.status === "pending" && expired;
  const remaining = transfer.expires_at_ms - nowMs;
  const progress =
    transfer.window_seconds <= 0
      ? 0
      : Math.max(0, Math.min(100, (remaining / (transfer.window_seconds * 1000)) * 100));
  const word = statusWord(transfer, expired && transfer.status === "pending");

  async function run(method: "accept" | "take_back" | "finalize", text: string) {
    setBusy(true);
    setError(null);
    try {
      const hash = await wallet.callContract(method, { id: transfer.id }, 0n, 100);
      setConfirm(null);
      onChanged({ text, hash });
    } catch (callError) {
      setError(callError instanceof Error ? callError.message : "The contract call failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="ticket" data-tone={tone(transfer, expired && transfer.status === "pending")}>
      <div className="flex items-start justify-between gap-3">
        <p className="font-display text-2xl leading-none">{word}</p>
        {open && !settling ? (
          <p className="text-right text-sm tabular-nums text-muted-foreground">
            {expired ? "Ready to return" : `${formatRemaining(remaining)} left`}
          </p>
        ) : null}
      </div>

      <p className="mt-4 text-3xl font-medium tabular-nums tracking-tight" title={`${amount.toString()} yoctoNEAR`}>
        {formatNear(amount)} <span className="text-lg font-normal text-muted-foreground">NEAR</span>
      </p>
      <p className="mt-1 text-sm">{relation(transfer, viewer)}</p>

      {open ? (
        <div
          className="mt-4 h-1.5 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(expired ? 0 : progress)}
          aria-label="Time left in the acceptance window"
        >
          <div className="status-fill h-full" style={{ width: `${expired ? 0 : progress}%` }} />
        </div>
      ) : null}

      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        {windowLabel(transfer.window_seconds)} window
        {transfer.resolved_at_ms
          ? ` · closed ${formatWhen(transfer.resolved_at_ms)}`
          : ` · opened ${formatWhen(transfer.created_at_ms)}`}
        {" · "}
        <a
          href={`${explorerUrl}/address/${transfer.sender === viewer ? transfer.recipient : transfer.sender}`}
          target="_blank"
          rel="noreferrer"
        >
          View account
        </a>
      </p>

      {settling ? (
        <p className="mt-3 text-sm">Waiting for the network to finish this update.</p>
      ) : null}

      {mineToAccept ? (
        <div className="mt-4">
          {confirm === "accept" ? (
            <div className="space-y-2">
              <p className="text-sm">Accepting is final. The sender can no longer take this back.</p>
              <div className="flex gap-2">
                <Button
                  className="h-10 bg-[var(--accepted)] text-white hover:bg-[var(--accepted)]/90"
                  disabled={busy}
                  onClick={() =>
                    void run("accept", `You accepted ${formatNear(amount)} NEAR. That payment is final.`)
                  }
                >
                  {busy ? "Waiting for the wallet…" : `Accept ${formatNear(amount)} NEAR`}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              className="h-10 bg-[var(--accepted)] text-white hover:bg-[var(--accepted)]/90"
              onClick={() => setConfirm("accept")}
            >
              Accept
            </Button>
          )}
        </div>
      ) : null}

      {mineToTake ? (
        <div className="mt-4">
          {confirm === "take_back" ? (
            <div className="space-y-2">
              <p className="text-sm">The full {formatNear(amount)} NEAR returns to you.</p>
              <div className="flex gap-2">
                <Button
                  className="h-10"
                  disabled={busy}
                  onClick={() =>
                    void run("take_back", `${formatNear(amount)} NEAR is on its way back to you.`)
                  }
                >
                  {busy ? "Waiting for the wallet…" : "Confirm take back"}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                  Keep waiting
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" className="h-10 bg-card" onClick={() => setConfirm("take_back")}>
              Take back
            </Button>
          )}
        </div>
      ) : null}

      {canFinalize ? (
        <div className="mt-4">
          {confirm === "finalize" ? (
            <div className="space-y-2">
              <p className="text-sm">
                The window has closed, so this can no longer be accepted. The full amount returns to{" "}
                {transfer.sender === viewer ? "you" : transfer.sender}.
              </p>
              <div className="flex gap-2">
                <Button
                  className="h-10"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      "finalize",
                      transfer.sender === viewer
                        ? `${formatNear(amount)} NEAR is returning to you.`
                        : `${formatNear(amount)} NEAR is returning to ${transfer.sender}.`,
                    )
                  }
                >
                  {busy ? "Waiting for the wallet…" : transfer.sender === viewer ? "Return to me" : "Return to sender"}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" className="h-10 bg-card" onClick={() => setConfirm("finalize")}>
              {transfer.sender === viewer ? "Return to me" : "Return to sender"}
            </Button>
          )}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </article>
  );
}
