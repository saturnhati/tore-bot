import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";
import {
  applyConsumption,
  formatMeasure,
  formatQuantity,
  parseQuantity,
  sameUnit,
  type ConsumptionAmount,
  type ConsumptionOutcome,
  type ParsedQuantity,
} from "./quantity";
import type { EventType, InventoryEvent, Item, Location, Note } from "./types";

let db: Database.Database;

export function init(): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  db = new Database(config.dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT,
      location TEXT NOT NULL DEFAULT 'dispensa',
      quantity TEXT,
      opened_at TEXT,
      expires_at TEXT,
      shelf_days_after_open INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_name TEXT NOT NULL,
      type TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function now(): string {
  return new Date().toISOString();
}

function normalizeLocation(location?: string | null): Location {
  const l = (location ?? "").toLowerCase().trim();
  if (l.includes("freezer") || l.includes("congel")) return "freezer";
  if (l.includes("frig") || l.includes("fridge")) return "frigo";
  return "dispensa";
}

function logEvent(itemName: string, type: EventType, note: string | null = null): void {
  db.prepare("INSERT INTO events (item_name, type, note, created_at) VALUES (?, ?, ?, ?)").run(
    itemName,
    type,
    note,
    now(),
  );
}

function sameQuantityKind(existing: ParsedQuantity, incoming: ParsedQuantity): boolean {
  if (existing.kind === "count" && incoming.kind === "count") {
    return sameUnit(existing.unit, incoming.unit);
  }
  if (existing.kind === "measure" && incoming.kind === "measure") {
    return existing.base === incoming.base;
  }
  return false;
}

function mergeQuantities(existing: ParsedQuantity, incoming: ParsedQuantity): string | null {
  if (existing.kind === "count" && incoming.kind === "count") {
    return formatQuantity(existing.count + incoming.count, existing.unit || incoming.unit);
  }
  if (existing.kind === "measure" && incoming.kind === "measure") {
    return formatMeasure(existing.amount + incoming.amount, existing.base);
  }
  return null;
}

export function addItem(input: {
  name: string;
  quantity?: string | null;
  location?: string | null;
  category?: string | null;
}): Item {
  const name = input.name.trim();
  const location = normalizeLocation(input.location);

  const incoming = parseQuantity(input.quantity);
  if (incoming) {
    const candidates = db
      .prepare(
        "SELECT * FROM items WHERE lower(trim(name)) = lower(trim(?)) AND location = ? ORDER BY created_at DESC",
      )
      .all(name, location) as Item[];

    const withQuantity = candidates.filter((candidate) => parseQuantity(candidate.quantity) !== null);
    const target = withQuantity.find((candidate) =>
      sameQuantityKind(parseQuantity(candidate.quantity)!, incoming),
    );

    if (target) {
      const existing = parseQuantity(target.quantity)!;
      const quantity = mergeQuantities(existing, incoming);
      if (quantity) {
        db.prepare("UPDATE items SET quantity = ? WHERE id = ?").run(quantity, target.id);
        logEvent(name, "bought", `+${input.quantity} · totale ${quantity}`);
        return getItem(target.id)!;
      }
    }

    // Un alimento già registrato senza quantità: la prima quantità nota la completa
    // invece di creare un duplicato.
    const empty = candidates.find((candidate) => !candidate.quantity);
    if (empty) {
      db.prepare("UPDATE items SET quantity = ? WHERE id = ?").run(input.quantity, empty.id);
      logEvent(name, "bought", `quantità registrata: ${input.quantity}`);
      return getItem(empty.id)!;
    }
  }

  const info = db
    .prepare(
      "INSERT INTO items (name, category, location, quantity, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(name, input.category ?? null, location, input.quantity ?? null, now());
  logEvent(name, "bought", input.quantity ?? null);
  return getItem(Number(info.lastInsertRowid))!;
}

export function getItem(id: number): Item | undefined {
  return db.prepare("SELECT * FROM items WHERE id = ?").get(id) as Item | undefined;
}

export function findItemsByName(name: string): Item[] {
  const n = `%${name.trim().toLowerCase()}%`;
  return db
    .prepare("SELECT * FROM items WHERE lower(name) LIKE ? ORDER BY created_at DESC")
    .all(n) as Item[];
}

export function openItem(
  id: number,
  opts: { shelfDays?: number | null; openedAt?: string | null } = {},
): Item | undefined {
  const item = getItem(id);
  if (!item) return undefined;
  const openedAt = opts.openedAt ?? now();
  const shelfDays = opts.shelfDays ?? item.shelf_days_after_open;
  db.prepare("UPDATE items SET opened_at = ?, shelf_days_after_open = ? WHERE id = ?").run(
    openedAt,
    shelfDays,
    id,
  );
  logEvent(item.name, "opened", shelfDays ? `dura ${shelfDays} giorni da aperto` : null);
  return getItem(id);
}

export type ConsumeResult = ConsumptionOutcome & { item: Item };

/**
 * Registra il consumo di una o più unità di un alimento.
 *
 * Con un conteggio (es. "3") scala di una unità (o della quantità indicata) e
 * rimuove l'alimento solo quando arriva a zero. Con un peso/volume (es. "1 kg")
 * sottrae la quantità usata. Con quantità non conteggiabili (es. "mezzo") o
 * assenti rimuove l'intero alimento.
 *
 * @param id Identificativo dell'alimento.
 * @param amount Quantità consumata, "all" per archiviare tutto, oppure
 *   "needs-amount" se non specificata (default).
 * @returns Esito del consumo, oppure undefined se l'alimento non esiste.
 */
export function consumeItem(
  id: number,
  amount: ConsumptionAmount = "needs-amount",
): ConsumeResult | undefined {
  const item = getItem(id);
  if (!item) return undefined;

  const outcome = applyConsumption(item.quantity, amount);

  if (outcome.status === "removed") {
    db.prepare("DELETE FROM items WHERE id = ?").run(id);
    const note = amount === "all" ? `tutto (${outcome.consumed})` : `-${outcome.consumed} (esaurito)`;
    logEvent(item.name, "consumed", note);
    return { ...outcome, item };
  }

  if (outcome.status === "updated") {
    db.prepare("UPDATE items SET quantity = ? WHERE id = ?").run(outcome.quantity, id);
    logEvent(item.name, "consumed", `-${outcome.consumed} (restano ${outcome.remaining})`);
    return { ...outcome, item: getItem(id)! };
  }

  return { ...outcome, item };
}

export function removeItem(id: number): Item | undefined {
  const item = getItem(id);
  if (!item) return undefined;
  db.prepare("DELETE FROM items WHERE id = ?").run(id);
  logEvent(item.name, "removed");
  return item;
}

export function listItems(): Item[] {
  return db.prepare("SELECT * FROM items ORDER BY location, lower(name)").all() as Item[];
}

export function recentEvents(limit = 20): InventoryEvent[] {
  return db
    .prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?")
    .all(limit) as InventoryEvent[];
}

export function countItems(): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number };
  return row.n;
}

export function countNotes(): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM notes").get() as { n: number };
  return row.n;
}

export function countEvents(): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number };
  return row.n;
}

export function addNote(content: string): Note {
  const info = db
    .prepare("INSERT INTO notes (content, created_at) VALUES (?, ?)")
    .run(content.trim(), now());
  return getNote(Number(info.lastInsertRowid))!;
}

export function getNote(id: number): Note | undefined {
  return db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as Note | undefined;
}

export function listNotes(): Note[] {
  return db.prepare("SELECT * FROM notes ORDER BY id").all() as Note[];
}

export function deleteNote(id: number): boolean {
  const info = db.prepare("DELETE FROM notes WHERE id = ?").run(id);
  return info.changes > 0;
}

/**
 * Cancella inventario, eventi e osservazioni riportando il database a vuoto.
 *
 * @returns Numero di righe rimosse per ciascuna tabella.
 */
export function resetAll(): { items: number; events: number; notes: number } {
  const reset = db.transaction(() => {
    const items = db.prepare("DELETE FROM items").run().changes;
    const events = db.prepare("DELETE FROM events").run().changes;
    const notes = db.prepare("DELETE FROM notes").run().changes;
    db.prepare("DELETE FROM sqlite_sequence").run();

    return { items, events, notes };
  });

  return reset();
}

export function close(): void {
  db?.close();
}
