import type { Item } from "./types";

const STOPWORDS = new Set([
  "a",
  "ad",
  "al",
  "alla",
  "alle",
  "agli",
  "ai",
  "allo",
  "che",
  "con",
  "da",
  "dal",
  "dalla",
  "delle",
  "dello",
  "dei",
  "degli",
  "della",
  "del",
  "di",
  "e",
  "ed",
  "gli",
  "i",
  "il",
  "in",
  "l",
  "la",
  "le",
  "lo",
  "mia",
  "mie",
  "miei",
  "mio",
  "nel",
  "nella",
  "o",
  "od",
  "per",
  "quella",
  "quelle",
  "quelli",
  "quello",
  "quest",
  "questa",
  "queste",
  "questi",
  "questo",
  "su",
  "sul",
  "sulla",
  "the",
  "un",
  "una",
  "uno",
]);

/** Soglia minima di punteggio per accettare una corrispondenza. */
export const MATCH_THRESHOLD = 0.7;

/** Distanza di punteggio entro cui due candidati sono considerati ambigui. */
export const AMBIGUITY_MARGIN = 0.08;

/**
 * Ripulisce un testo: minuscole, senza accenti, solo lettere e numeri.
 *
 * @param text Testo da normalizzare.
 * @returns Testo normalizzato con parole separate da spazi.
 */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return normalize(text)
    .split(" ")
    .filter((token) => token !== "" && !STOPWORDS.has(token));
}

/**
 * Riduce una parola alla sua radice grezza: "carote" e "carota" diventano "carot".
 *
 * @param token Parola già normalizzata.
 * @returns Radice della parola (le parole di 3 lettere o con cifre restano intatte).
 */
export function stem(token: string): string {
  if (token.length <= 3 || /\d/.test(token)) {
    return token;
  }

  return token.replace(/[aeiou]+$/, "");
}

/**
 * Chiave di confronto dei nomi: ignora accenti, maiuscole e plurali.
 *
 * @param name Nome dell'alimento.
 * @returns Chiave usata per capire se due nomi indicano lo stesso alimento.
 */
export function nameKey(name: string): string {
  return tokenize(name).map(stem).join(" ");
}

/**
 * Verifica se due nomi indicano lo stesso alimento (singolare/plurale inclusi).
 *
 * @param a Primo nome.
 * @param b Secondo nome.
 * @returns true se le chiavi coincidono.
 */
export function sameName(a: string, b: string): boolean {
  const keyA = nameKey(a);
  return keyA !== "" && keyA === nameKey(b);
}

function editDistanceAtMost(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) {
    return false;
  }

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i += 1) {
    const current: number[] = [i];
    let best = i;

    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      current.push(value);
      best = Math.min(best, value);
    }

    if (best > max) {
      return false;
    }

    previous = current;
  }

  return previous[b.length] <= max;
}

function tokenScore(a: string, b: string): number {
  if (a === b) {
    return 1;
  }

  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) {
    return 0.9;
  }

  if (a.length >= 4 && b.length >= 4 && editDistanceAtMost(a, b, 1)) {
    return 0.8;
  }

  return 0;
}

function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) {
    return false;
  }

  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let matched = true;

    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }

    if (matched) {
      return true;
    }
  }

  return false;
}

/**
 * Misura quanto un nome salvato corrisponde a un riferimento libero.
 *
 * @param reference Testo scritto o interpretato dall'operatore.
 * @param name Nome dell'alimento registrato.
 * @returns Punteggio tra 0 e 1.
 */
export function scoreItem(reference: string, name: string): number {
  const ref = tokenize(reference).map(stem);
  const target = tokenize(name).map(stem);

  if (ref.length === 0 || target.length === 0) {
    return 0;
  }

  if (ref.join(" ") === target.join(" ")) {
    return 1;
  }

  if (containsPhrase(target, ref)) {
    return 0.95;
  }

  if (containsPhrase(ref, target)) {
    return 0.9;
  }

  const total = ref.reduce((sum, token) => {
    const best = target.reduce((max, candidate) => Math.max(max, tokenScore(token, candidate)), 0);

    return sum + best;
  }, 0);

  return (total / ref.length) * 0.9;
}

export interface RankedItem {
  item: Item;
  score: number;
}

/**
 * Ordina gli alimenti per somiglianza al riferimento, scartando i deboli.
 *
 * @param items Alimenti tra cui cercare.
 * @param reference Testo scritto o interpretato dall'operatore.
 * @param limit Numero massimo di candidati restituiti.
 * @returns Candidati dal punteggio più alto al più basso.
 */
export function rankItems(items: Item[], reference: string, limit = 6): RankedItem[] {
  return items
    .map((item) => ({ item, score: scoreItem(reference, item.name) }))
    .filter((ranked) => ranked.score >= MATCH_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.item.name.length - b.item.name.length)
    .slice(0, limit);
}
