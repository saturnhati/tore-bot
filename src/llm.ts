import crypto from "node:crypto";
import { oggToWav } from "./audio";
import { config } from "./config";
import { log } from "./logger";
import {
  CHAT_SYSTEM,
  INTENT_SYSTEM,
  RECEIPT_FOLLOWUP_SYSTEM,
  RECEIPT_SYSTEM,
  RECIPE_SYSTEM,
} from "./persona";
import type {
  Intent,
  IntentName,
  Location,
  ReceiptFollowup,
  ReceiptItem,
  ReceiptParseResult,
} from "./types";

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: string } };

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

interface ChatResponseMessage {
  content?: string | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
  reasoning_details?: { text?: string | null }[];
}

export interface Recipe {
  name: string;
  ingredients: string[];
  note: string;
}

export interface RecipeResult {
  recipes: Recipe[];
  anomalies: string[];
  finale: string;
}

export interface IntentHistoryEntry {
  role: "user" | "assistant";
  content: string;
}

const SESSION_ID = process.env.OPENCODE_SESSION?.trim() || crypto.randomUUID();

/** Errore LLM con l'informazione se ha senso riprovare. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429]);

/**
 * Decide se un errore HTTP dell'LLM va ritentato.
 * Il 429 (rate limit) è il caso che faceva perdere i messaggi in chat.
 */
export function shouldRetry(status: number): boolean {
  return RETRYABLE_STATUS.has(status) || status >= 500;
}

function retryDelay(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter ? Number(retryAfter) : Number.NaN;
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 20_000);
  }
  return Math.min(1000 * 2 ** (attempt - 1), 8000) + Math.floor(Math.random() * 250);
}

function responseText(message: ChatResponseMessage | undefined, fallbackReasoning: boolean): string {
  const content = (message?.content ?? "").trim();
  if (content) return content;
  if (!fallbackReasoning) return "";
  const fromField = (message?.reasoning ?? "").trim();
  if (fromField) return fromField;
  const fromContent = (message?.reasoning_content ?? "").trim();
  if (fromContent) return fromContent;
  return (message?.reasoning_details ?? [])
    .map((detail) => detail.text ?? "")
    .join("")
    .trim();
}

async function chat(
  messages: ChatMessage[],
  model: string = config.llmModel,
  fallbackReasoning = false,
  temperature = 0.3,
): Promise<string> {
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${config.llmBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.llmApiKey}`,
          "x-opencode-session": SESSION_ID,
        },
        body: JSON.stringify({
          model,
          messages,
          temperature,
        }),
        signal: AbortSignal.timeout(90_000),
      });
    } catch (err) {
      if (attempt === maxAttempts) {
        throw new LlmError(`Errore di rete verso l'LLM: ${(err as Error).message}`, null, true);
      }
      log(`LLM: errore di rete — nuovo tentativo ${attempt + 1}/${maxAttempts}`);
      await sleep(retryDelay(attempt, null));
      continue;
    }

    if (res.ok) {
      const data = (await res.json()) as { choices?: { message?: ChatResponseMessage }[] };
      const text = responseText(data.choices?.[0]?.message, fallbackReasoning);
      if (text) return text;

      // Risposta vuota: spesso è un hiccup transitorio del provider.
      if (attempt === maxAttempts) {
        throw new LlmError("Risposta LLM vuota.", res.status, true);
      }
      log(`LLM: risposta vuota — nuovo tentativo ${attempt + 1}/${maxAttempts}`);
      await sleep(retryDelay(attempt, null));
      continue;
    }

    const body = await res.text();
    const message = `Errore LLM (${res.status}): ${body.slice(0, 500)}`;
    // 429 = troppe richieste: è il caso che faceva perdere i messaggi in chat.
    const retryable = shouldRetry(res.status);

    if (!retryable) {
      throw new LlmError(message, res.status, false);
    }

    if (attempt === maxAttempts) {
      throw new LlmError(message, res.status, true);
    }

    const delay = retryDelay(attempt, res.headers.get("retry-after"));
    log(`LLM: ${message} — nuovo tentativo ${attempt + 1}/${maxAttempts} tra ${delay}ms`);
    await sleep(delay);
  }

  throw new LlmError("Errore LLM sconosciuto", null, true);
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`JSON non trovato nella risposta LLM: ${candidate.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

function asLocation(value: unknown): Location | null {
  return value === "frigo" || value === "freezer" || value === "dispensa" ? value : null;
}

function asAmountString(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return String(value);
  return null;
}

export async function parseIntent(
  text: string,
  inventory = "",
  history: IntentHistoryEntry[] = [],
): Promise<Intent> {
  const today = new Date();
  const todayISO = today.toISOString().slice(0, 10);
  const todayHuman = today.toLocaleDateString("it-IT", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const inventoryBlock = inventory.trim()
    ? `\n\nINVENTARIO ATTUALE (nomi esatti già registrati):\n${inventory.trim()}`
    : "";

  const raw = await chat([
    {
      role: "system",
      content: `${INTENT_SYSTEM}${inventoryBlock}\n\nDATA DI OGGI: ${todayHuman} (${todayISO}).`,
    },
    ...history.slice(-6).map((entry) => ({ role: entry.role, content: entry.content })),
    { role: "user", content: text },
  ]);

  let parsed: unknown;
  try {
    parsed = extractJson(raw);
  } catch {
    return { intent: "chat", items: [], query: text, note: "", location: null };
  }

  const obj = parsed as Record<string, unknown>;
  const intent = (typeof obj.intent === "string" ? obj.intent : "chat") as IntentName;
  const items = Array.isArray(obj.items)
    ? (obj.items as Array<Record<string, unknown>>).map((i) => ({
        name: typeof i.name === "string" ? i.name : "",
        quantity: typeof i.quantity === "string" ? i.quantity : null,
        amount: asAmountString(i.amount),
        location: typeof i.location === "string" ? i.location : null,
        location_explicit: i.location_explicit === true,
        shelf_days_after_open:
          typeof i.shelf_days_after_open === "number" ? i.shelf_days_after_open : null,
        opened_days_ago: typeof i.opened_days_ago === "number" ? i.opened_days_ago : null,
        expires_at: asAmountString(i.expires_at),
        op: i.op === "set" ? ("set" as const) : ("add" as const),
      }))
    : [];
  const query = typeof obj.query === "string" ? obj.query : text;
  const note = typeof obj.note === "string" ? obj.note : "";
  const location = asLocation(obj.location);

  return { intent, items, query, note, location };
}

export async function suggestRecipes(
  inventoryText: string,
  notesText: string,
  query: string,
): Promise<RecipeResult> {
  const raw = await chat([
    { role: "system", content: RECIPE_SYSTEM },
    {
      role: "user",
      content: `CURRENT SPECIMENS:\n${inventoryText || "(nessuno specimen registrato)"}\n\nOBSERVATIONS:\n${notesText || "(nessuna)"}\n\nRICHIESTA OPERATORE:\n${query}`,
    },
  ]);

  try {
    const obj = extractJson(raw) as Record<string, unknown>;
    const recipes = Array.isArray(obj.recipes)
      ? (obj.recipes as Array<Record<string, unknown>>).map((r) => ({
          name: typeof r.name === "string" ? r.name : "",
          ingredients: Array.isArray(r.ingredients)
            ? (r.ingredients as unknown[]).filter((x): x is string => typeof x === "string")
            : [],
          note: typeof r.note === "string" ? r.note : "",
        }))
      : [];
    const anomalies = Array.isArray(obj.anomalies)
      ? (obj.anomalies as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const finale = typeof obj.finale === "string" ? obj.finale : "";

    if (recipes.length === 0 && !finale) {
      return { recipes: [], anomalies: [], finale: raw };
    }
    return { recipes, anomalies, finale };
  } catch {
    return { recipes: [], anomalies: [], finale: raw };
  }
}

export async function chatReply(
  inventoryText: string,
  notesText: string,
  history: ChatMessage[],
  message: string,
): Promise<string> {
  const messages: ChatMessage[] = [{ role: "system", content: CHAT_SYSTEM }, ...history];
  messages.push({
    role: "user",
    content: `CURRENT SPECIMENS:\n${inventoryText || "(nessuno specimen registrato)"}\n\nOBSERVATIONS:\n${notesText || "(nessuna)"}\n\nMESSAGGIO OPERATORE:\n${message}`,
  });
  return chat(messages);
}

function audioFormat(mimeType: string): string {
  const mime = mimeType.toLowerCase();
  if (mime.includes("ogg") || mime.includes("opus")) return "ogg";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("mp4") || mime.includes("m4a")) return "m4a";
  if (mime.includes("flac")) return "flac";
  if (mime.includes("webm")) return "webm";
  return "wav";
}

function cleanTranscript(text: string): string {
  return text
    .replace(/<\/?think>/gi, "")
    .replace(/^\s*(trascrizione|transcript)\s*:\s*/i, "")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim();
}

export async function transcribe(buffer: Buffer, mimeType: string): Promise<string> {
  if (!config.transcribeEnabled) {
    throw new Error("Trascrizione non configurata.");
  }

  const format = audioFormat(mimeType);
  const converted = format === "ogg" ? await oggToWav(buffer) : buffer;
  const audioFormatName = format === "ogg" ? "wav" : format;

  const raw = await chat(
    [
      {
        role: "system",
        content: `Sei un trascrittore fedele. Trascrivi l'audio in ${config.transcribeLanguage}. Restituisci solo il testo trascritto, senza commenti, titoli o introduzioni. Se non capisci una parola, scrivi [incomprensibile].`,
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Trascrivi questo audio." },
          {
            type: "input_audio",
            input_audio: { data: converted.toString("base64"), format: audioFormatName },
          },
        ],
      },
    ],
    config.transcribeModel,
    true,
    0,
  );

  const text = cleanTranscript(raw);
  if (!text) throw new Error("Trascrizione vuota.");
  return text;
}

function parseReceiptJson(raw: string): ReceiptParseResult {
  try {
    const obj = extractJson(raw) as Record<string, unknown>;
    const items = Array.isArray(obj.items)
      ? (obj.items as Array<Record<string, unknown>>)
          .map((it) => ({
            name: typeof it.name === "string" ? it.name : "",
            quantity: typeof it.quantity === "string" ? it.quantity : null,
            location: typeof it.location === "string" ? it.location : null,
            confidence: it.confidence === "low" ? ("low" as const) : ("high" as const),
          }))
          .filter((it) => it.name.trim() !== "")
      : [];
    return { items };
  } catch {
    return { items: [] };
  }
}

export async function parseReceiptImages(
  images: { data: string; mimeType: string }[],
): Promise<ReceiptParseResult> {
  const parts: ContentPart[] = [
    { type: "text", text: "Analizza questo scontrino ed estrai gli alimenti acquistati." },
  ];
  for (const image of images) {
    parts.push({
      type: "image_url",
      image_url: { url: `data:${image.mimeType};base64,${image.data}` },
    });
  }

  const raw = await chat(
    [
      { role: "system", content: RECEIPT_SYSTEM },
      { role: "user", content: parts },
    ],
    config.llmVisionModel,
  );
  return parseReceiptJson(raw);
}

export async function parseReceipt(imageBase64: string, mimeType: string): Promise<ReceiptParseResult> {
  return parseReceiptImages([{ data: imageBase64, mimeType }]);
}

export async function parseReceiptText(text: string): Promise<ReceiptParseResult> {
  const raw = await chat(
    [
      { role: "system", content: RECEIPT_SYSTEM },
      {
        role: "user",
        content: `Testo estratto da uno scontrino PDF:\n\n${text.slice(0, 30_000)}`,
      },
    ],
    config.llmModel,
  );
  return parseReceiptJson(raw);
}

export async function parseReceiptFollowup(
  text: string,
  pending: ReceiptItem[],
): Promise<ReceiptFollowup> {
  const list = pending
    .map((p, i) => `${i + 1}. ${p.name}${p.quantity ? ` (${p.quantity})` : ""}${p.location ? ` [${p.location}]` : ""}`)
    .join("\n");

  const raw = await chat([
    { role: "system", content: RECEIPT_FOLLOWUP_SYSTEM },
    {
      role: "user",
      content: `ARTICOLI INCERTI:\n${list || "(nessuno)"}\n\nRISPOSTA OPERATORE:\n${text}`,
    },
  ]);

  try {
    const obj = extractJson(raw) as Record<string, unknown>;
    const toIndices = (v: unknown): number[] =>
      Array.isArray(v)
        ? (v as unknown[]).filter((x): x is number => typeof x === "number" && Number.isInteger(x) && x > 0)
        : [];
    const corrections = Array.isArray(obj.corrections)
      ? (obj.corrections as Array<Record<string, unknown>>).map((c) => ({
          index: typeof c.index === "number" ? c.index : -1,
          name: typeof c.name === "string" ? c.name : "",
          quantity: typeof c.quantity === "string" ? c.quantity : null,
          location: typeof c.location === "string" ? c.location : null,
        }))
      : [];

    const action =
      obj.action === "confirm_all" ||
      obj.action === "confirm_some" ||
      obj.action === "discard_all" ||
      obj.action === "cancel"
        ? obj.action
        : "cancel";

    return {
      action,
      confirmed: toIndices(obj.confirmed),
      discarded: toIndices(obj.discarded),
      corrections,
      comment: typeof obj.comment === "string" ? obj.comment : "",
    };
  } catch {
    return { action: "cancel", confirmed: [], discarded: [], corrections: [], comment: "" };
  }
}
