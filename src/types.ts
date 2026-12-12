export type Location = "frigo" | "freezer" | "dispensa";

/** "add" = nuovo acquisto (somma), "set" = correzione di un dato sbagliato. */
export type ItemOp = "add" | "set";

export interface Item {
  id: number;
  name: string;
  category: string | null;
  location: Location;
  quantity: string | null;
  opened_at: string | null;
  expires_at: string | null;
  shelf_days_after_open: number | null;
  created_at: string;
}

export type EventType = "bought" | "opened" | "consumed" | "removed" | "moved";

export interface InventoryEvent {
  id: number;
  item_name: string;
  type: EventType;
  note: string | null;
  created_at: string;
}

export type IntentName =
  | "add"
  | "open"
  | "consume"
  | "remove"
  | "move"
  | "list"
  | "suggest"
  | "note"
  | "chat";

export interface IntentItem {
  name: string;
  quantity?: string | null;
  amount?: string | null;
  location?: string | null;
  /** true se l'operatore ha nominato la zona, false se è una stima. */
  location_explicit?: boolean | null;
  shelf_days_after_open?: number | null;
  opened_days_ago?: number | null;
  /** Data di scadenza scritta sulla confezione, in qualsiasi formato. */
  expires_at?: string | null;
  op?: ItemOp | null;
}

export interface Intent {
  intent: IntentName;
  items: IntentItem[];
  query: string;
  note: string;
  location: Location | null;
}

export interface Note {
  id: number;
  content: string;
  created_at: string;
}

export interface ReceiptItem {
  name: string;
  quantity: string | null;
  location: string | null;
  confidence: "high" | "low";
}

export interface ReceiptParseResult {
  items: ReceiptItem[];
}

export interface ReceiptCorrection {
  index: number;
  name: string;
  quantity: string | null;
  location: string | null;
}

export interface ReceiptFollowup {
  action: "confirm_all" | "confirm_some" | "discard_all" | "cancel";
  confirmed: number[];
  discarded: number[];
  corrections: ReceiptCorrection[];
  comment: string;
}
