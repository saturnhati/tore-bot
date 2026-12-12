import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";
import { nameKey, sameName } from "./match";
import {
  applyConsumption,
  formatMeasure,
  formatQuantity,
  normalizeQuantity,
  parseQuantity,
  quantitySignature,
  type ConsumptionAmount,
  type ConsumptionOutcome,
  type ParsedQuantity,
} from "./quantity";
import type { EventType, InventoryEvent, Item, ItemOp, Location, Note } from "./types";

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

export function normalizeLocation(location?: string | null): Location {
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

/** Unità di imballaggio: "1 confezione" è una descrizione, non una misura. */
const CONTAINER_UNITS = new Set([
  "confezione",
  "vaschetta",
  "barattolo",
  "busta",
  "pacco",
  "pacchetto",
  "cartone",
  "scatola",
  "scatoletta",
  "lattina",
  "panetto",
  "vasetto",
  "sacchetto",
  "bottiglia",
  "tubetto",
  "flacone",
]);

function isContainerQuantity(quantity: ParsedQuantity | null): boolean {
  if (!quantity || quantity.kind !== "count") return false;

  const signature = quantitySignature(formatQuantity(quantity.count, quantity.unit));
  return CONTAINER_UNITS.has(signature.slice(2));
}

function combineQuantities(existing: ParsedQuantity, incoming: ParsedQuantity): string | null {
  if (existing.kind === "count" && incoming.kind === "count") {
    if (quantitySignature(existing.count.toString() + " " + existing.unit) !==
        quantitySignature(incoming.count.toString() + " " + incoming.unit)) {
      return null;
    }
    return formatQuantity(existing.count + incoming.count, existing.unit || incoming.unit);
  }

  if (existing.kind === "measure" && incoming.kind === "measure") {
    if (existing.base !== incoming.base) return null;
    return formatMeasure(existing.amount + incoming.amount, existing.base);
  }

  return null;
}

function earlierDate(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(b).getTime() < new Date(a).getTime() ? b : a;
}

export interface AddItemInput {
  name: string;
  quantity?: string | null;
  location?: string | null;
  category?: string | null;
  expires_at?: string | null;
  /** "add" per un nuovo acquisto, "set" per correggere un dato sbagliato. */
  op?: ItemOp;
  /** true se la zona è stata nominata dall'operatore (non stimata). */
  locationExplicit?: boolean;
}

export interface AddItemResult {
  item: Item;
  action: "created" | "merged" | "updated";
}

export interface ItemPatch {
  name?: string;
  quantity?: string | null;
  location?: Location;
  expires_at?: string | null;
  opened_at?: string | null;
  shelf_days_after_open?: number | null;
}

/**
 * Aggiorna i campi indicati di un alimento, registrando lo spostamento di zona.
 */
export function updateItem(id: number, patch: ItemPatch): Item | undefined {
  const item = getItem(id);
  if (!item) return undefined;

  const columns: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    columns.push(`${column} = ?`);
    values.push(value);
  };

  if (patch.name !== undefined) set("name", patch.name);
  if (patch.quantity !== undefined) set("quantity", patch.quantity);
  if (patch.location !== undefined) set("location", patch.location);
  if (patch.expires_at !== undefined) set("expires_at", patch.expires_at);
  if (patch.opened_at !== undefined) set("opened_at", patch.opened_at);
  if (patch.shelf_days_after_open !== undefined) {
    set("shelf_days_after_open", patch.shelf_days_after_open);
  }

  if (columns.length > 0) {
    values.push(id);
    db.prepare(`UPDATE items SET ${columns.join(", ")} WHERE id = ?`).run(...values);
  }

  if (patch.location !== undefined && patch.location !== item.location) {
    logEvent(item.name, "moved", `${item.location} → ${patch.location}`);
  }

  return getItem(id);
}

/**
 * Sposta un alimento in un'altra zona di conservazione.
 */
export function moveItem(id: number, location: Location): Item | undefined {
  return updateItem(id, { location });
}

/**
 * Registra un'acquisizione o una correzione di un alimento.
 *
 * Un nuovo acquisto con la stessa unità si somma alla riga esistente; una
 * quantità in peso su una riga descritta solo come "1 confezione" la raffina
 * invece di creare un doppione; `op: "set"` sovrascrive senza sommare.
 */
export function addItem(input: AddItemInput): AddItemResult {
  const name = input.name.trim();
  const location = normalizeLocation(input.location);
  const quantityText = input.quantity ? normalizeQuantity(input.quantity) : null;
  const incoming = parseQuantity(quantityText);
  const op = input.op ?? "add";
  const expiresAt = input.expires_at ?? null;

  const sameKey = listItems().filter((item) => sameName(item.name, name));
  const atLocation = sameKey.filter((item) => item.location === location);

  if (op === "set" && sameKey.length > 0) {
    const target = atLocation[0] ?? sameKey[0];
    const updated = updateItem(target.id, {
      ...(quantityText ? { quantity: quantityText } : {}),
      ...(input.locationExplicit ? { location } : {}),
      ...(expiresAt ? { expires_at: expiresAt } : {}),
    });
    if (updated) {
      logEvent(updated.name, "bought", `corretto: ${updated.quantity ?? "quantità rimossa"}`);
      return { item: updated, action: "updated" };
    }
  }

  if (incoming) {
    const signature = quantitySignature(quantityText);

    const sameKind = atLocation.find((item) => quantitySignature(item.quantity) === signature);
    if (sameKind) {
      const existing = parseQuantity(sameKind.quantity)!;
      const quantity = combineQuantities(existing, incoming);
      if (quantity) {
        const updated = updateItem(sameKind.id, {
          quantity,
          ...(expiresAt ? { expires_at: earlierDate(sameKind.expires_at, expiresAt) } : {}),
        });
        if (updated) {
          logEvent(updated.name, "bought", `+${quantityText} · totale ${quantity}`);
          return { item: updated, action: "merged" };
        }
      }
    }

    // Il numero è "sporco" dell'unità-nome ("2 kinder brioss"): vale come conteggio secco.
    if (incoming.kind === "count" && atLocation.length === 1) {
      const only = atLocation[0];
      const existing = parseQuantity(only.quantity);
      const existingNameUnit =
        existing?.kind === "count" && existing.unit !== "" && nameKey(existing.unit) === nameKey(only.name);
      const incomingNameUnit = incoming.unit !== "" && nameKey(incoming.unit) === nameKey(only.name);

      if (
        existing?.kind === "count" &&
        (existing.unit === "" || existingNameUnit) &&
        (incoming.unit === "" || incomingNameUnit)
      ) {
        const quantity = formatQuantity(
          existing.count + incoming.count,
          existingNameUnit ? "" : existing.unit,
        );
        const updated = updateItem(only.id, {
          quantity,
          ...(expiresAt ? { expires_at: earlierDate(only.expires_at, expiresAt) } : {}),
        });
        if (updated) {
          logEvent(updated.name, "bought", `+${quantityText} · totale ${quantity}`);
          return { item: updated, action: "merged" };
        }
      }
    }

    const empty = atLocation.find((item) => !parseQuantity(item.quantity));
    if (empty) {
      const updated = updateItem(empty.id, {
        quantity: quantityText,
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      });
      if (updated) {
        logEvent(updated.name, "bought", `quantità registrata: ${quantityText}`);
        return { item: updated, action: "merged" };
      }
    }

    // "1 confezione" / "1 vaschetta" sono descrizioni: un peso le sostituisce.
    if (incoming.kind === "measure") {
      const measure = atLocation.find((item) => parseQuantity(item.quantity)?.kind === "measure");
      const containers = atLocation.filter((item) => isContainerQuantity(parseQuantity(item.quantity)));
      if (!measure && containers.length === 1) {
        const updated = updateItem(containers[0].id, {
          quantity: quantityText,
          ...(expiresAt ? { expires_at: expiresAt } : {}),
        });
        if (updated) {
          logEvent(updated.name, "bought", `quantità precisata: ${quantityText}`);
          return { item: updated, action: "updated" };
        }
      }
    }
  }

  // Stessa cosa ma in un'altra zona, senza che l'operatore l'abbia specificata:
  // è quasi sempre una stima sbagliata, non un secondo esemplare.
  if (sameKey.length > 0 && atLocation.length === 0 && !input.locationExplicit) {
    const target = sameKey[0];
    if (incoming) {
      const existing = parseQuantity(target.quantity);
      if (existing) {
        const quantity = combineQuantities(existing, incoming);
        if (quantity) {
          const updated = updateItem(target.id, {
            quantity,
            ...(expiresAt ? { expires_at: earlierDate(target.expires_at, expiresAt) } : {}),
          });
          if (updated) {
            logEvent(updated.name, "bought", `+${quantityText} · totale ${quantity}`);
            return { item: updated, action: "merged" };
          }
        }
      } else {
        const updated = updateItem(target.id, {
          quantity: quantityText,
          ...(expiresAt ? { expires_at: expiresAt } : {}),
        });
        if (updated) return { item: updated, action: "merged" };
      }
    } else if (expiresAt) {
      const updated = updateItem(target.id, { expires_at: earlierDate(target.expires_at, expiresAt) });
      if (updated) return { item: updated, action: "merged" };
    }
  }

  const info = db
    .prepare(
      "INSERT INTO items (name, category, location, quantity, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(name, input.category ?? null, location, quantityText, expiresAt, now());
  logEvent(name, "bought", quantityText);
  return { item: getItem(Number(info.lastInsertRowid))!, action: "created" };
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
  const updated = updateItem(id, { opened_at: openedAt, shelf_days_after_open: shelfDays });
  logEvent(item.name, "opened", shelfDays ? `dura ${shelfDays} giorni da aperto` : null);
  return updated;
}

export function setExpiry(id: number, expiresAt: string | null): Item | undefined {
  return updateItem(id, { expires_at: expiresAt });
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

/**
 * Svuota tutto l'inventario o solo una zona.
 *
 * @returns Numero di unità rimosse.
 */
export function removeAll(scope: Location | "all" = "all"): number {
  const items = scope === "all" ? listItems() : listItems().filter((item) => item.location === scope);
  const clear = db.transaction(() => {
    if (scope === "all") {
      db.prepare("DELETE FROM items").run();
    } else {
      db.prepare("DELETE FROM items WHERE location = ?").run(scope);
    }
    for (const item of items) logEvent(item.name, "removed", "svuotamento");
  });
  clear();
  return items.length;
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

/**
 * Fonde le righe duplicate dello stesso alimento nella stessa zona.
 *
 * Unisce solo quantità confrontabili: pesi con pesi, conteggi con la stessa
 * unità. Un conteggio-contenitore ("1 vaschetta") viene sostituito da un peso
 * noto, perché era una descrizione e non una misura.
 *
 * @returns Numero di righe eliminate e gruppi toccati.
 */
export function mergeDuplicates(): { merged: number; groups: number } {
  const byKey = new Map<string, Item[]>();
  for (const item of listItems()) {
    const key = `${nameKey(item.name)}|${item.location}`;
    const group = byKey.get(key) ?? [];
    group.push(item);
    byKey.set(key, group);
  }

  let merged = 0;
  let groups = 0;

  const run = db.transaction(() => {
    for (const group of byKey.values()) {
      if (group.length < 2) continue;

      const buckets = new Map<string, Item[]>();
      for (const item of group) {
        const signature = quantitySignature(item.quantity);
        const bucket = buckets.get(signature) ?? [];
        bucket.push(item);
        buckets.set(signature, bucket);
      }

      // Le righe senza quantità appartengono all'unico gruppo con quantità, se c'è.
      const nonEmpty = [...buckets.entries()].filter(([signature]) => signature !== "none");
      const empties = buckets.get("none") ?? [];
      if (empties.length > 0 && nonEmpty.length === 1) {
        nonEmpty[0][1].push(...empties);
        buckets.delete("none");
      }

      // Un conteggio-contenitore viene assorbito dal peso, se il peso è unico.
      const measureKey = nonEmpty.find(([signature]) => signature.startsWith("m:"))?.[0];
      if (measureKey) {
        for (const [signature, bucket] of [...buckets.entries()]) {
          if (signature === measureKey || !signature.startsWith("c:")) continue;
          if (bucket.every((item) => isContainerQuantity(parseQuantity(item.quantity)))) {
            buckets.get(measureKey)!.push(...bucket);
            buckets.delete(signature);
          }
        }
      }

      for (const [signature, bucket] of buckets) {
        if (bucket.length < 2) continue;

        const target = bucket[0];
        let quantity = parseQuantity(target.quantity);
        let expires = target.expires_at;
        let opened = target.opened_at;
        let shelf = target.shelf_days_after_open;

        for (const other of bucket.slice(1)) {
          if (signature !== "none" && quantity) {
            const otherQuantity = parseQuantity(other.quantity);
            if (otherQuantity) {
              const combined = combineQuantities(quantity, otherQuantity);
              if (combined) {
                const reparsed = parseQuantity(combined);
                if (reparsed) quantity = reparsed;
              }
            }
          }
          expires = earlierDate(expires, other.expires_at);
          opened = earlierDate(opened, other.opened_at);
          shelf = shelf ?? other.shelf_days_after_open;
          db.prepare("DELETE FROM items WHERE id = ?").run(other.id);
          merged += 1;
          console.log(`[dedupe] unito "${other.name}" (${other.location}) in #${target.id}`);
        }

        const formatted =
          quantity?.kind === "count"
            ? formatQuantity(quantity.count, quantity.unit)
            : quantity?.kind === "measure"
              ? formatMeasure(quantity.amount, quantity.base)
              : target.quantity;

        db.prepare(
          "UPDATE items SET quantity = ?, expires_at = ?, opened_at = ?, shelf_days_after_open = ? WHERE id = ?",
        ).run(formatted, expires, opened, shelf, target.id);
        groups += 1;
      }
    }
  });

  run();
  return { merged, groups };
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
