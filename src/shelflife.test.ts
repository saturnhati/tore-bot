import assert from "node:assert/strict";
import test from "node:test";
import { shelfDaysAfterOpen } from "./shelflife";

test("shelfDaysAfterOpen conosce le durate tipiche", () => {
  assert.equal(shelfDaysAfterOpen("pesto Barilla"), 5);
  assert.equal(shelfDaysAfterOpen("confettura di ciliegia"), 21);
  assert.equal(shelfDaysAfterOpen("latte d'avena"), 4);
  assert.equal(shelfDaysAfterOpen("prosciutto cotto Ferrarini"), 4);
  assert.equal(shelfDaysAfterOpen("maionese"), 30);
  assert.equal(shelfDaysAfterOpen("parmigiano reggiano grattugiato"), 45);
});

test("shelfDaysAfterOpen sceglie la regola più specifica", () => {
  // "latte" generico e "latte d'avena" hanno durate proprie, vince la più specifica
  assert.equal(shelfDaysAfterOpen("latte fresco"), 4);
  assert.equal(shelfDaysAfterOpen("yogurt vegetale"), 3);
});

test("shelfDaysAfterOpen non inventa durate per alimenti stabili", () => {
  assert.equal(shelfDaysAfterOpen("pasta farfalle medie"), null);
  assert.equal(shelfDaysAfterOpen("riso Ribe"), null);
  assert.equal(shelfDaysAfterOpen("sale grosso"), null);
  assert.equal(shelfDaysAfterOpen(""), null);
});
