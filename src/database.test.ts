import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

let db: typeof import("./database");

before(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tore-db-"));
  process.env.BOT_TOKEN = "test";
  process.env.OWNER_USER_ID = "1";
  process.env.LLM_API_KEY = "test";
  db = await import("./database");
  db.init();
});

after(() => {
  db.close();
});

test("una quantità in peso raffina il conteggio invece di duplicarlo", () => {
  db.addItem({ name: "margarina", quantity: "1 vaschetta", location: "frigo" });
  db.addItem({ name: "margarina", quantity: "250g", location: "frigo" });

  const items = db.listItems().filter((item) => item.name === "margarina");
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, "250 g");
});

test("un acquisto con la stessa unità somma le quantità e riconosce i plurali", () => {
  db.addItem({ name: "uovo", quantity: "6", location: "frigo" });
  db.addItem({ name: "uova", quantity: "6", location: "frigo" });

  const items = db.listItems().filter((item) => item.name.toLowerCase().startsWith("uov"));
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, "12");
});

test("op 'set' corregge la quantità esistente senza duplicarla", () => {
  db.addItem({ name: "zucchero di canna bio", quantity: "1 confezione", location: "dispensa" });
  const result = db.addItem({
    name: "zucchero di canna bio",
    quantity: "500 g",
    location: "dispensa",
    op: "set",
  });

  const items = db.listItems().filter((item) => item.name === "zucchero di canna bio");
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, "500 g");
  assert.equal(result.action, "updated");
});

test("una zona esplicita diversa crea una seconda unità legittima", () => {
  db.addItem({
    name: "latte d'avena",
    quantity: "1 cartone",
    location: "dispensa",
    locationExplicit: true,
  });
  db.addItem({
    name: "latte d'avena",
    quantity: "1 cartone",
    location: "frigo",
    locationExplicit: true,
  });

  const items = db.listItems().filter((item) => item.name === "latte d'avena");
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.location).sort(), ["dispensa", "frigo"]);
});

test("la zona viene aggiornata quando l'operatore la corregge", () => {
  db.addItem({ name: "pesto Barilla", quantity: "1 barattolo", location: "dispensa" });
  const [item] = db.listItems().filter((entry) => entry.name === "pesto Barilla");
  const moved = db.moveItem(item.id, "frigo");

  assert.equal(moved?.location, "frigo");
  assert.equal(db.listItems().filter((entry) => entry.name === "pesto Barilla").length, 1);
});

test("la scadenza viene registrata e mostrata", () => {
  const added = db.addItem({
    name: "prosciutto cotto",
    quantity: "100 g",
    location: "frigo",
    expires_at: "2026-12-19T22:59:59.000Z",
  });
  assert.ok(added.item.expires_at);
  assert.equal(new Date(added.item.expires_at!).getDate(), 19);
});

test("mergeDuplicates è idempotente su un archivio pulito", () => {
  const before = db.listItems().length;
  const first = db.mergeDuplicates();
  const second = db.mergeDuplicates();

  assert.equal(first.merged, 0);
  assert.equal(second.merged, 0);
  assert.equal(db.listItems().length, before);
});

test("removeAll svuota solo la zona indicata", () => {
  db.addItem({ name: "yogurt", quantity: "2", location: "frigo", locationExplicit: true });
  const removed = db.removeAll("frigo");
  const left = db.listItems().filter((item) => item.location === "frigo");

  assert.ok(removed >= 1);
  assert.equal(left.length, 0);
});

test("un conteggio con il nome ripetuto non crea un doppione", () => {
  db.addItem({ name: "kinder brioss", quantity: "2 kinder brioss", location: "dispensa" });
  db.addItem({ name: "kinder brioss", quantity: "1", location: "dispensa" });

  const items = db.listItems().filter((item) => item.name === "kinder brioss");
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, "3");
});

test("il consumo in peso scala senza archiviare", () => {
  const { item } = db.addItem({
    name: "farina di prova",
    quantity: "800 g",
    location: "dispensa",
  });

  const outcome = db.consumeItem(item.id, { kind: "measure", base: "g", amount: 326 });
  assert.equal(outcome?.status, "updated");
  if (outcome?.status === "updated") {
    assert.equal(outcome.remaining, "474 g");
  }

  const stored = db.getItem(item.id);
  assert.equal(stored?.quantity, "474 g");
});
