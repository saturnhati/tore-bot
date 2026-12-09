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

/**
 * Trasforma una quantità testuale in un conteggio o in una misura.
 *
 * Riconosce "3", "2 confezioni", "1 barattolo", "500g", "1,5 kg", "1lt".
 * Restituisce null per quantità non numeriche ("mezzo") o ambigue ("1/2").
 *
 * @param quantity Quantità salvata sull'alimento.
 * @returns Quantità interpretata, oppure null se non conteggiabile/misurabile.
 */
export function parseQuantity(quantity: string | null | undefined): ParsedQuantity | null {
  if (!quantity) return null;

  // Numero iniziale (anche decimale) seguito da una lettera (o nulla).
  // "1/2" e "1.2.3" non matchano.
  const match = quantity.trim().match(/^(\d+(?:[.,]\d+)?)\s*(\p{L}.*)?$/u);
  if (!match) return null;

  const value = parseNumber(match[1]);
  if (!Number.isFinite(value)) return null;

  const unit = (match[2] ?? "").trim();
  if (unit !== "") {
    const firstWord = normalizeUnit(unit.split(/\s+/)[0]);
    const measure = MEASURE_UNITS[firstWord];
    if (measure) {
      return {
        kind: "measure",
        base: measure.base,
        amount: value * measure.factor,
        unit,
      };
    }
  }

  if (!Number.isInteger(value) || value < 0) return null;
  return { kind: "count", count: Math.trunc(value), unit };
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
    return { kind: "count", count: Math.trunc(value) };
  }

  const parsed = parseQuantity(value);
  if (!parsed) return null;
  return parsed.kind === "count"
    ? { kind: "count", count: parsed.count }
    : { kind: "measure", base: parsed.base, amount: parsed.amount };
}

function agreeUnit(count: number, unit: string): string {
  if (!unit) return "";

  const parts = unit.split(/\s+/);
  const first = parts[0];
  const normalized = normalizeUnit(first);

  const agreed =
    count === 1 ? (SINGULAR_OF[normalized] ?? first) : (PLURAL_OF[normalized] ?? first);

  return [agreed, ...parts.slice(1)].join(" ");
}

/**
 * Formatta un conteggio con la sua unità, concordando singolare/plurale.
 *
 * @param count Numero di unità.
 * @param unit Unità testuale (es. "confezioni").
 * @returns Quantità pronta da salvare (es. "2", "1 confezione").
 */
export function formatQuantity(count: number, unit = ""): string {
  const value = Math.max(0, Math.trunc(count));
  const agreed = agreeUnit(value, unit);
  return agreed ? `${value} ${agreed}` : String(value);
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

    const remaining = current.count - amount.count;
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

  const remaining = current.amount - amount.amount;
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
