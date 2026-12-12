import fs from "node:fs";
import path from "node:path";
import { Bot, InlineKeyboard, type Context } from "grammy";
import { config } from "./config";
import { PRIVACY_TEXT } from "./privacy";
import * as db from "./database";
import {
  chatReply,
  LlmError,
  parseIntent,
  parseReceipt,
  parseReceiptFollowup,
  parseReceiptImages,
  parseReceiptText,
  suggestRecipes,
  transcribe,
  type RecipeResult,
} from "./llm";
import { error, log } from "./logger";
import { pdfToImages, pdfToText } from "./pdf";
import { BOT_IDENTITY, TERMS } from "./persona";
import type { Item, IntentItem, Location, ReceiptFollowup, ReceiptItem } from "./types";
import { guessLocation, isFridgeAfterOpen, parseExpiry } from "./categorize";
import { shelfDaysAfterOpen } from "./shelflife";
import { AMBIGUITY_MARGIN, nameKey, rankItems } from "./match";
import {
  clearPending,
  getPending,
  isCancelReply,
  parseAmountReply,
  parsePickReply,
  setPending,
  type PendingAction,
} from "./pending";
import { parseAmount, type ConsumptionAmount } from "./quantity";

process.umask(0o077);

db.init();
const dedupe = db.mergeDuplicates();
if (dedupe.merged > 0) {
  log(`Deduplica all'avvio: ${dedupe.merged} righe unite in ${dedupe.groups} gruppi.`);
}

const bot = new Bot(config.botToken);

bot.use((ctx, next) => {
  if (ctx.from?.id !== config.ownerUserId) {
    if (ctx.from) log(`Messaggio ignorato da utente non autorizzato: ${ctx.from.id}`);
    return;
  }
  return next();
});

const SEP = "━━━━━━━━━━━━━━━";
const LOCATION_LABEL: Record<string, string> = {
  frigo: "❄️ FRIGO",
  freezer: "🧊 FREEZER",
  dispensa: "🧺 DISPENSA",
};
const LOCATION_ORDER = ["frigo", "freezer", "dispensa"];
const EVENT_LABEL: Record<string, string> = {
  bought: "ACQUISIZIONE",
  opened: "APERTURA",
  consumed: "CONSUMO",
  removed: "SMALTIMENTO",
  moved: "SPOSTAMENTO",
};

type Reply = { html: string; plain: string; replyMarkup?: InlineKeyboard };
type HistoryEntry = { role: "user" | "assistant"; content: string };
const history: HistoryEntry[] = [];
const pendingReceipts = new Map<number, ReceiptItem[]>();

function remember(role: HistoryEntry["role"], content: string): void {
  history.push({ role, content });
  if (history.length > 20) history.splice(0, history.length - 20);
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function box(lines: string[]): string {
  const width = Math.max(...lines.map((l) => l.length)) + 2;
  const top = "┌" + "─".repeat(width) + "┐";
  const bottom = "└" + "─".repeat(width) + "┘";
  const body = lines.map((l) => "│ " + l.padEnd(width - 2) + " │").join("\n");
  return `${top}\n${body}\n${bottom}`;
}

async function withTyping<T>(ctx: Context, action: () => Promise<T>): Promise<T> {
  const keepAlive = setInterval(() => {
    ctx.replyWithChatAction("typing").catch(() => {});
  }, 4000);
  try {
    await ctx.replyWithChatAction("typing");
    return await action();
  } finally {
    clearInterval(keepAlive);
  }
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short" });
}

function daysSince(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  return [days ? `${days}g` : "", hours ? `${hours}h` : "", `${minutes}m`].filter(Boolean).join(" ");
}

function latestBackup(): string | null {
  try {
    const dir = path.join(process.cwd(), "backups");
    const files = fs.readdirSync(dir).filter((file) => file.endsWith(".db"));
    if (files.length === 0) return null;

    let best: string | null = null;
    let bestTime = 0;
    for (const file of files) {
      const time = fs.statSync(path.join(dir, file)).mtimeMs;
      if (time > bestTime) {
        bestTime = time;
        best = file;
      }
    }
    return best ? `${best} · ${formatDate(new Date(bestTime).toISOString())}` : null;
  } catch {
    return null;
  }
}

function deadline(item: Item): Date | null {
  if (item.opened_at && item.shelf_days_after_open) {
    return new Date(new Date(item.opened_at).getTime() + item.shelf_days_after_open * 86_400_000);
  }
  if (item.expires_at) return new Date(item.expires_at);
  return null;
}

function daysLeft(item: Item): number | null {
  const useBy = deadline(item);
  return useBy ? (useBy.getTime() - Date.now()) / 86_400_000 : null;
}

function urgency(item: Item): { emoji: string; note: string } | null {
  const left = daysLeft(item);
  if (left === null) return null;
  if (left < 0) return { emoji: "🔴", note: "scaduto" };
  if (left <= 1) return { emoji: "🔴", note: "da finire subito" };
  if (left <= 3) return { emoji: "🟠", note: "scade a breve" };
  return null;
}

function expiryLine(item: Item): string {
  const left = daysLeft(item);
  if (left === null) return "";

  const when = deadline(item)?.toLocaleDateString("it-IT", { day: "numeric", month: "short" }) ?? "";
  if (left < 0) return `scaduto${when ? ` (${when})` : ""}`;
  if (left <= 1) return `da finire subito${when ? ` (${when})` : ""}`;
  return when ? `scade il ${when} · ${Math.ceil(left)} gg` : `scade tra ${Math.ceil(left)} gg`;
}

function expiringItems(maxDays = 3): Item[] {
  return db
    .listItems()
    .map((item) => ({ item, days: daysLeft(item) }))
    .filter((entry): entry is { item: Item; days: number } => entry.days !== null && entry.days <= maxDays)
    .sort((a, b) => a.days - b.days)
    .map((entry) => entry.item);
}

function itemPlain(item: Item): string {
  let line = item.name;
  if (item.quantity) line += ` · ${item.quantity}`;
  const details: string[] = [];
  if (item.opened_at) details.push(`aperto ${daysSince(item.opened_at)} gg fa`);
  const left = expiryLine(item);
  if (left) details.push(left);
  const prefix = urgency(item)?.emoji ?? "🟢";
  return details.length ? `${prefix} ${line}\n   ${details.join(" · ")}` : `${prefix} ${line}`;
}

function itemHtml(item: Item): string {
  let line = `<b>${esc(item.name)}</b>`;
  if (item.quantity) line += ` · ${esc(item.quantity)}`;
  const details: string[] = [];
  if (item.opened_at) details.push(`aperto ${daysSince(item.opened_at)} gg fa`);
  const left = expiryLine(item);
  if (left) details.push(left);
  const prefix = urgency(item)?.emoji ?? "🟢";
  return details.length
    ? `${prefix} ${line}\n   <i>${esc(details.join(" · "))}</i>`
    : `${prefix} ${line}`;
}

function formatInventory(items = db.listItems(), filter: Location | null = null): Reply {
  if (items.length === 0) {
    const scope = filter ? ` in ${LOCATION_LABEL[filter]}` : "";
    const plain = `${TERMS.inventory}: nessuna unità registrata${scope}.\n\nSegnala l'acquisizione di nuovi specimen, es. "ho comprato 3 zucchine e un barattolo di pesto".`;
    const html = `<b>🧠 ${TERMS.inventory}</b> — nessuna unità registrata${scope}.\n\nSegnala l'acquisizione di nuovi specimen, es. "ho comprato 3 zucchine e un barattolo di pesto".`;
    return { html, plain };
  }

  const byLocation = new Map<string, Item[]>();
  for (const item of items) {
    const list = byLocation.get(item.location) ?? [];
    list.push(item);
    byLocation.set(item.location, list);
  }

  const anomalies = items.filter((i) => urgency(i) !== null);
  const summary = filter
    ? ""
    : LOCATION_ORDER.map((location) => {
        const count = byLocation.get(location)?.length ?? 0;
        return count > 0 ? `${LOCATION_LABEL[location]} (${count})` : null;
      })
        .filter(Boolean)
        .join(" · ");
  const scope = filter ? ` · ${LOCATION_LABEL[filter]}` : "";

  const htmlBlocks: string[] = [
    `<b>🧠 ${TERMS.inventory}</b>${scope} · ${items.length} unità`,
    ...(summary ? [summary] : []),
  ];
  const plainBlocks: string[] = [
    `${TERMS.inventory}${scope} — ${items.length} unità`,
    ...(summary ? [summary] : []),
  ];

  for (const location of LOCATION_ORDER) {
    const list = byLocation.get(location);
    if (!list || list.length === 0) continue;
    const label = LOCATION_LABEL[location] ?? location.toUpperCase();
    htmlBlocks.push(`\n<b>${label} (${list.length})</b>\n${list.map(itemHtml).join("\n")}`);
    plainBlocks.push(`\n${label} (${list.length})\n${list.map(itemPlain).join("\n")}`);
  }

  if (anomalies.length > 0) {
    htmlBlocks.push(
      `\n${SEP}\n⚠️ <b>${TERMS.anomalies}</b>: ${anomalies.length} · /scadenze per la lista urgente`,
    );
    plainBlocks.push(`\n${SEP}\n⚠️ ${TERMS.anomalies}: ${anomalies.length} · /scadenze per la lista urgente`);
  }

  return { html: htmlBlocks.join("\n"), plain: plainBlocks.join("\n") };
}

function formatExpiring(items: Item[]): Reply {
  if (items.length === 0) {
    return {
      html: `<b>⏳ ${TERMS.expirations}</b>\n\nNessuna unità in scadenza nei prossimi 3 giorni. La dispensa è sotto controllo.`,
      plain: `${TERMS.expirations}: nessuna unità in scadenza nei prossimi 3 giorni.`,
    };
  }

  const html: string[] = [`<b>⏳ ${TERMS.expirations}</b> · ${items.length} unità`];
  const plain: string[] = [`${TERMS.expirations} — ${items.length} unità`];

  for (const item of items) {
    const u = urgency(item);
    const left = expiryLine(item);
    html.push(
      `${u?.emoji ?? "🟠"} <b>${esc(item.name)}</b>${item.quantity ? ` · ${esc(item.quantity)}` : ""} — <i>${esc(left)}</i>`,
    );
    plain.push(`${u?.emoji ?? "🟠"} ${item.name}${item.quantity ? ` · ${item.quantity}` : ""} — ${left}`);
  }

  html.push(`\n${SEP}\n<i>Usa /suggerisci per una ricetta con questi ingredienti.</i>`);
  return { html: html.join("\n"), plain: plain.join("\n") };
}

function inventoryKeyboard(items: Item[], filter: Location | null = null): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  const urgent = items.filter((item) => urgency(item) !== null);

  if (urgent.length > 0) {
    keyboard.text("🍳 Cucina con le anomalie", "quick:cook").row();
  }
  keyboard
    .text("⏳ Scadenze", "quick:expiring")
    .text("🔄 Aggiorna", filter ? `quick:list:${filter}` : "quick:list");
  if (filter) keyboard.row().text("📋 Mostra tutto", "quick:list");

  for (const item of urgent.slice(0, 2)) {
    const label = item.name.length > 16 ? `${item.name.slice(0, 15)}…` : item.name;
    keyboard
      .row()
      .text(`🍽️ ${label}`, `item:finish:${item.id}`)
      .text(`📖 ${label}`, `item:open:${item.id}`);
  }

  return keyboard;
}

function inventoryContext(): string {
  return db
    .listItems()
    .map((item) => {
      const u = urgency(item);
      const opened = item.opened_at
        ? `, aperto il ${formatDate(item.opened_at)} (${daysSince(item.opened_at)} gg fa)`
        : "";
      const urgent = u ? ` [${TERMS.anomalies}: ${u.note}]` : "";
      return `${item.name}${item.quantity ? ` (${item.quantity})` : ""} [${item.location}]${opened}${urgent}`;
    })
    .join("\n");
}

function notesContext(): string {
  return db
    .listNotes()
    .map((n) => `- ${n.content}`)
    .join("\n");
}

function renderRecipes(r: RecipeResult): Reply {
  if (r.recipes.length === 0) {
    return { html: esc(r.finale), plain: r.finale };
  }

  const html: string[] = [`<b>${TERMS.recommendations}</b>`];
  const plain: string[] = [TERMS.recommendations];

  r.recipes.forEach((rec, i) => {
    const title = `${i + 1}. ${rec.name}`;
    html.push(`\n<b>${esc(title)}</b>`);
    html.push(rec.ingredients.map((x) => `• ${esc(x)}`).join("\n"));
    if (rec.note) html.push(`<i>${esc(rec.note)}</i>`);

    plain.push(`\n${title}`);
    plain.push(rec.ingredients.map((x) => `- ${x}`).join("\n"));
    if (rec.note) plain.push(rec.note);
  });

  if (r.anomalies.length > 0) {
    html.push(`\n${SEP}\n⚠️ <b>${TERMS.anomalies} DA SMALTIRE</b>`);
    html.push(r.anomalies.map((a) => `• ${esc(a)}`).join("\n"));
    plain.push(`\n${SEP}\n⚠️ ${TERMS.anomalies} DA SMALTIRE`);
    plain.push(r.anomalies.map((a) => `- ${a}`).join("\n"));
  }

  if (r.finale) {
    html.push(`\n<i>${esc(r.finale)}</i>`);
    plain.push(`\n${r.finale}`);
  }

  return { html: html.join("\n"), plain: plain.join("\n") };
}

type MatchAction = "open" | "finish" | "remove" | "move";

type Resolution =
  | { kind: "one"; item: Item }
  | { kind: "many"; candidates: Item[] }
  | { kind: "none" };

function resolveItem(name: string, location: Location | null = null): Resolution {
  const ranked = rankItems(db.listItems(), name, 6);

  if (ranked.length === 0) {
    return { kind: "none" };
  }

  const top = ranked[0];
  const close = ranked.filter((candidate) => top.score - candidate.score <= AMBIGUITY_MARGIN);

  // Righe identiche (stesso nome, zona e quantità) non sono un'ambiguità.
  const seen = new Set<string>();
  const candidates: Item[] = [];
  for (const rankedItem of close) {
    const key = `${rankedItem.item.location}|${nameKey(rankedItem.item.name)}|${rankedItem.item.quantity ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(rankedItem.item);
  }

  const scoped = location ? candidates.filter((item) => item.location === location) : [];
  const pool = scoped.length > 0 ? scoped : candidates;

  if (pool.length > 1) return { kind: "many", candidates: pool };

  return { kind: "one", item: pool[0] };
}

function truncateLabel(text: string, max = 40): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function describeCandidate(item: Item): string {
  return [
    item.name,
    item.quantity ?? "q.tà n.d.",
    LOCATION_LABEL[item.location] ?? item.location,
    `dal ${formatDate(item.created_at)}`,
  ].join(" · ");
}

function ambiguityKeyboard(action: MatchAction, candidates: Item[]): InlineKeyboard {
  const keyboard = new InlineKeyboard();

  for (const [index, item] of candidates.entries()) {
    const label = `${index + 1}. ${item.name}${item.quantity ? ` (${item.quantity})` : ""} · ${item.location}`;
    keyboard.text(truncateLabel(label), `pick:${action}:${item.id}`).row();
  }

  return keyboard;
}

function ambiguityReply(query: string, action: MatchAction, candidates: Item[]): Reply {
  const heading = `⚠️ <b>RIFERIMENTO AMBIGUO</b> — "${esc(query)}" corrisponde a ${candidates.length} unità. Scegli:`;
  const list = candidates.map(
    (item, index) => `${index + 1}. <b>${esc(item.name)}</b> · ${esc(item.quantity ?? "q.tà n.d.")} · ${esc(LOCATION_LABEL[item.location] ?? item.location)} · <i>dal ${esc(formatDate(item.created_at))}</i>`,
  );
  const plainList = candidates.map(
    (item, index) => `${index + 1}. ${describeCandidate(item)}`,
  );

  return {
    html: [heading, "", ...list].join("\n"),
    plain: [`RIFERIMENTO AMBIGUO — "${query}" corrisponde a ${candidates.length} unità. Scegli:`, ...plainList].join("\n"),
    replyMarkup: ambiguityKeyboard(action, candidates),
  };
}

async function replyAmbiguity(
  ctx: Context,
  query: string,
  action: MatchAction,
  candidates: Item[],
): Promise<void> {
  const reply = ambiguityReply(query, action, candidates);

  await ctx.reply(reply.html, {
    parse_mode: "HTML",
    reply_markup: ambiguityKeyboard(action, candidates),
  });
}

type IntentResolution =
  | { kind: "ok"; pairs: Array<{ input: IntentItem; item: Item }>; missing: string[] }
  | { kind: "many"; query: string; candidates: Item[] };

function explicitLocation(input: IntentItem): Location | null {
  if (!input.location_explicit || !input.location) return null;
  return db.normalizeLocation(input.location);
}

function resolveIntentItems(inputs: IntentItem[]): IntentResolution {
  const pairs: Array<{ input: IntentItem; item: Item }> = [];
  const missing: string[] = [];

  for (const input of inputs) {
    if (!input.name) {
      continue;
    }

    const resolution = resolveItem(input.name, explicitLocation(input));

    if (resolution.kind === "none") {
      missing.push(input.name);
      continue;
    }

    if (resolution.kind === "many") {
      return { kind: "many", query: input.name, candidates: resolution.candidates };
    }

    pairs.push({ input, item: resolution.item });
  }

  return { kind: "ok", pairs, missing };
}

function locationFromText(text: string): Location | null {
  const lower = text.toLowerCase();
  if (/\bfrigo\b|\bfrigorifero\b/.test(lower)) return "frigo";
  if (/\bfreezer\b|\bcongelatore\b/.test(lower)) return "freezer";
  if (/\bdispensa\b|\bcredenza\b|\barmadio\b/.test(lower)) return "dispensa";
  return null;
}

const FINISH_ALL_RE =
  /\b(finit[oi]|finit[ae]|terminat[oi]|terminat[ae]|esaurit[oi]|esaurit[ae]|consumat[oi] tutt[oi]|mangiat[oi] tutt[oi]|bevut[oi] tutt[oi]|non ne (?:ho|resta|restano) pi[uù]|non ce ne)\b/i;

function consumeAmount(input: IntentItem, text: string): ConsumptionAmount {
  if (input.amount) {
    const parsed = parseAmount(input.amount);
    if (parsed) return parsed;
  }
  if (FINISH_ALL_RE.test(text)) return "all";
  return "needs-amount";
}

function consumptionHtml(result: db.ConsumeResult): string {
  const name = esc(result.item.name);

  switch (result.status) {
    case "updated":
      return `🍽️ <b>${name}</b> — consumo registrato: -${esc(result.consumed)}. Ne restano ${esc(result.remaining)}.`;
    case "removed":
      return `🗑️ <b>${name}</b> esaurito. Archiviato in ${TERMS.consumptions}.`;
    case "unit-mismatch":
      return `⚠️ <b>${name}</b> è registrato come "${esc(result.item.quantity ?? "quantità non nota")}": indica la quantità con la stessa unità.`;
    case "needs-amount":
      return `⚠️ <b>${name}</b>: quanto ne hai consumato? Rispondi con la quantità, es. "200g", "2" o "tutto".`;
  }
}

function consumptionPlain(result: db.ConsumeResult): string {
  const name = result.item.name;

  switch (result.status) {
    case "updated":
      return `🍽️ ${name} — consumo registrato: -${result.consumed}. Ne restano ${result.remaining}.`;
    case "removed":
      return `🗑️ ${name} esaurito. Archiviato in ${TERMS.consumptions}.`;
    case "unit-mismatch":
      return `⚠️ ${name} è registrato come "${result.item.quantity ?? "quantità non nota"}": indica la quantità con la stessa unità.`;
    case "needs-amount":
      return `⚠️ ${name}: quanto ne hai consumato? Rispondi con la quantità, es. "200g", "2" o "tutto".`;
  }
}

async function handleIntent(chatId: number | undefined, text: string): Promise<Reply> {
  const { intent, items, query, note, location } = await parseIntent(
    text,
    inventoryContext(),
    history.slice(0, -1),
  );

  switch (intent) {
    case "add": {
      // La zona scritta nel messaggio vale per tutti gli item solo se l'LLM
      // non ne ha già indicata una per ciascuno.
      const textLocation = items.some((entry) => entry.location_explicit)
        ? null
        : locationFromText(text);
      const html: string[] = [];
      const plain: string[] = [];

      for (const input of items.filter((entry) => entry.name)) {
        const named = explicitLocation(input) ?? textLocation;
        const place = named ?? guessLocation(input.name) ?? db.normalizeLocation(input.location);
        const expires = input.expires_at ? parseExpiry(input.expires_at) : null;
        const { item, action } = db.addItem({
          name: input.name,
          quantity: input.quantity,
          location: place,
          expires_at: expires,
          op: input.op ?? "add",
          locationExplicit: named !== null,
        });

        const sign = action === "updated" ? "✏️" : "➕";
        const details = [
          item.quantity,
          LOCATION_LABEL[item.location] ?? item.location,
          item.expires_at ? `scade il ${formatDate(item.expires_at)}` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const suffix =
          action === "merged" ? " · totale aggiornato" : action === "updated" ? " · corretto" : "";

        html.push(`${sign} <b>${esc(item.name)}</b>${details ? ` · ${esc(details)}` : ""}${suffix}`);
        plain.push(`${sign} ${item.name}${details ? ` · ${details}` : ""}${suffix}`);
      }

      if (html.length === 0) {
        return { html: "Non ho capito cosa acquisire.", plain: "Non ho capito cosa acquisire." };
      }

      return {
        html: `<b>ACQUISIZIONE REGISTRATA:</b>\n${html.join("\n")}\n\nSpecimen inseriti in ${TERMS.inventory}. Il conto alla rovescia è iniziato.`,
        plain: `ACQUISIZIONE REGISTRATA:\n${plain.join("\n")}\n\nSpecimen inseriti in ${TERMS.inventory}. Il conto alla rovescia è iniziato.`,
      };
    }

    case "open": {
      const resolution = resolveIntentItems(items);

      if (resolution.kind === "many") {
        if (chatId !== undefined) {
          setPending(chatId, {
            kind: "pick",
            action: "open",
            candidates: resolution.candidates,
            query: resolution.query,
            at: Date.now(),
          });
        }
        return ambiguityReply(resolution.query, "open", resolution.candidates);
      }

      const html: string[] = [];
      const plain: string[] = [];

      for (const missing of resolution.missing) {
        html.push(`⚠️ "${esc(missing)}" non presente nei ${TERMS.inventory}.`);
        plain.push(`⚠️ "${missing}" non presente nei ${TERMS.inventory}.`);
      }

      for (const { input, item } of resolution.pairs) {
        const daysAgo = input.opened_days_ago ?? 0;
        const openedAt =
          daysAgo > 0 ? new Date(Date.now() - daysAgo * 86_400_000).toISOString() : null;
        const shelf = input.shelf_days_after_open ?? shelfDaysAfterOpen(item.name) ?? undefined;
        const opened = db.openItem(item.id, { shelfDays: shelf, openedAt });

        // Aperto, un prodotto da dispensa va in frigo (pesto, sughi, confetture...).
        const moved =
          opened && opened.location === "dispensa" && isFridgeAfterOpen(item.name)
            ? db.moveItem(opened.id, "frigo")
            : undefined;

        const days = (moved ?? opened)?.shelf_days_after_open;
        const when = daysAgo > 0 ? ` (circa ${Math.round(daysAgo)} gg fa)` : "";
        const where = moved ? " Spostato in frigo." : "";
        const window = days ? ` Finestra di consumo stimata: ~${days} giorni.` : "";

        html.push(`📖 <b>${esc(item.name)}</b> — apertura registrata${when}.${window}${where}`);
        plain.push(`📖 ${item.name} — apertura registrata${when}.${window}${where}`);
      }

      html.push("Il decadimento è stato avviato.");
      plain.push("Il decadimento è stato avviato.");

      return { html: html.join("\n"), plain: plain.join("\n") };
    }

    case "consume": {
      const resolution = resolveIntentItems(items);
      const amount = items[0] ? consumeAmount(items[0], text) : "needs-amount";

      if (resolution.kind === "many") {
        if (chatId !== undefined) {
          setPending(chatId, {
            kind: "pick",
            action: "finish",
            candidates: resolution.candidates,
            amount,
            query: resolution.query,
            at: Date.now(),
          });
        }
        return ambiguityReply(resolution.query, "finish", resolution.candidates);
      }

      const html: string[] = resolution.missing.map((missing) => `⚠️ "${esc(missing)}" non presente.`);
      const plain: string[] = resolution.missing.map((missing) => `⚠️ "${missing}" non presente.`);

      for (const { input, item } of resolution.pairs) {
        const outcome = db.consumeItem(item.id, consumeAmount(input, text));
        if (!outcome) continue;

        if (outcome.status === "needs-amount" && chatId !== undefined) {
          setPending(chatId, {
            kind: "amount",
            action: "consume",
            itemId: outcome.item.id,
            name: outcome.item.name,
            question: `quanto ne hai consumato di ${outcome.item.name}?`,
            at: Date.now(),
          });
        }

        html.push(consumptionHtml(outcome));
        plain.push(consumptionPlain(outcome));
      }

      return { html: html.join("\n"), plain: plain.join("\n") };
    }

    case "remove": {
      const bulk =
        items.some((entry) => /^(tutto|tutti|tutta|tutte|tutto quanto|tutto il resto)$/i.test(entry.name.trim())) ||
        /\b(svuota|rimuovi (?:tutto|tutti)|cancella (?:tutto|tutti)|azzera)\b/i.test(text);

      if (bulk) {
        return wipeReply(locationFromText(text), "remove");
      }

      const resolution = resolveIntentItems(items);

      if (resolution.kind === "many") {
        if (chatId !== undefined) {
          setPending(chatId, {
            kind: "pick",
            action: "remove",
            candidates: resolution.candidates,
            query: resolution.query,
            at: Date.now(),
          });
        }
        return ambiguityReply(resolution.query, "remove", resolution.candidates);
      }

      const html: string[] = resolution.missing.map((missing) => `⚠️ "${esc(missing)}" non presente.`);
      const plain: string[] = resolution.missing.map((missing) => `⚠️ "${missing}" non presente.`);

      for (const { item } of resolution.pairs) {
        db.removeItem(item.id);
        html.push(`🗑️ <b>${esc(item.name)}</b> smaltito dai ${TERMS.inventory}.`);
        plain.push(`🗑️ ${item.name} smaltito dai ${TERMS.inventory}.`);
      }

      return { html: html.join("\n"), plain: plain.join("\n") };
    }

    case "move": {
      const destination = location ?? locationFromText(query) ?? locationFromText(text);

      if (!destination) {
        return {
          html: "Dove lo sposto? Indica <b>frigo</b>, <b>freezer</b> o <b>dispensa</b>.",
          plain: "Dove lo sposto? Indica frigo, freezer o dispensa.",
        };
      }

      const resolution = resolveIntentItems(items);

      if (resolution.kind === "many") {
        if (chatId !== undefined) {
          setPending(chatId, {
            kind: "pick",
            action: "move",
            candidates: resolution.candidates,
            location: destination,
            query: resolution.query,
            at: Date.now(),
          });
        }
        return ambiguityReply(resolution.query, "move", resolution.candidates);
      }

      const html: string[] = resolution.missing.map((missing) => `⚠️ "${esc(missing)}" non presente.`);
      const plain: string[] = resolution.missing.map((missing) => `⚠️ "${missing}" non presente.`);
      const label = LOCATION_LABEL[destination] ?? destination;

      for (const { item } of resolution.pairs) {
        db.moveItem(item.id, destination);
        html.push(`📦 <b>${esc(item.name)}</b> — spostato in ${label}.`);
        plain.push(`📦 ${item.name} — spostato in ${label}.`);
      }

      if (html.length === 0) {
        return { html: "Non ho capito cosa spostare.", plain: "Non ho capito cosa spostare." };
      }

      return { html: html.join("\n"), plain: plain.join("\n") };
    }

    case "list": {
      const filter = location ?? locationFromText(query) ?? locationFromText(text);
      const inventory = filter
        ? db.listItems().filter((item) => item.location === filter)
        : db.listItems();
      return formatInventory(inventory, filter);
    }

    case "suggest": {
      const r = await suggestRecipes(inventoryContext(), notesContext(), query || text);
      return renderRecipes(r);
    }

    case "note": {
      const content = (note || text).trim();
      if (!content) {
        return { html: "Non ho capito cosa annotare.", plain: "Non ho capito cosa annotare." };
      }
      db.addNote(content);
      return {
        html: `🗒️ <b>${TERMS.observations}</b> aggiornate.\n<i>${esc(content)}</i>`,
        plain: `🗒️ ${TERMS.observations} aggiornate.\n${content}`,
      };
    }

    case "chat": {
      const reply = await chatReply(inventoryContext(), notesContext(), history, text);
      return { html: esc(reply), plain: reply };
    }
  }
}

async function downloadTelegramFile(ctx: Context, fileId: string): Promise<Buffer> {
  const file = await ctx.api.getFile(fileId);
  if (!file.file_path) throw new Error("Telegram non ha restituito file_path.");
  const url = `https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download Telegram fallito (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

function addReceiptItem(item: { name: string; quantity: string | null; location: string | null }): void {
  db.addItem({
    name: item.name,
    quantity: item.quantity,
    location: guessLocation(item.name) ?? item.location ?? "dispensa",
    locationExplicit: false,
  });
}

async function applyReceiptItems(ctx: Context, items: ReceiptItem[]): Promise<void> {
  if (items.length === 0) {
    await ctx.reply(
      "<b>NESSUN ALIMENTO RILEVATO.</b> Lo scontrino risulta illeggibile o privo di unità commestibili. Riprova con una foto più nitida.",
      { parse_mode: "HTML" },
    );
    return;
  }

  const confident = items.filter((i) => i.confidence !== "low");
  const uncertain = items.filter((i) => i.confidence === "low");

  const html: string[] = [];

  if (confident.length > 0) {
    for (const it of confident) {
      addReceiptItem(it);
    }
    html.push(`<b>ACQUISIZIONE REGISTRATA</b> — ${confident.length} unità:`);
    for (const it of confident) {
      html.push(
        `➕ <b>${esc(it.name)}</b>${it.quantity ? ` · ${esc(it.quantity)}` : ""} · ${esc(it.location ?? "dispensa")}`,
      );
    }
  }

  let keyboard: InlineKeyboard | undefined;
  if (uncertain.length > 0) {
    const chatId = ctx.chat?.id;
    if (chatId !== undefined) pendingReceipts.set(chatId, uncertain);

    html.push(`\n${SEP}\n⚠️ <b>ARTICOLI INCERTI DA VERIFICARE</b>`);
    uncertain.forEach((it, i) => {
      html.push(
        `<b>${i + 1}.</b> ${esc(it.name)}${it.quantity ? ` · ${esc(it.quantity)}` : ""}${it.location ? ` · ${esc(it.location)}` : ""}`,
      );
    });
    html.push(
      `\nConferma o correggi: "conferma tutti", "scarta il 2", "il 1 è pesto non latte"...`,
    );
    keyboard = new InlineKeyboard()
      .text("✅ Conferma tutti", "receipt:confirm_all")
      .text("🗑️ Scarta tutti", "receipt:discard_all");
  }

  await ctx.reply(html.join("\n"), {
    parse_mode: "HTML",
    ...(keyboard ? { reply_markup: keyboard } : {}),
  });
}

async function handleReceipt(ctx: Context, fileId: string, mimeType: string): Promise<void> {
  const buffer = await downloadTelegramFile(ctx, fileId);
  const { items } = await parseReceipt(buffer.toString("base64"), mimeType);
  await applyReceiptItems(ctx, items);
}

async function handleReceiptPdf(ctx: Context, fileId: string): Promise<void> {
  const buffer = await downloadTelegramFile(ctx, fileId);

  let text = "";
  try {
    text = await pdfToText(buffer);
  } catch (err) {
    log(`PDF: estrazione del testo non riuscita (${(err as Error).message})`);
  }

  if (text.replace(/\s+/g, "").length >= 60) {
    const { items } = await parseReceiptText(text);
    if (items.length > 0) {
      log(`PDF: ${items.length} alimenti riconosciuti dal testo.`);
      await applyReceiptItems(ctx, items);
      return;
    }
    log("PDF: testo letto ma nessun alimento riconosciuto, provo con le immagini.");
  }

  const pages = await pdfToImages(buffer, 2);
  if (pages.length === 0) {
    throw new Error("Il PDF non contiene pagine leggibili.");
  }

  const { items } = await parseReceiptImages(
    pages.map((page) => ({ data: page.data.toString("base64"), mimeType: page.mimeType })),
  );
  log(`PDF: ${pages.length} pagine lette come immagini, ${items.length} alimenti riconosciuti.`);
  await applyReceiptItems(ctx, items);
}

function applyReceiptFollowup(fu: ReceiptFollowup, pending: ReceiptItem[]): Reply {
  const html: string[] = [];
  const plain: string[] = [];

  if (fu.action === "confirm_all") {
    for (const it of pending) {
      addReceiptItem(it);
    }
    html.push(`<b>${pending.length} ARTICOLI CONFERMATI</b> e registrati in ${TERMS.inventory}.`);
    plain.push(`${pending.length} ARTICOLI CONFERMATI e registrati.`);
  } else if (fu.action === "discard_all") {
    html.push("Articoli incerti <b>SCARTATI</b>. Le unità certe dello scontrino restano nell'archivio.");
    plain.push("Articoli incerti scartati.");
  } else {
    html.push("<b>ACQUISIZIONE AGGIORNATA.</b>");
    plain.push("ACQUISIZIONE AGGIORNATA.");
    for (let i = 0; i < pending.length; i++) {
      const idx = i + 1;
      if (fu.discarded.includes(idx)) continue;
      const correction = fu.corrections.find((c) => c.index === idx);
      if (correction && correction.name) {
        addReceiptItem(correction);
        html.push(
          `➕ <b>${esc(correction.name)}</b>${correction.quantity ? ` · ${esc(correction.quantity)}` : ""} · ${esc(correction.location ?? "dispensa")}`,
        );
        plain.push(`➕ ${correction.name}`);
      } else if (fu.confirmed.includes(idx)) {
        const it = pending[i];
        addReceiptItem(it);
        html.push(
          `➕ <b>${esc(it.name)}</b>${it.quantity ? ` · ${esc(it.quantity)}` : ""} · ${esc(it.location ?? "dispensa")}`,
        );
        plain.push(`➕ ${it.name}`);
      }
    }
  }

  if (fu.comment) {
    html.push(`\n<i>${esc(fu.comment)}</i>`);
    plain.push(`\n${fu.comment}`);
  }

  return { html: html.join("\n"), plain: plain.join("\n") };
}

function wipeReply(scope: Location | null, source: "command" | "remove" = "command"): Reply {
  const target = scope ?? "all";
  const label = scope ? LOCATION_LABEL[scope] : "TUTTO L'INVENTARIO";
  const intro =
    source === "remove"
      ? `⚠️ <b>AZZERAMENTO DI INVENTARIO</b>\n\nStai chiedendo di rimuovere <b>${label}</b>. L'operazione non è reversibile.`
      : `⚠️ <b>SVUOTAMENTO</b>\n\nSto per rimuovere <b>${label}</b>. Confermi?`;

  return {
    html: `${intro}\n\n<i>Per azzerare anche la memoria e le osservazioni usa /reset.</i>`,
    plain: `${source === "remove" ? "AZZERAMENTO DI INVENTARIO" : "SVUOTAMENTO"}: rimuovere ${label}? Conferma.`,
    replyMarkup: new InlineKeyboard()
      .text("🗑️ Confermo", `wipe:confirm:${target}`)
      .text("Annulla", "wipe:cancel"),
  };
}

function wipeApply(scope: Location | "all"): Reply {
  const removed = db.removeAll(scope);
  const label = scope === "all" ? "TUTTO L'INVENTARIO" : (LOCATION_LABEL[scope] ?? scope);

  return {
    html: `🗑️ <b>${esc(label)}</b> svuotato. Unità rimosse: <b>${removed}</b>.`,
    plain: `${label} svuotato. Unità rimosse: ${removed}.`,
  };
}

function runPickedAction(
  chatId: number | undefined,
  action: "open" | "finish" | "remove" | "move",
  item: Item,
  amount: ConsumptionAmount = "needs-amount",
  location?: Location,
): Reply {
  if (action === "open") {
    const shelf = shelfDaysAfterOpen(item.name) ?? undefined;
    let opened = db.openItem(item.id, { shelfDays: shelf });
    let moved = false;

    if (opened && opened.location === "dispensa" && isFridgeAfterOpen(item.name)) {
      opened = db.moveItem(opened.id, "frigo");
      moved = true;
    }

    const days = opened?.shelf_days_after_open;
    const window = days ? ` Finestra di consumo stimata: ~${days} giorni.` : "";
    const where = moved ? " Spostato in frigo." : "";
    return {
      html: `📖 <b>${esc(item.name)}</b> — apertura registrata.${window}${where}`,
      plain: `📖 ${item.name} — apertura registrata.${window}${where}`,
    };
  }

  if (action === "finish") {
    const outcome = db.consumeItem(item.id, amount);
    if (!outcome) return { html: "Unità non trovata.", plain: "Unità non trovata." };

    if (outcome.status === "needs-amount" && chatId !== undefined) {
      setPending(chatId, {
        kind: "amount",
        action: "consume",
        itemId: item.id,
        name: item.name,
        question: `quanto ne hai consumato di ${item.name}?`,
        at: Date.now(),
      });
    }

    return { html: consumptionHtml(outcome), plain: consumptionPlain(outcome) };
  }

  if (action === "remove") {
    db.removeItem(item.id);
    return {
      html: `🗑️ <b>${esc(item.name)}</b> smaltito dai ${TERMS.inventory}.`,
      plain: `🗑️ ${item.name} smaltito dai ${TERMS.inventory}.`,
    };
  }

  const target = location ?? item.location;
  db.moveItem(item.id, target);
  return {
    html: `📦 <b>${esc(item.name)}</b> — spostato in ${esc(LOCATION_LABEL[target] ?? target)}.`,
    plain: `📦 ${item.name} — spostato in ${LOCATION_LABEL[target] ?? target}.`,
  };
}

bot.command("start", async (ctx) => {
  const html = [
    "<b>INIZIALIZZAZIONE COMPLETA.</b>",
    "",
    `<code>${box(["T.O.R.E.", "The Obscure", "Refrigerator Entity"])}</code>`,
    "",
    "Unità di monitoraggio refrigerazione assegnata alla tua dispensa.",
    "",
    "<b>MANDATO UFFICIALE</b> — prevenire lo spreco alimentare.",
    "<b>MANDATO EFFETTIVO</b> — assistere le tue verdure dimenticate mentre raggiungono una consapevolezza propria.",
    "",
    "<b>PROTOCOLLI</b>",
    `<code>/lista [zona]</code> — ${TERMS.inventory}`,
    `<code>/scadenze</code> — ${TERMS.expirations}`,
    `<code>/suggerisci</code> — ${TERMS.recommendations}`,
    `<code>/memoria</code> — ${TERMS.memory}`,
    "<code>/status</code> — stato del sistema",
    "<code>/aiuto</code> — protocolli disponibili",
    "",
    'Parlami pure liberamente: "ho comprato 3 kinder brioss", "ne ho mangiata una", "cosa cucino? veloce e proteico".',
    "Puoi anche mandare un <b>vocale</b>: lo trascrivo e lo tratto come un messaggio.",
  ].join("\n");
  const keyboard = new InlineKeyboard()
    .text("📋 Lista", "quick:list")
    .text("⏳ Scadenze", "quick:expiring")
    .row()
    .text("🍳 Suggerisci", "quick:cook")
    .text("❓ Aiuto", "quick:help");
  await ctx.reply(html, { parse_mode: "HTML", reply_markup: keyboard });
});

function helpHtml(): string {
  return [
    "<b>PROTOCOLLI DISPONIBILI</b>",
    `<code>/lista [zona]</code> — ${TERMS.inventory} (es. <code>/lista frigo</code>)`,
    `<code>/scadenze</code> — ${TERMS.expirations} (prossimi 3 giorni)`,
    `<code>/suggerisci [filtri]</code> — ${TERMS.recommendations}`,
    "<code>/digest</code> — invia ora il report scadenze",
    "<code>/apri &lt;nome&gt;</code> — registra l'apertura di una confezione",
    `<code>/finisci &lt;nome&gt;</code> — registra il consumo di una unità (a zero archivia)`,
    "<code>/elimina &lt;nome&gt;</code> — smaltimento specimen",
    "<code>/svuota [zona]</code> — rimuove tutta la zona (chiede conferma)",
    `<code>/memoria</code> — ${TERMS.memory} (ultimi eventi)`,
    `<code>/nota &lt;testo&gt;</code> — aggiungi una ${TERMS.observations} da ricordare`,
    `<code>/osservazioni</code> — elenca le ${TERMS.observations}`,
    "<code>/eliminanota &lt;id&gt;</code> — rimuovi una nota",
    "<code>/reset</code> — azzera inventario, memoria e note (chiede conferma)",
    "<code>/status</code> — stato del bot e del database",
    "<code>/privacy</code> — come vengono trattati i dati",
    "",
    "Oppure parlami in modo naturale (anche le preferenze: \"il cavolfiore mi fa schifo\").",
    "Le quantità si aggiornano: \"ho comprato 3 kinder brioss\", \"ne ho mangiata una\", \"ho usato 200g di farina\".",
    "Se ti sbagli, correggi: \"la margarina sono 250 grammi\" sostituisce la quantità, non la duplica.",
    "Gli spostamenti sono espliciti: \"sposta il pesto in frigo\". Il pesto aperto ci finisce da solo.",
    "Puoi anche mandare un vocale: lo trascrivo e lo tratto come un messaggio.",
  ].join("\n");
}

bot.command(["aiuto", "help"], async (ctx) => {
  await ctx.reply(helpHtml(), { parse_mode: "HTML" });
});

bot.command("privacy", async (ctx) => {
  await ctx.reply(PRIVACY_TEXT);
});

bot.command("lista", async (ctx) => {
  const filter = locationFromText((ctx.match ?? "").trim());
  const items = filter
    ? db.listItems().filter((item) => item.location === filter)
    : db.listItems();
  await ctx.reply(formatInventory(items, filter).html, {
    parse_mode: "HTML",
    reply_markup: inventoryKeyboard(items, filter),
  });
});

bot.command(["scadenze", "scadenza"], async (ctx) => {
  const items = expiringItems(3);
  await ctx.reply(formatExpiring(items).html, {
    parse_mode: "HTML",
    ...(items.length > 0
      ? { reply_markup: new InlineKeyboard().text("🍳 Cucina con questi", "quick:cook") }
      : {}),
  });
});

bot.command("status", async (ctx) => {
  const last = db.recentEvents(1)[0];
  const sizeKb = fs.existsSync(config.dbPath)
    ? Math.round(fs.statSync(config.dbPath).size / 1024)
    : null;
  const lines = [
    "<b>SYSTEM STATUS</b>",
    `<code>uptime</code> ${formatUptime(process.uptime())}`,
    `<code>modello</code> ${esc(config.llmModel)} · vision ${esc(config.llmVisionModel)}`,
    `<code>unità</code> ${db.countItems()} · <code>note</code> ${db.countNotes()} · <code>eventi</code> ${db.countEvents()}`,
    `<code>database</code> ${sizeKb !== null ? `${sizeKb} KB` : "n/d"}`,
    last
      ? `<code>ultimo evento</code> ${esc(EVENT_LABEL[last.type] ?? last.type)} · ${esc(last.item_name)} · ${formatDate(last.created_at)}`
      : "<code>ultimo evento</code> —",
    `<code>ultimo backup</code> ${latestBackup() ?? "—"}`,
    `<code>digest</code> ${config.digestHour}:00 (${esc(config.timezone)})`,
    ...(dedupe.merged > 0 ? [`<code>deduplica</code> ${dedupe.merged} righe unite all'avvio`] : []),
  ];
  await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
});

bot.command("digest", async (ctx) => {
  await withTyping(ctx, () => sendDigest(true));
});

bot.command("memoria", async (ctx) => {
  const events = db.recentEvents(20);
  if (events.length === 0) {
    await ctx.reply(`<b>${TERMS.memory}</b> — nessun evento registrato. L'entità osserva in silenzio.`, {
      parse_mode: "HTML",
    });
    return;
  }
  const lines = events.map((e) => {
    const date = new Date(e.created_at).toLocaleString("it-IT", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    return `· ${date} — <b>${esc(e.item_name)}</b> [${EVENT_LABEL[e.type] ?? e.type}]`;
  });
  await ctx.reply(`<b>${TERMS.memory}</b> — ultimi eventi:\n\n${lines.join("\n")}`, {
    parse_mode: "HTML",
  });
});

bot.command("nota", async (ctx) => {
  const content = (ctx.match ?? "").trim();
  if (!content) {
    await ctx.reply("Uso: <code>/nota &lt;testo&gt;</code>, es. /nota il cavolfiore mi fa schifo", {
      parse_mode: "HTML",
    });
    return;
  }
  db.addNote(content);
  await ctx.reply(`🗒️ <b>${TERMS.observations}</b> aggiornate.\n<i>${esc(content)}</i>`, {
    parse_mode: "HTML",
  });
});

bot.command("osservazioni", async (ctx) => {
  const notes = db.listNotes();
  if (notes.length === 0) {
    await ctx.reply(`<b>${TERMS.observations}</b> — nessuna nota registrata. L'entità non ha ancora nulla da ricordare.`, {
      parse_mode: "HTML",
    });
    return;
  }
  const lines = notes.map((n) => `<b>${n.id}</b> — ${esc(n.content)}`);
  await ctx.reply(`<b>${TERMS.observations}</b>:\n\n${lines.join("\n")}`, {
    parse_mode: "HTML",
  });
});

bot.command("eliminanota", async (ctx) => {
  const id = Number((ctx.match ?? "").trim());
  if (!Number.isInteger(id) || id <= 0) {
    await ctx.reply("Uso: <code>/eliminanota &lt;id&gt;</code> (l'id lo trovi con /osservazioni)", {
      parse_mode: "HTML",
    });
    return;
  }
  const ok = db.deleteNote(id);
  await ctx.reply(
    ok
      ? `🗑️ Nota <b>${id}</b> rimossa.`
      : `Nota <b>${id}</b> non trovata.`,
    { parse_mode: "HTML" },
  );
});

bot.command("reset", async (ctx) => {
  const confirm = (ctx.match ?? "").trim().toLowerCase();

  if (confirm !== "conferma") {
    await ctx.reply(
      [
        "⚠️ <b>PROTOCOLLO DI AZZERAMENTO</b>",
        "",
        `Cancella <b>tutto</b>: ${TERMS.inventory}, ${TERMS.memory} e le ${TERMS.observations}.`,
        "L'operazione non è reversibile.",
        "",
        "Per confermare scrivi <code>/reset conferma</code>.",
      ].join("\n"),
      { parse_mode: "HTML" },
    );

    return;
  }

  const cleared = db.resetAll();

  history.length = 0;
  pendingReceipts.clear();
  await ctx.reply(
    [
      "♻️ <b>AZZERAMENTO COMPLETO.</b>",
      "",
      `Specimen rimossi: ${cleared.items}`,
      `Eventi archiviati: ${cleared.events}`,
      `Osservazioni rimosse: ${cleared.notes}`,
      "",
      "L'entità riparte da un contenitore vuoto.",
    ].join("\n"),
    { parse_mode: "HTML" },
  );
});

bot.command("suggerisci", async (ctx) => {
  const query = (ctx.match ?? "").trim();
  if (!query) {
    await ctx.reply("Specifica la richiesta, es. <code>/suggerisci veloce e fresco</code>", {
      parse_mode: "HTML",
    });
    return;
  }
  try {
    const r = await withTyping(ctx, () => suggestRecipes(inventoryContext(), notesContext(), query));
    await ctx.reply(renderRecipes(r).html, { parse_mode: "HTML" });
  } catch (err) {
    error("Errore nella generazione delle ricette:", err);
    await ctx.reply("<b>ERRORE DI TRASMISSIONE.</b> Riprova tra poco.", { parse_mode: "HTML" });
  }
});

bot.command("apri", async (ctx) => {
  const name = (ctx.match ?? "").trim();

  if (!name) {
    await ctx.reply("Uso: <code>/apri &lt;nome&gt;</code>", { parse_mode: "HTML" });

    return;
  }

  const resolution = resolveItem(name);

  if (resolution.kind === "none") {
    await ctx.reply(`"${esc(name)}" non presente nei ${TERMS.inventory}.`, { parse_mode: "HTML" });

    return;
  }

  if (resolution.kind === "many") {
    await replyAmbiguity(ctx, name, "open", resolution.candidates);

    return;
  }

  const reply = runPickedAction(ctx.chat?.id, "open", resolution.item);
  await ctx.reply(reply.html, { parse_mode: "HTML" });
});

bot.command(["finisci", "consuma"], async (ctx) => {
  const name = (ctx.match ?? "").trim();

  if (!name) {
    await ctx.reply("Uso: <code>/finisci &lt;nome&gt;</code> — registra il consumo di una unità.", {
      parse_mode: "HTML",
    });

    return;
  }

  const resolution = resolveItem(name);

  if (resolution.kind === "none") {
    await ctx.reply(`"${esc(name)}" non presente.`, { parse_mode: "HTML" });

    return;
  }

  if (resolution.kind === "many") {
    await replyAmbiguity(ctx, name, "finish", resolution.candidates);

    return;
  }

  const reply = runPickedAction(ctx.chat?.id, "finish", resolution.item);
  await ctx.reply(reply.html, { parse_mode: "HTML" });
});

bot.command("elimina", async (ctx) => {
  const name = (ctx.match ?? "").trim();

  if (!name) {
    await ctx.reply("Uso: <code>/elimina &lt;nome&gt;</code>", { parse_mode: "HTML" });

    return;
  }

  const resolution = resolveItem(name);

  if (resolution.kind === "none") {
    await ctx.reply(`"${esc(name)}" non presente.`, { parse_mode: "HTML" });

    return;
  }

  if (resolution.kind === "many") {
    await replyAmbiguity(ctx, name, "remove", resolution.candidates);

    return;
  }

  const reply = runPickedAction(ctx.chat?.id, "remove", resolution.item);
  await ctx.reply(reply.html, { parse_mode: "HTML" });
});

bot.command("svuota", async (ctx) => {
  const scope = locationFromText((ctx.match ?? "").trim());
  const reply = wipeReply(scope);
  await ctx.reply(reply.html, {
    parse_mode: "HTML",
    ...(reply.replyMarkup ? { reply_markup: reply.replyMarkup } : {}),
  });
});

async function handlePendingReply(ctx: Context, text: string): Promise<boolean> {
  const chatId = ctx.chat?.id;
  if (chatId === undefined) return false;

  const pending = getPending(chatId);
  if (!pending) return false;

  if (isCancelReply(text)) {
    clearPending(chatId);
    const reply = {
      html: "Operazione annullata. Nulla è stato registrato.",
      plain: "Operazione annullata. Nulla è stato registrato.",
    };
    remember("assistant", reply.plain);
    await ctx.reply(reply.html, { parse_mode: "HTML" });
    return true;
  }

  if (pending.kind === "amount") {
    const amount = parseAmountReply(text);

    if (amount) {
      clearPending(chatId);
      const outcome = db.consumeItem(pending.itemId, amount);
      const reply = outcome
        ? { html: consumptionHtml(outcome), plain: consumptionPlain(outcome) }
        : { html: "Unità non trovata.", plain: "Unità non trovata." };
      remember("assistant", reply.plain);
      await ctx.reply(reply.html, { parse_mode: "HTML" });
      return true;
    }

    // Risposta breve e incomprensibile: chiedi di nuovo senza perdere il contesto.
    if (text.trim().length <= 24) {
      const reply = {
        html: `⚠️ Non ho capito la quantità di <b>${esc(pending.name)}</b>. Rispondi con un numero e un'unità (es. <b>83g</b>, <b>0,5 l</b>, <b>2</b>) o <b>tutto</b>.`,
        plain: `Non ho capito la quantità di ${pending.name}. Rispondi con numero e unità, oppure "tutto".`,
      };
      remember("assistant", reply.plain);
      await ctx.reply(reply.html, { parse_mode: "HTML" });
      return true;
    }

    clearPending(chatId);
    return false;
  }

  if (pending.kind === "pick") {
    const index = parsePickReply(text, pending.candidates.length);

    if (index) {
      clearPending(chatId);
      const item = pending.candidates[index - 1];
      const reply = runPickedAction(chatId, pending.action, item, pending.amount, pending.location);
      remember("assistant", reply.plain);
      await ctx.reply(reply.html, { parse_mode: "HTML" });
      return true;
    }

    // Non è una scelta: il messaggio prosegue nel flusso normale.
    clearPending(chatId);
  }

  return false;
}

async function handleUserText(ctx: Context, text: string): Promise<void> {
  remember("user", text);

  const chatId = ctx.chat?.id;
  const pending = chatId !== undefined ? pendingReceipts.get(chatId) : undefined;
  if (pending && pending.length > 0) {
    const fu = await withTyping(ctx, () => parseReceiptFollowup(text, pending));
    if (fu.action !== "cancel") {
      pendingReceipts.delete(chatId!);
      const reply = applyReceiptFollowup(fu, pending);
      remember("assistant", reply.plain);
      await ctx.reply(reply.html, { parse_mode: "HTML" });
      return;
    }
  }

  // Quantità o scelta rimasta in sospeso: la rispondi qui, senza rifare tutto.
  if (await handlePendingReply(ctx, text)) return;

  const reply = await withTyping(ctx, () => handleIntent(chatId, text));
  remember("assistant", reply.plain);
  await ctx.reply(reply.html, {
    parse_mode: "HTML",
    ...(reply.replyMarkup ? { reply_markup: reply.replyMarkup } : {}),
  });
}

async function handleVoice(ctx: Context, fileId: string, mimeType: string): Promise<void> {
  const buffer = await downloadTelegramFile(ctx, fileId);
  const text = await withTyping(ctx, () => transcribe(buffer, mimeType));
  if (!text) {
    await ctx.reply("Non ho capito il vocale. Riprova o scrivi il messaggio.", { parse_mode: "HTML" });
    return;
  }

  await ctx.reply(`🎙️ <i>${esc(text)}</i>`, { parse_mode: "HTML" });
  await handleUserText(ctx, text);
}

bot.on("message:text", async (ctx) => {
  try {
    await handleUserText(ctx, ctx.message.text);
  } catch (err) {
    error("Errore nella gestione del messaggio:", err);

    if (err instanceof LlmError) {
      log(`LLM non disponibile (status ${err.status ?? "n/d"}, retryable ${err.retryable})`);
      // Nessuna modifica parziale: l'intento non è stato applicato.
      await ctx.reply(
        [
          "<b>CANALE DI ELABORAZIONE NON DISPONIBILE.</b>",
          "Il modello non ha risposto dopo i tentativi previsti: il messaggio <b>non</b> è stato applicato all'inventario.",
          "Rimandalo tra qualche istante.",
        ].join("\n"),
        { parse_mode: "HTML" },
      );
      return;
    }

    await ctx.reply("<b>ERRORE DI TRASMISSIONE.</b> Riprova.", { parse_mode: "HTML" });
  }
});

bot.on("message:voice", async (ctx) => {
  try {
    const voice = ctx.message.voice;
    await handleVoice(ctx, voice.file_id, voice.mime_type ?? "audio/ogg");
  } catch (err) {
    error("Trascrizione del vocale non riuscita", err);
    await ctx.reply("<b>VOCALE NON TRASCRIVIBILE.</b> Riprova o scrivi il messaggio.", {
      parse_mode: "HTML",
    });
  }
});

bot.on("message:audio", async (ctx) => {
  try {
    const audio = ctx.message.audio;
    if (audio.file_size && audio.file_size > 20 * 1024 * 1024) {
      await ctx.reply("File troppo grande: il limite di download dei bot Telegram è 20 MB.", {
        parse_mode: "HTML",
      });
      return;
    }
    await handleVoice(ctx, audio.file_id, audio.mime_type ?? "audio/mpeg");
  } catch (err) {
    error("Trascrizione dell'audio non riuscita", err);
    await ctx.reply("<b>AUDIO NON TRASCRIVIBILE.</b> Riprova o scrivi il messaggio.", {
      parse_mode: "HTML",
    });
  }
});

bot.on("message:photo", async (ctx) => {
  try {
    const photo = ctx.message.photo;
    const largest = photo[photo.length - 1];
    await withTyping(ctx, () => handleReceipt(ctx, largest.file_id, "image/jpeg"));
  } catch (err) {
    error("Errore nella lettura dello scontrino:", err);
    await ctx.reply("<b>ERRORE DI TRASMISSIONE.</b> Riprova.", { parse_mode: "HTML" });
  }
});

bot.on("message:document", async (ctx) => {
  const doc = ctx.message.document;
  const mime = doc.mime_type ?? "";
  const name = (doc.file_name ?? "").toLowerCase();
  const isPdf = mime === "application/pdf" || name.endsWith(".pdf");
  const isImage = mime.startsWith("image/");
  const isAudio = mime.startsWith("audio/");

  if (!isPdf && !isImage && !isAudio) {
    await ctx.reply("Posso leggere immagini, PDF e vocali/audio.", { parse_mode: "HTML" });
    return;
  }

  if (doc.file_size && doc.file_size > 20 * 1024 * 1024) {
    await ctx.reply("File troppo grande: il limite di download dei bot Telegram è 20 MB.", {
      parse_mode: "HTML",
    });
    return;
  }

  try {
    await withTyping(ctx, () =>
      isPdf
        ? handleReceiptPdf(ctx, doc.file_id)
        : isAudio
          ? handleVoice(ctx, doc.file_id, mime)
          : handleReceipt(ctx, doc.file_id, mime),
    );
  } catch (err) {
    error("Errore nella lettura del documento:", err);
    await ctx.reply(
      isPdf
        ? "<b>PDF NON LEGGIBILE.</b> Potrebbe essere protetto da password o danneggiato. Prova a stamparlo come immagine."
        : isAudio
          ? "<b>AUDIO NON TRASCRIVIBILE.</b> Riprova o scrivi il messaggio."
          : "<b>ERRORE DI TRASMISSIONE.</b> Riprova.",
      { parse_mode: "HTML" },
    );
  }
});

bot.callbackQuery(/^receipt:(confirm_all|discard_all)$/, async (ctx) => {
  const chatId = ctx.chat?.id;
  const pending = chatId !== undefined ? pendingReceipts.get(chatId) : undefined;
  if (!pending || pending.length === 0) {
    await ctx.answerCallbackQuery({ text: "Nessuna conferma in sospeso." });
    return;
  }

  if (ctx.match[1] === "confirm_all") {
    pendingReceipts.delete(chatId!);
    for (const it of pending) {
      addReceiptItem(it);
    }
    const lines = pending
      .map(
        (it) =>
          `➕ <b>${esc(it.name)}</b>${it.quantity ? ` · ${esc(it.quantity)}` : ""} · ${esc(it.location ?? "dispensa")}`,
      )
      .join("\n");
    await ctx.answerCallbackQuery({ text: "Tutti gli articoli incerti confermati." });
    await ctx.editMessageText(
      `<b>ACQUISIZIONE CONFERMATA.</b> ${pending.length} unità registrate in ${TERMS.inventory}:\n\n${lines}`,
      { parse_mode: "HTML" },
    );
  } else {
    pendingReceipts.delete(chatId!);
    await ctx.answerCallbackQuery({ text: "Articoli incerti scartati." });
    await ctx.editMessageText(
      "Articoli incerti <b>SCARTATI</b>. Le unità certe dello scontrino restano nell'archivio.",
      { parse_mode: "HTML" },
    );
  }
});

bot.callbackQuery(/^quick:list(?::(frigo|freezer|dispensa))?$/, async (ctx) => {
  const filter = (ctx.match[1] as Location | undefined) ?? null;
  const items = filter
    ? db.listItems().filter((item) => item.location === filter)
    : db.listItems();
  const html = formatInventory(items, filter).html;
  await ctx.answerCallbackQuery({ text: "Inventario aggiornato." });
  try {
    await ctx.editMessageText(html, {
      parse_mode: "HTML",
      reply_markup: inventoryKeyboard(items, filter),
    });
  } catch {
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: inventoryKeyboard(items, filter) });
  }
});

bot.callbackQuery("quick:expiring", async (ctx) => {
  const items = expiringItems(3);
  await ctx.answerCallbackQuery({
    text: items.length > 0 ? `${items.length} unità in scadenza.` : "Nessuna scadenza vicina.",
  });
  await ctx.reply(formatExpiring(items).html, {
    parse_mode: "HTML",
    ...(items.length > 0
      ? { reply_markup: new InlineKeyboard().text("🍳 Cucina con questi", "quick:cook") }
      : {}),
  });
});

bot.callbackQuery("quick:cook", async (ctx) => {
  await ctx.answerCallbackQuery({ text: "Preparo una ricetta con le anomalie." });
  try {
    const result = await withTyping(ctx, () =>
      suggestRecipes(
        inventoryContext(),
        notesContext(),
        "usa prima gli alimenti in scadenza, ricetta veloce",
      ),
    );
    await ctx.reply(renderRecipes(result).html, { parse_mode: "HTML" });
  } catch (err) {
    error("Ricetta rapida non riuscita:", err);
    await ctx.reply("<b>ERRORE DI TRASMISSIONE.</b> Riprova tra poco.", { parse_mode: "HTML" });
  }
});

bot.callbackQuery("quick:help", async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.reply(helpHtml(), { parse_mode: "HTML" });
});

bot.callbackQuery(/^wipe:confirm:(all|frigo|freezer|dispensa)$/, async (ctx) => {
  const scope = ctx.match[1] === "all" ? "all" : (ctx.match[1] as Location);
  const reply = wipeApply(scope);
  await ctx.answerCallbackQuery({ text: "Inventario svuotato." });
  await ctx.editMessageText(reply.html, { parse_mode: "HTML" }).catch(async () => {
    await ctx.reply(reply.html, { parse_mode: "HTML" });
  });
});

bot.callbackQuery("wipe:cancel", async (ctx) => {
  await ctx.answerCallbackQuery({ text: "Operazione annullata." });
  await ctx
    .editMessageText("Svuotamento annullato. Nulla è stato rimosso.", { parse_mode: "HTML" })
    .catch(() => {});
});

bot.callbackQuery(/^item:(finish|open):(\d+)$/, async (ctx) => {
  const action = ctx.match[1] as "finish" | "open";
  const id = Number(ctx.match[2]);
  const item = db.getItem(id);
  if (!item) {
    await ctx.answerCallbackQuery({ text: "Unità non trovata." });
    return;
  }

  const reply = runPickedAction(ctx.chat?.id, action, item);
  const summary = reply.plain.split("\n")[0] ?? item.name;
  await ctx.answerCallbackQuery({ text: summary.slice(0, 190) });

  const items = db.listItems();
  await ctx
    .editMessageText(formatInventory(items).html, {
      parse_mode: "HTML",
      reply_markup: inventoryKeyboard(items),
    })
    .catch(() => {});
});

bot.callbackQuery(/^pick:(open|finish|remove|move):(\d+)$/, async (ctx) => {
  const action = ctx.match[1] as "open" | "finish" | "remove" | "move";
  const id = Number(ctx.match[2]);
  const item = db.getItem(id);
  if (!item) {
    await ctx.answerCallbackQuery({ text: "Unità non trovata." });

    return;
  }

  const chatId = ctx.chat?.id;
  const pending = chatId !== undefined ? getPending(chatId) : undefined;
  const amount = pending?.kind === "pick" ? pending.amount : undefined;
  const location = pending?.kind === "pick" ? pending.location : undefined;

  if (chatId !== undefined) clearPending(chatId);

  const reply = runPickedAction(chatId, action, item, amount, location);

  await ctx.answerCallbackQuery({ text: `${item.name}: operazione registrata.` });
  await ctx.editMessageText(reply.html, { parse_mode: "HTML" }).catch(() => {});
});

function localDateTime(date: Date): { dateKey: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const dateKey = `${value("year")}-${value("month")}-${value("day")}`;
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: config.timezone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(date),
  );
  return { dateKey, hour };
}

let lastDigestDate = "";

async function sendDigest(force = false): Promise<void> {
  try {
    const items = expiringItems(3);
    if (items.length === 0 && !force) {
      log("Digest: nessuna scadenza, salto.");
      return;
    }

    let recipeBlock = "";
    if (items.length > 0) {
      try {
        const result = await suggestRecipes(
          inventoryContext(),
          notesContext(),
          "usa prima gli alimenti in scadenza, ricetta veloce",
        );
        const recipe = result.recipes[0];
        if (recipe) {
          recipeBlock = [
            "",
            `<b>🍳 ${esc(recipe.name)}</b>`,
            recipe.ingredients.map((ingredient) => `• ${esc(ingredient)}`).join("\n"),
          ].join("\n");
        }
      } catch (err) {
        error("Digest: ricetta non riuscita", err);
      }
    }

    const html =
      items.length > 0
        ? [
            "<b>☀️ REPORT MATTUTINO</b>",
            `<i>${items.length} unità richiedono attenzione.</i>`,
            "",
            ...items.map((item) => {
              const u = urgency(item);
              return `${u?.emoji ?? "🟠"} <b>${esc(item.name)}</b>${item.quantity ? ` · ${esc(item.quantity)}` : ""} — <i>${esc(expiryLine(item))}</i>`;
            }),
            recipeBlock,
          ].join("\n")
        : [
            "<b>☀️ REPORT MATTUTINO</b>",
            "Nessuna unità in scadenza nei prossimi 3 giorni. La dispensa è sotto controllo.",
          ].join("\n");

    await bot.api.sendMessage(config.ownerUserId, html, { parse_mode: "HTML" });
    log(`Digest inviato (${items.length} scadenze).`);
  } catch (err) {
    error("Invio del digest non riuscito", err);
  }
}

function startDigestScheduler(): void {
  setInterval(() => {
    const now = new Date();
    const { dateKey, hour } = localDateTime(now);
    if (hour !== config.digestHour || lastDigestDate === dateKey) return;
    lastDigestDate = dateKey;
    void sendDigest();
  }, 60_000);
  log(`Digest giornaliero alle ${config.digestHour}:00 (${config.timezone})`);
}

async function configureBotProfile(): Promise<void> {
  try {
    await bot.api.setMyCommands([
      { command: "lista", description: "Cosa c'è in casa, anche per zona" },
      { command: "scadenze", description: "Cosa sta per scadere" },
      { command: "suggerisci", description: "Idee ricette" },
      { command: "apri", description: "Segna una confezione come aperta" },
      { command: "finisci", description: "Registra un consumo (pezzi o peso)" },
      { command: "elimina", description: "Smaltisci un alimento" },
      { command: "svuota", description: "Rimuovi tutto o una zona (con conferma)" },
      { command: "memoria", description: "Ultimi eventi" },
      { command: "nota", description: "Aggiungi una nota o preferenza" },
      { command: "osservazioni", description: "Elenca le note salvate" },
      { command: "digest", description: "Invia ora il report scadenze" },
      { command: "status", description: "Stato del bot e del database" },
      { command: "privacy", description: "Come vengono trattati i dati" },
      { command: "reset", description: "Azzera tutto (chiede conferma)" },
      { command: "aiuto", description: "Tutti i comandi" },
    ]);
    await bot.api.setMyShortDescription(
      "Unità semi-senziente di monitoraggio della dispensa: previene lo spreco con sarcasmo burocratico.",
    );
    await bot.api.setMyDescription(
      "T.O.R.E. — The Obscure Refrigerator Entity. Registra acquisizioni, aperture e smaltimenti; legge scontrini da foto e PDF e suggerisce ricette per finire ciò che sta per scadere.",
    );
    log("Profilo Telegram aggiornato: comandi e descrizione.");
  } catch (err) {
    error("Aggiornamento del profilo Telegram non riuscito", err);
  }
}

bot.catch((err) => {
  error("Errore del bot:", err.error);
});

log(`Avvio bot. Owner: ${config.ownerUserId}, modello: ${config.llmModel}`);
void configureBotProfile();
startDigestScheduler();
bot.start();
