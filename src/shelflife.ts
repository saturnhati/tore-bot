import { normalize } from "./match";

interface ShelfRule {
  keywords: string[];
  days: number;
}

/**
 * Durate tipiche dopo l'apertura, dalla più specifica alla più generica.
 * Servono a non doverle ripetere ogni volta in chat.
 */
const RULES: ShelfRule[] = [
  { keywords: ["pesto"], days: 5 },
  { keywords: ["confettura", "marmellata", "conserva"], days: 21 },
  { keywords: ["maionese"], days: 30 },
  { keywords: ["nutella", "crema spalmabile"], days: 90 },
  { keywords: ["sugo", "passata", "ragu", "salsa di pomodoro"], days: 4 },
  { keywords: ["salsa di soia"], days: 60 },
  { keywords: ["miele"], days: 365 },
  { keywords: ["latte d avena", "latte di soia", "latte vegetale", "bevanda d avena"], days: 4 },
  { keywords: ["latte"], days: 4 },
  { keywords: ["panna"], days: 3 },
  { keywords: ["yogurt"], days: 3 },
  { keywords: ["ricotta", "stracchino", "philadelphia", "mascarpone", "formaggio fresco"], days: 5 },
  { keywords: ["mozzarella"], days: 3 },
  { keywords: ["parmigiano", "grana", "pecorino"], days: 45 },
  { keywords: ["prosciutto", "affettato", "salame", "bresaola", "speck", "wurstel"], days: 4 },
  { keywords: ["tonno"], days: 2 },
  { keywords: ["acciughe", "alici"], days: 3 },
  { keywords: ["succo", "spremuta"], days: 4 },
  { keywords: ["burro"], days: 45 },
  { keywords: ["margarina"], days: 45 },
  { keywords: ["uovo", "uova"], days: 2 },
  { keywords: ["carne", "pollo", "tacchino", "hamburger"], days: 2 },
  { keywords: ["pesce", "salmone"], days: 2 },
  { keywords: ["insalata"], days: 3 },
];

/**
 * Stima quanto dura un alimento dopo l'apertura.
 *
 * @param name Nome dell'alimento.
 * @returns Giorni stimati, oppure null se l'alimento è stabile o sconosciuto.
 */
export function shelfDaysAfterOpen(name: string): number | null {
  const text = normalize(name);
  if (text === "") return null;

  for (const rule of RULES) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) {
      return rule.days;
    }
  }

  return null;
}
