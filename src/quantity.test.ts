import assert from "node:assert/strict";
import test from "node:test";
import {
  applyConsumption,
  formatMeasure,
  formatQuantity,
  parseQuantity,
  quantitySignature,
} from "./quantity";

test("parseQuantity riconosce un conteggio", () => {
  assert.deepEqual(parseQuantity("3"), { kind: "count", count: 3, unit: "" });
  assert.deepEqual(parseQuantity("2 confezioni"), {
    kind: "count",
    count: 2,
    unit: "confezioni",
  });
  assert.deepEqual(parseQuantity("1 barattolo piccolo"), {
    kind: "count",
    count: 1,
    unit: "barattolo piccolo",
  });
  assert.deepEqual(parseQuantity("3 kinder brioss"), {
    kind: "count",
    count: 3,
    unit: "kinder brioss",
  });
});

test("parseQuantity riconosce i pesi e i volumi", () => {
  assert.deepEqual(parseQuantity("500g"), {
    kind: "measure",
    base: "g",
    amount: 500,
    unit: "g",
  });
  assert.deepEqual(parseQuantity("1 kg"), {
    kind: "measure",
    base: "g",
    amount: 1000,
    unit: "kg",
  });
  assert.deepEqual(parseQuantity("1,5 kg"), {
    kind: "measure",
    base: "g",
    amount: 1500,
    unit: "kg",
  });
  assert.deepEqual(parseQuantity("1lt"), {
    kind: "measure",
    base: "ml",
    amount: 1000,
    unit: "lt",
  });
  assert.deepEqual(parseQuantity("500 ml"), {
    kind: "measure",
    base: "ml",
    amount: 500,
    unit: "ml",
  });
});

test("parseQuantity ignora quantità vuote e interpreta le ambigue", () => {
  assert.deepEqual(parseQuantity("1/2"), { kind: "count", count: 0.5, unit: "" });
  assert.deepEqual(parseQuantity("mezzo"), { kind: "count", count: 0.5, unit: "" });
  assert.equal(parseQuantity(""), null);
  assert.equal(parseQuantity(null), null);
});

test("formatQuantity concorda l'unità con il numero", () => {
  assert.equal(formatQuantity(2, ""), "2");
  assert.equal(formatQuantity(1, "confezioni"), "1 confezione");
  assert.equal(formatQuantity(3, "confezione"), "3 confezioni");
  assert.equal(formatQuantity(2, "barattolo piccolo"), "2 barattoli piccolo");
});

test("formatMeasure sceglie un'unità leggibile", () => {
  assert.equal(formatMeasure(800, "g"), "800 g");
  assert.equal(formatMeasure(1500, "g"), "1,5 kg");
  assert.equal(formatMeasure(500, "ml"), "500 ml");
  assert.equal(formatMeasure(2000, "ml"), "2 l");
  assert.equal(formatMeasure(0.5, "g"), "0,5 g");
});

test("applyConsumption scala i conteggi", () => {
  assert.deepEqual(applyConsumption("3", { kind: "count", count: 1 }), {
    status: "updated",
    consumed: "1",
    remaining: "2",
    quantity: "2",
  });
  assert.deepEqual(applyConsumption("2 confezioni", { kind: "count", count: 1 }), {
    status: "updated",
    consumed: "1 confezione",
    remaining: "1 confezione",
    quantity: "1 confezione",
  });
  assert.deepEqual(applyConsumption("3", { kind: "count", count: 3 }), {
    status: "removed",
    consumed: "3",
  });
});

test("applyConsumption scala i pesi e i volumi", () => {
  assert.deepEqual(applyConsumption("1 kg", { kind: "measure", base: "g", amount: 200 }), {
    status: "updated",
    consumed: "200 g",
    remaining: "800 g",
    quantity: "800 g",
  });
  assert.deepEqual(applyConsumption("500 ml", { kind: "measure", base: "ml", amount: 200 }), {
    status: "updated",
    consumed: "200 ml",
    remaining: "300 ml",
    quantity: "300 ml",
  });
  assert.deepEqual(applyConsumption("1lt", { kind: "measure", base: "ml", amount: 2000 }), {
    status: "removed",
    consumed: "1 l",
  });
});

test("applyConsumption archivia tutto con 'all'", () => {
  assert.deepEqual(applyConsumption("3", "all"), { status: "removed", consumed: "3" });
  assert.deepEqual(applyConsumption("1 kg", "all"), { status: "removed", consumed: "1 kg" });
  assert.deepEqual(applyConsumption("mezzo", "all"), { status: "removed", consumed: "0,5" });
});

test("applyConsumption gestisce la quantità mancante", () => {
  assert.deepEqual(applyConsumption("3", "needs-amount"), {
    status: "updated",
    consumed: "1",
    remaining: "2",
    quantity: "2",
  });
  assert.deepEqual(applyConsumption("1 kg", "needs-amount"), { status: "needs-amount" });
  assert.deepEqual(applyConsumption(null, "needs-amount"), { status: "removed", consumed: "1" });
});

test("applyConsumption interpreta un numero secco su una misura", () => {
  assert.deepEqual(applyConsumption("1 kg", { kind: "count", count: 200 }), {
    status: "updated",
    consumed: "200 g",
    remaining: "800 g",
    quantity: "800 g",
  });
  assert.deepEqual(applyConsumption("1 kg", { kind: "count", count: 1 }), {
    status: "needs-amount",
  });
});

test("applyConsumption segnala le unità incompatibili", () => {
  assert.deepEqual(applyConsumption("3", { kind: "measure", base: "g", amount: 200 }), {
    status: "unit-mismatch",
  });
  assert.deepEqual(applyConsumption("500 ml", { kind: "measure", base: "g", amount: 200 }), {
    status: "unit-mismatch",
  });
});

test("parseQuantity riconosce le frazioni e i numeri a parole", () => {
  assert.deepEqual(parseQuantity("0,5 busta"), { kind: "count", count: 0.5, unit: "busta" });
  assert.deepEqual(parseQuantity("mezza busta"), { kind: "count", count: 0.5, unit: "busta" });
  assert.deepEqual(parseQuantity("mezzo litro"), {
    kind: "measure",
    base: "ml",
    amount: 500,
    unit: "litro",
  });
  assert.deepEqual(parseQuantity("1/2 kg"), { kind: "measure", base: "g", amount: 500, unit: "kg" });
  assert.deepEqual(parseQuantity("tre quarti di barattolo"), {
    kind: "count",
    count: 0.75,
    unit: "barattolo",
  });
  assert.deepEqual(parseQuantity("due confezioni"), {
    kind: "count",
    count: 2,
    unit: "confezioni",
  });
  assert.deepEqual(parseQuantity("una busta"), { kind: "count", count: 1, unit: "busta" });
});

test("formatQuantity mantiene le frazioni e concorda il plurale", () => {
  assert.equal(formatQuantity(0.5, "busta"), "0,5 busta");
  assert.equal(formatQuantity(1, "busta"), "1 busta");
  assert.equal(formatQuantity(1.25, "busta"), "1,25 buste");
  assert.equal(formatQuantity(2, "busta"), "2 buste");
  assert.equal(formatQuantity(0.5, ""), "0,5");
});

test("applyConsumption scala le frazioni senza perdere il resto", () => {
  assert.deepEqual(applyConsumption("1 busta", { kind: "count", count: 0.5 }), {
    status: "updated",
    consumed: "0,5 busta",
    remaining: "0,5 busta",
    quantity: "0,5 busta",
  });
  assert.equal(applyConsumption("0,5 busta", { kind: "count", count: 0.5 }).status, "removed");
  assert.deepEqual(applyConsumption("8 porzioni", { kind: "count", count: 2 }), {
    status: "updated",
    consumed: "2 porzioni",
    remaining: "6 porzioni",
    quantity: "6 porzioni",
  });
});

test("quantitySignature distingue misure, conteggi e unità", () => {
  assert.equal(quantitySignature("500 g"), "m:g");
  assert.equal(quantitySignature("1 kg"), "m:g");
  assert.equal(quantitySignature("2 confezioni"), "c:confezione");
  assert.equal(quantitySignature("1 confezione"), "c:confezione");
  assert.equal(quantitySignature("1 vaschetta"), "c:vaschetta");
  assert.equal(quantitySignature(null), "none");
  assert.equal(quantitySignature("mezzo"), "c:");
});
