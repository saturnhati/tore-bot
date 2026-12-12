import { normalize } from "./match";
import type { Location } from "./types";

/** Alimenti che vanno sempre nel congelatore. */
const FREEZER_KEYWORDS = [
  "surgelat",
  "congelat",
  "sofficini",
  "nuggets",
  "ghiacciol",
  "gelato",
  "bastoncin",
  "fiammifer",
];

/** Alimenti che vanno sempre in frigo: bevande fredde e freschi deperibili. */
const FRIGO_KEYWORDS = [
  "yogurt",
  "actimel",
  "burro",
  "margarina",
  "philadelphia",
  "stracchino",
  "taleggio",
  "mozzarella",
  "ricotta",
  "mascarpone",
  "formaggino",
  "uovo",
  "uova",
  "prosciutto",
  "affettato",
  "salame",
  "bresaola",
  "speck",
  "wurstel",
  "carne",
  "pollo",
  "tacchino",
  "hamburger",
  "pesce",
  "salmone",
  "insalata",
  "rucola",
  "basilico fresco",
  "pomodor",
  "peperon",
  "cetriol",
  "zucchin",
  "carot",
  "melanzan",
  "broccol",
  "cavolfior",
  "succo",
  "spremuta",
  "aranciata",
  "coca cola",
  "pepsi",
  "red bull",
  "redbull",
  "sprite",
  "fanta",
  "bevanda gassata",
  "birra",
  "panna",
  "latte fresco",
];

/** Alimenti stabili a temperatura ambiente finché sigillati. */
const DISPENSA_KEYWORDS = [
  "pasta",
  "penne",
  "fusillo",
  "farfalle",
  "riso",
  "farina",
  "zucchero",
  "sale",
  "olio",
  "aceto",
  "biscott",
  "krumiri",
  "grissin",
  "cracker",
  "fette biscottate",
  "merendina",
  "brioss",
  "brioche",
  "kinder",
  "caffe",
  "tisana",
  "miele",
  "polenta",
  "pure",
  "dado",
  "spezie",
  "pepe",
  "popcorn",
  "legumi",
  "lenticchie",
  "fagioli",
  "ceci",
  "pelati",
  "passata",
  "tonno",
  "ramen",
  "chapaghetti",
  "lievito",
  "aglio",
  "cipolla",
  "patate",
  "banana",
  "mela",
  "arancia",
  "limone",
  "avocado",
  "frutta secca",
  "nutella",
  "pesto",
  "confettura",
  "marmellata",
  "maionese",
  "sugo",
];

/** Alimenti che, una volta aperti, vanno conservati in frigo. */
const FRIDGE_AFTER_OPEN_KEYWORDS = [
  "pesto",
  "sugo",
  "passata",
  "ragu",
  "salsa",
  "confettura",
  "marmellata",
  "conserva",
  "maionese",
  "nutella",
  "crema spalmabile",
  "latte",
  "succo",
  "tonno",
  "acciughe",
  "alici",
  "sottaceti",
  "sottoli",
];

function containsAny(text: string, keywords: string[]): boolean {
  const words = text.split(/\s+/);
  return keywords.some((keyword) => {
    if (keyword.includes(" ")) return text.includes(keyword);
    // Radice grezza: "banana" trova anche "banane", "uovo" trova "uova".
    const root = keyword.replace(/[aeiou]+$/, "");
    return words.some((word) => word.startsWith(root));
  });
}

/**
 * Indovina la zona di conservazione di un alimento.
 *
 * Restituisce null per gli alimenti ambigui (pesto sigillato, latte a lunga
 * conservazione, confetture): lì decide il contesto o l'operatore.
 *
 * @param name Nome dell'alimento.
 * @returns Zona consigliata, oppure null se non è deducibile.
 */
export function guessLocation(name: string): Location | null {
  const text = normalize(name);
  if (text === "") return null;

  if (containsAny(text, FREEZER_KEYWORDS)) return "freezer";
  if (containsAny(text, FRIGO_KEYWORDS)) return "frigo";
  if (containsAny(text, DISPENSA_KEYWORDS)) return "dispensa";
  return null;
}

/**
 * Indica se un alimento, dopo l'apertura, va spostato in frigo.
 *
 * @param name Nome dell'alimento.
 * @returns true se la confezione aperta richiede il frigo.
 */
export function isFridgeAfterOpen(name: string): boolean {
  const text = normalize(name);
  return text !== "" && containsAny(text, FRIDGE_AFTER_OPEN_KEYWORDS);
}

const MONTHS: Record<string, number> = {
  gennaio: 1,
  febbraio: 2,
  marzo: 3,
  aprile: 4,
  maggio: 5,
  giugno: 6,
  luglio: 7,
  agosto: 8,
  settembre: 9,
  ottobre: 10,
  novembre: 11,
  dicembre: 12,
  gen: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  mag: 5,
  giu: 6,
  lug: 7,
  ago: 8,
  set: 9,
  ott: 10,
  nov: 11,
  dic: 12,
};

function buildDate(year: number, month: number, day: number): string | null {
  const y = year < 100 ? 2000 + year : year;
  if (y < 2000 || y > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const date = new Date(y, month - 1, day, 23, 59, 59);
  if (date.getFullYear() !== y || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }

  return date.toISOString();
}

function endOfMonth(year: number, month: number): string | null {
  const y = year < 100 ? 2000 + year : year;
  if (y < 2000 || y > 2100 || month < 1 || month > 12) return null;

  const lastDay = new Date(y, month, 0).getDate();
  return buildDate(y, month, lastDay);
}

/**
 * Estrae una data di scadenza da un testo o da un valore già strutturato.
 *
 * Riconosce "19/12/2026", "19-12-2026", "2027-01-11", "18 dicembre 2026",
 * "19 dic", "02/2027" (fine mese). Restituisce la fine del giorno locale.
 *
 * @param value Testo o data fornita dall'operatore o dall'LLM.
 * @param now Data di riferimento per gli anni mancanti.
 * @returns Data ISO, oppure null se non interpretabile.
 */
export function parseExpiry(value: string | null | undefined, now = new Date()): string | null {
  if (value === null || value === undefined) return null;

  const text = String(value).trim().toLowerCase();
  if (text === "") return null;

  const isoDateTime = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[t ].*)?$/);
  if (isoDateTime) {
    return buildDate(Number(isoDateTime[1]), Number(isoDateTime[2]), Number(isoDateTime[3]));
  }

  const dayMonthYear = text.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (dayMonthYear) {
    return buildDate(Number(dayMonthYear[3]), Number(dayMonthYear[2]), Number(dayMonthYear[1]));
  }

  const monthYear = text.match(/(?:^|\s)(\d{1,2})[\/\-.](\d{4})(?:\s|$)/);
  if (monthYear) {
    return endOfMonth(Number(monthYear[2]), Number(monthYear[1]));
  }

  const isoMonth = text.match(/^(\d{4})-(\d{2})$/);
  if (isoMonth) {
    return endOfMonth(Number(isoMonth[1]), Number(isoMonth[2]));
  }

  const dayMonthName = text.match(/(\d{1,2})\s+(?:di\s+)?([a-z]+)\.?\s*(\d{4})?/);
  if (dayMonthName) {
    const month = MONTHS[dayMonthName[2]];
    if (month) {
      const year = dayMonthName[3] ? Number(dayMonthName[3]) : now.getFullYear();
      return buildDate(year, month, Number(dayMonthName[1]));
    }
  }

  const dayMonth = text.match(/^(\d{1,2})[\/\-.](\d{1,2})$/);
  if (dayMonth) {
    const day = Number(dayMonth[1]);
    const month = Number(dayMonth[2]);
    const candidate = buildDate(now.getFullYear(), month, day);
    if (!candidate) return null;

    // Una data già passata da più di un mese è dell'anno prossimo.
    const threshold = now.getTime() - 31 * 86_400_000;
    if (new Date(candidate).getTime() < threshold) {
      return buildDate(now.getFullYear() + 1, month, day);
    }
    return candidate;
  }

  return null;
}
