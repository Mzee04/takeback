const YOCTO = 10n ** 24n;

const ACCOUNT_ID =
  /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/;

export function parseNear(input: string): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,24})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  if (whole.length > 1 && whole.startsWith("0")) return null;
  const padded = `${frac}${"0".repeat(24)}`.slice(0, 24);
  return BigInt(whole) * YOCTO + BigInt(padded);
}

export function formatNear(yocto: bigint): string {
  const negative = yocto < 0n;
  const value = negative ? -yocto : yocto;
  const whole = value / YOCTO;
  const fraction = (value % YOCTO).toString().padStart(24, "0").replace(/0+$/, "");
  const shown = fraction.length > 8 ? `${fraction.slice(0, 8)}…` : fraction;
  const text = shown ? `${whole.toString()}.${shown}` : whole.toString();
  return negative ? `-${text}` : text;
}

export function formatNearExact(yocto: bigint): string {
  const whole = yocto / YOCTO;
  const fraction = (yocto % YOCTO).toString().padStart(24, "0").replace(/0+$/, "");
  return fraction ? `${whole.toString()}.${fraction}` : whole.toString();
}

export function isAccountId(value: string): boolean {
  return value.length >= 2 && value.length <= 64 && ACCOUNT_ID.test(value);
}

export function shortAccount(account: string): string {
  if (account.length <= 24) return account;
  return `${account.slice(0, 10)}…${account.slice(-8)}`;
}

export function windowLabel(seconds: number): string {
  if (seconds === 15 * 60) return "15 minutes";
  if (seconds === 60 * 60) return "1 hour";
  if (seconds === 24 * 60 * 60) return "24 hours";
  if (seconds % 3600 === 0) return `${seconds / 3600} hours`;
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

export function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes.toString().padStart(2, "0")}m`;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatWhen(ms: number): string {
  return dateTime.format(new Date(ms));
}
