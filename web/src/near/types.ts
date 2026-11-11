export type TransferStatus =
  | "pending"
  | "settling"
  | "accepted"
  | "taken_back"
  | "returned";

export type Outcome = "accepted" | "taken_back" | "returned";

export type Transfer = {
  id: number;
  sender: string;
  recipient: string;
  amount: string;
  storage_fee: string;
  created_at_ms: number;
  expires_at_ms: number;
  resolved_at_ms: number | null;
  status: TransferStatus;
  settling_toward: Outcome | null;
  window_seconds: number;
};

export type AccountPage = {
  chain_now_ms: number;
  transfers: Transfer[];
  has_more: boolean;
};

export type ContractConfig = {
  standard: string;
  version: string;
  windows_seconds: number[];
  min_amount: string;
  storage_buffer: string;
};
