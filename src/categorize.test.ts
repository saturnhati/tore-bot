import assert from "node:assert/strict";
import test from "node:test";
import { guessLocation, isFridgeAfterOpen, parseExpiry } from "./categorize";

test("guessLocation mette le bevande in frigo", () => {
  assert.equal(guessLocation("Coca-Cola"), "frigo");
  assert.equal(guessLocation("coca cola grande"), "frigo");
  assert.equal(guessLocation("Red Bull"), "frigo");
  assert.equal(guessLocation("succo di arancia"), "frigo");
});

test("guessLocation non sposta le banane dalla dispensa", () => {
  assert.equal(guessLocation("banana"), "dispensa");
  assert.equal(guessLocation("banane"), "dispensa");
  assert.equal(guessLocation("pasta farfalle medie"), "dispensa");
});

test("guessLocation riconosce i surgelati", () => {
  assert.equal(guessLocation("chicken nuggets Findus"), "freezer");
  assert.equal(guessLocation("spinaci in foglia a cubetti surgelati"), "freezer");
  assert.equal(guessLocation("sofficini Findus prosciutto e mozzarella"), "freezer");
});

test("guessLocation riconosce i freschi", () => {
  assert.equal(guessLocation("margarina"), "frigo");
  assert.equal(guessLocation("prosciutto cotto Ferrarini"), "frigo");
  assert.equal(guessLocation("uova"), "frigo");
});

test("guessLocation lascia i sigillati in dispensa (aperti vanno in frigo)", () => {
  assert.equal(guessLocation("pesto Barilla"), "dispensa");
  assert.equal(guessLocation("confettura di ciliegia"), "dispensa");
  assert.equal(guessLocation("nutella"), "dispensa");
  // il latte a lunga conservazione può stare in entrambe: decide il contesto
  assert.equal(guessLocation("latte d'avena"), null);
});

test("isFridgeAfterOpen segnala cosa va spostato in frigo", () => {
  assert.equal(isFridgeAfterOpen("pesto Barilla"), true);
  assert.equal(isFridgeAfterOpen("confettura di ciliegia"), true);
  assert.equal(isFridgeAfterOpen("sugo cacio e pepe"), true);
  assert.equal(isFridgeAfterOpen("nutella"), true);
  assert.equal(isFridgeAfterOpen("pasta farfalle medie"), false);
});

test("parseExpiry riconosce le date italiane e ISO", () => {
  const full = parseExpiry("19/12/2026");
  assert.ok(full);
  const date = new Date(full);
  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMonth(), 11);
  assert.equal(date.getDate(), 19);
  assert.equal(date.getHours(), 23);

  const iso = parseExpiry("2027-01-11");
  assert.ok(iso);
  assert.equal(new Date(iso).getMonth(), 0);
  assert.equal(new Date(iso).getDate(), 11);

  const words = parseExpiry("scade il 18 dicembre 2026");
  assert.ok(words);
  assert.equal(new Date(words).getMonth(), 11);
  assert.equal(new Date(words).getDate(), 18);
});

test("parseExpiry porta mese/anno all'ultimo giorno del mese", () => {
  const feb = parseExpiry("02/2027");
  assert.ok(feb);
  assert.equal(new Date(feb).getMonth(), 1);
  assert.equal(new Date(feb).getDate(), 28);
});

test("parseExpiry rifiuta valori non interpretabili", () => {
  assert.equal(parseExpiry("stronzata"), null);
  assert.equal(parseExpiry(""), null);
  assert.equal(parseExpiry(null), null);
  assert.equal(parseExpiry("45/13/2026"), null);
});
