export type BaseUnit = "g" | "ml";

export interface ParsedCount {
  kind: "count";
  /** Numero intero di unità discrete. */
  count: number;
  /** Unità che segue il numero, così com'è scritta (es. "confezioni"). */
  unit: string;
}

export interface ParsedMeasure {
  kind: "measure";
  /** Dimensione della misura: grammi o millilitri. */
  base: BaseUnit;
  /** Quantità convertita nell'unità base (g o ml). */
  amount: number;
  /** Unità originale, così com'è scritta (es. "kg", "lt"). */
  unit: string;
}

export type ParsedQuantity = ParsedCount | ParsedMeasure;

export type ParsedAmount =
  | { kind: "count"; count: number }
  | { kind: "measure"; base: BaseUnit; amount: number };

export type ConsumptionAmount = ParsedAmount | "all" | "needs-amount";

export type ConsumptionOutcome =
  | { status: "removed"; consumed: string }
  | { status: "updated"; consumed: string; remaining: string; quantity: string }
  | { status: "needs-amount" }
  | { status: "unit-mismatch" };

interface MeasureUnitInfo {
  base: BaseUnit;
  factor: number;
}

/** Parole-numero accettate ("due confezioni", "una busta"). */
const NUMBER_WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  due: 2,
  tre: 3,
  quattro: 4,
  cinque: 5,
  sei: 6,
  sette: 7,
  otto: 8,
  nove: 9,
  dieci: 10,
  undici: 11,
  dodici: 12,
};

/** Frazioni testuali ("mezza busta", "un quarto di barattolo"). */
const FRACTION_WORDS: Record<string, number> = {
  mezzo: 0.5,
  mezza: 0.5,
  meta: 0.5,
  quarto: 0.25,
  quarta: 0.25,
  terzo: 1 / 3,
  terza: 1 / 3,
};

/**
 * Unità di misura riconosciute, con fattore di conversione verso g/ml.
 */
const MEASURE_UNITS: Record<string, MeasureUnitInfo> = {
  g: { base: "g", factor: 1 },
  gr: { base: "g", factor: 1 },
  grammo: { base: "g", factor: 1 },
  grammi: { base: "g", factor: 1 },
  mg: { base: "g", factor: 0.001 },
  hg: { base: "g", factor: 100 },
  etto: { base: "g", factor: 100 },
  etti: { base: "g", factor: 100 },
  ettogrammo: { base: "g", factor: 100 },
  ettogrammi: { base: "g", factor: 100 },
  kg: { base: "g", factor: 1000 },
  kgs: { base: "g", factor: 1000 },
  chilo: { base: "g", factor: 1000 },
  chili: { base: "g", factor: 1000 },
  kilo: { base: "g", factor: 1000 },
  kili: { base: "g", factor: 1000 },
  ml: { base: "ml", factor: 1 },
  cl: { base: "ml", factor: 10 },
  dl: { base: "ml", factor: 100 },
  l: { base: "ml", factor: 1000 },
  lt: { base: "ml", factor: 1000 },
  litro: { base: "ml", factor: 1000 },
  litri: { base: "ml", factor: 1000 },
  oz: { base: "g", factor: 28.3495 },
  lb: { base: "g", factor: 453.592 },
  lbs: { base: "g", factor: 453.592 },
  oncia: { base: "g", factor: 28.3495 },
  once: { base: "g", factor: 28.3495 },
  libbra: { base: "g", factor: 453.592 },
  libbre: { base: "g", factor: 453.592 },
};

const PLURAL_OF: Record<string, string> = {
  pezzo: "pezzi",
  pz: "pz",
  unita: "unita",
  confezione: "confezioni",
  sacchetto: "sacchetti",
  busta: "buste",
  pacchetto: "pacchetti",
  pacco: "pacchi",
  barattolo: "barattoli",
  vasetto: "vasetti",
  bottiglia: "bottiglie",
  lattina: "lattine",
  scatola: "scatole",
  scatoletta: "scatolette",
  cartone: "cartoni",
  cartoccio: "cartocci",
  fetta: "fette",
  fettina: "fettine",
  filetto: "filetti",
  porzione: "porzioni",
  panetto: "panetti",
  vaschetta: "vaschette",
  retina: "retine",
  mazzo: "mazzi",
  tubetto: "tubetti",
  flacone: "flaconi",
  cialda: "cialde",
  capsula: "capsule",
  rotolo: "rotoli",
  trancio: "tranci",
  cubetto: "cubetti",
  panino: "panini",
  brioche: "brioches",
};

const SINGULAR_OF: Record<string, string> = Object.fromEntries(
  Object.entries(PLURAL_OF).map(([singular, plural]) => [plural, singular]),
);

function normalizeUnit(unit: string): string {
  return unit
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,;:!?]+$/g, "")
    .trim();
}

function parseNumber(value: string): number {
  return Number.parseFloat(value.replace(",", "."));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Trasforma una quantità testuale in un conteggio o in una misura.
 *
 * Riconosce "3", "2 confezioni", "1 barattolo", "500g", "1,5 kg", "1lt",
 * "0,5 busta", "mezza busta", "1/2 kg", "due confezioni".
 * Restituisce null per quantità non interpretabili.
 *
 * @param quantity Quantità salvata sull'alimento.
 * @returns Quantità interpretata, oppure null se non conteggiabile/misurabile.
 */
export function parseQuantity(quantity: string | null | undefined): ParsedQuantity | null {
  if (!quantity) return null;

  let rest = quantity.trim();
  if (rest === "") return null;

  let value: number | null = null;

  // Numero arabo, anche decimale o frazione ("1,5", "1/2").
  const numeric = rest.match(/^(\d+(?:[.,]\d+)?)(?:\s*\/\s*(\d+))?\s*(\p{L}.*)?$/u);
  if (numeric) {
    const numerator = parseNumber(numeric[1]);
    const denominator = numeric[2] ? Number(numeric[2]) : null;
    if (!Number.isFinite(numerator) || denominator === 0) return null;
    value = denominator ? numerator / denominator : numerator;
    rest = (numeric[3] ?? "").trim();
  }

  // Parole: "mezza", "un quarto", "tre quarti", "due".
  if (value === null) {
    const words = rest.split(/\s+/);
    const first = normalizeUnit(words[0]);

    if (FRACTION_WORDS[first] !== undefined) {
      value = FRACTION_WORDS[first];
      rest = words.slice(1).join(" ");
    } else if (first === "tre" && normalizeUnit(words[1] ?? "") === "quarti") {
      value = 0.75;
      rest = words.slice(2).join(" ");
    } else if (NUMBER_WORDS[first] !== undefined) {
      value = NUMBER_WORDS[first];
      rest = words.slice(1).join(" ");
    }
  }

  if (value === null || !Number.isFinite(value) || value < 0) return null;

  const unit = rest.replace(/^di\s+/i, "").trim();

  if (unit !== "") {
    const firstWord = normalizeUnit(unit.split(/\s+/)[0]);
    const measure = MEASURE_UNITS[firstWord];
    if (measure) {
      return {
        kind: "measure",
        base: measure.base,
        amount: round2(value * measure.factor),
        unit,
      };
    }
  }

  return { kind: "count", count: round2(value), unit };
}

/**
 * Interpreta una quantità consumata (numero o stringa, es. "200g").
 *
 * @param value Valore restituito dall'LLM o da un comando.
 * @returns Quantità consumata, oppure null se non interpretabile.
 */
export function parseAmount(value: string | number | null | undefined): ParsedAmount | null {
  if (value === null || value === undefined) return null;

  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return { kind: "count", count: round2(value) };
  }

  const parsed = parseQuantity(value);
  if (!parsed) return null;
  if (parsed.kind === "count" && parsed.count <= 0) return null;
  if (parsed.kind === "measure" && parsed.amount <= 0) return null;
  return parsed.kind === "count"
    ? { kind: "count", count: parsed.count }
    : { kind: "measure", base: parsed.base, amount: parsed.amount };
}

function agreeUnit(count: number, unit: string): string {
  if (!unit) return "";

  const parts = unit.split(/\s+/);
  const first = parts[0];
  const normalized = normalizeUnit(first);
  const singular = count === 1 || (count > 0 && count < 1);

  const agreed = singular
    ? (SINGULAR_OF[normalized] ?? first)
    : (PLURAL_OF[normalized] ?? first);

  return [agreed, ...parts.slice(1)].join(" ");
}

/**
 * Formatta un conteggio con la sua unità, concordando singolare/plurale.
 *
 * @param count Numero di unità (anche frazionario: 0,5).
 * @param unit Unità testuale (es. "confezioni").
 * @returns Quantità pronta da salvare (es. "2", "1 confezione", "0,5 busta").
 */
export function formatQuantity(count: number, unit = ""): string {
  const value = Math.max(0, round2(count));
  const agreed = agreeUnit(value, unit);
  return agreed ? `${formatNumber(value)} ${agreed}` : formatNumber(value);
}

function formatNumber(value: number): string {
  return value.toLocaleString("it-IT", { maximumFractionDigits: 2, useGrouping: false });
}

/**
 * Formatta una misura in g/ml scegliendo l'unità più leggibile.
 *
 * @param amount Quantità nell'unità base.
 * @param base Unità base (g o ml).
 * @returns Quantità pronta da salvare (es. "800 g", "1,5 kg", "300 ml").
 */
export function formatMeasure(amount: number, base: BaseUnit): string {
  const value = Math.max(0, amount);

  if (base === "g") {
    return value >= 1000 ? `${formatNumber(value / 1000)} kg` : `${formatNumber(value)} g`;
  }

  return value >= 1000 ? `${formatNumber(value / 1000)} l` : `${formatNumber(value)} ml`;
}

function amountLabel(amount: ParsedAmount): string {
  return amount.kind === "count" ? String(amount.count) : formatMeasure(amount.amount, amount.base);
}

/**
 * Calcola l'effetto del consumo di una quantità su un alimento.
 *
 * - Conteggi (es. "3"): scala di "amount" pezzi; a zero rimuove l'alimento.
 * - Misure (es. "1 kg"): sottrae il peso/volume indicato; a zero rimuove.
 * - Quantità non numeriche (es. "mezzo"): il consumo rimuove l'alimento.
 *
 * @param quantity Quantità attuale dell'alimento.
 * @param amount Unità da consumare, "all" per archiviare tutto, "needs-amount" se non specificata.
 * @returns Esito del consumo.
 */
export function applyConsumption(
  quantity: string | null | undefined,
  amount: ConsumptionAmount,
): ConsumptionOutcome {
  const current = parseQuantity(quantity);

  if (amount === "needs-amount") {
    if (current?.kind === "count") {
      amount = { kind: "count", count: 1 };
    } else if (current?.kind === "measure") {
      return { status: "needs-amount" };
    } else {
      amount = "all";
    }
  }

  if (amount === "all") {
    if (current?.kind === "count") {
      return { status: "removed", consumed: formatQuantity(current.count, current.unit) };
    }
    if (current?.kind === "measure") {
      return { status: "removed", consumed: formatMeasure(current.amount, current.base) };
    }
    return { status: "removed", consumed: "1" };
  }

  if (!current) {
    return { status: "removed", consumed: amountLabel(amount) };
  }

  if (current.kind === "count") {
    if (amount.kind === "measure") {
      return { status: "unit-mismatch" };
    }

    const remaining = round2(current.count - amount.count);
    if (remaining > 0) {
      const quantity = formatQuantity(remaining, current.unit);
      return {
        status: "updated",
        consumed: formatQuantity(amount.count, current.unit),
        remaining: formatQuantity(remaining, current.unit),
        quantity,
      };
    }

    return { status: "removed", consumed: formatQuantity(current.count, current.unit) };
  }

  if (amount.kind === "count") {
    // Un numero secco su una misura (es. "200" per la farina) è probabilmente
    // la quantità nell'unità base; "1" senza unità è troppo ambiguo.
    if (amount.count <= 1) return { status: "needs-amount" };
    amount = { kind: "measure", base: current.base, amount: amount.count };
  }

  if (amount.base !== current.base) {
    return { status: "unit-mismatch" };
  }

  const remaining = round2(current.amount - amount.amount);
  if (remaining > 0) {
    return {
      status: "updated",
      consumed: formatMeasure(amount.amount, current.base),
      remaining: formatMeasure(remaining, current.base),
      quantity: formatMeasure(remaining, current.base),
    };
  }

  return { status: "removed", consumed: formatMeasure(current.amount, current.base) };
}

/**
 * Verifica se due unità di conteggio sono equivalenti (ignorando maiuscole e accenti).
 *
 * @param a Prima unità.
 * @param b Seconda unità.
 * @returns true se rappresentano la stessa unità.
 */
export function sameUnit(a: string, b: string): boolean {
  return normalizeUnit(a) === normalizeUnit(b);
}

/**
 * Firma dell'unità di una quantità: due righe con la stessa firma sono sommabili.
 *
 * @param quantity Quantità testuale (es. "500 g", "2 confezioni").
 * @returns "m:g" | "m:ml" | "c:<unità singolare>" | "none".
 */
export function quantitySignature(quantity: string | null | undefined): string {
  const parsed = parseQuantity(quantity);
  if (!parsed) return "none";
  if (parsed.kind === "measure") return `m:${parsed.base}`;

  const normalized = normalizeUnit(parsed.unit);
  return `c:${SINGULAR_OF[normalized] ?? normalized}`;
}

/**
 * Riscrive una quantità in forma canonica ("250g" -> "250 g", "1000 ml" -> "1 l").
 * Se la quantità non è interpretabile la restituisce com'è, ripulita.
 *
 * @param quantity Quantità scritta dall'operatore o dall'LLM.
 * @returns Quantità canonica da salvare.
 */
export function normalizeQuantity(quantity: string): string {
  const parsed = parseQuantity(quantity);
  if (!parsed) return quantity.trim();
  return parsed.kind === "count"
    ? formatQuantity(parsed.count, parsed.unit)
    : formatMeasure(parsed.amount, parsed.base);
}
