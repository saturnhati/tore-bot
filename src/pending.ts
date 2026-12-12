import type { Item, Location } from "./types";
import type { ConsumptionAmount } from "./quantity";
import { parseAmount } from "./quantity";

export type PendingAction =
  | {
      kind: "amount";
      action: "consume" | "remove";
      itemId: number;
      name: string;
      question: string;
      at: number;
    }
  | {
      kind: "pick";
      action: "open" | "finish" | "remove" | "move";
      candidates: Item[];
      amount?: ConsumptionAmount;
      location?: Location;
      query: string;
      at: number;
    }
  | { kind: "wipe"; scope: Location | "all"; at: number };

const TTL_MS = 10 * 60 * 1000;
const pending = new Map<number, PendingAction>();

/**
 * Ricorda la domanda in sospeso per una chat, così la risposta successiva
 * ("83g", "la 2") viene interpretata nel contesto giusto.
 */
export function setPending(chatId: number, action: PendingAction): void {
  pending.set(chatId, action);
}

/**
 * Restituisce la domanda in sospeso, scartandola se è scaduta.
 */
export function getPending(chatId: number): PendingAction | undefined {
  const action = pending.get(chatId);
  if (!action) return undefined;
  if (Date.now() - action.at > TTL_MS) {
    pending.delete(chatId);
    return undefined;
  }
  return action;
}

export function clearPending(chatId: number): void {
  pending.delete(chatId);
}

const ORDINALS: Record<string, number> = {
  prim: 1,
  second: 2,
  terz: 3,
  quart: 4,
  quint: 5,
  sest: 6,
  settim: 7,
  ottav: 8,
  non: 9,
  decim: 10,
};

/**
 * Interpreta la risposta a una domanda di scelta ("2", "la seconda").
 *
 * @param text Risposta dell'operatore.
 * @param count Numero di candidati proposti.
 * @returns Indice 1-based valido, oppure null se non è una scelta.
 */
export function parsePickReply(text: string, count: number): number | null {
  const cleaned = text.trim().toLowerCase();
  if (cleaned === "") return null;

  const numeric = cleaned.match(/^(?:la|il|lo|l'|numero|n\.?)?\s*(\d{1,2})\b/);
  if (numeric) {
    const index = Number(numeric[1]);
    return index >= 1 && index <= count ? index : null;
  }

  const words = cleaned.replaceAll(/[^a-zàèéìòù\s]/g, " ").split(/\s+/).filter(Boolean);
  for (const word of words) {
    for (const [prefix, index] of Object.entries(ORDINALS)) {
      if (word.startsWith(prefix) && index <= count) return index;
    }
  }

  return null;
}

/**
 * Interpreta la risposta a "quanto ne hai consumato?".
 *
 * @param text Risposta dell'operatore ("83g", "mezza", "tutto").
 * @returns Quantità da consumare, "all", oppure null se non interpretabile.
 */
export function parseAmountReply(text: string): ConsumptionAmount | null {
  const cleaned = text.trim().toLowerCase();
  if (cleaned === "") return null;

  if (/\b(tutt[oaie]|tutto quanto|finit[oaie]|esaurit[oaie])\b/.test(cleaned)) {
    return "all";
  }

  const direct = parseAmount(cleaned);
  if (direct) return direct;

  // "83 gr", "83 grammi", "200 g" con parole attaccate al numero.
  const match = cleaned.match(/(\d+(?:[.,]\d+)?)\s*(g|gr|grammi|grammo|kg|ml|cl|l|lt|litri|litro)\b/);
  if (match) return parseAmount(`${match[1]}${match[2]}`);

  return null;
}

/**
 * Riconosce una rinuncia ("annulla", "lascia stare").
 */
export function isCancelReply(text: string): boolean {
  return /\b(annull\w*|lascia (?:stare|perdere)|niente|no grazie|fermo)\b/i.test(text);
}
