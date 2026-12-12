import assert from "node:assert/strict";
import test from "node:test";
import { nameKey, sameName } from "./match";

test("sameName riconosce singolari e plurali", () => {
  assert.equal(sameName("uova", "uovo"), true);
  assert.equal(sameName("carote", "carota"), true);
  assert.equal(sameName("banane", "banana"), true);
  assert.equal(sameName("Coca-Cola", "coca cola"), true);
});

test("sameName non confonde alimenti diversi", () => {
  assert.equal(sameName("pasta", "penne"), false);
  assert.equal(sameName("pasta farfalle medie", "pasta"), false);
  assert.equal(sameName("margarina", "burro"), false);
});

test("nameKey ignora accenti, maiuscole e plurali", () => {
  assert.equal(nameKey("Caffè Macinato"), "caff macinat");
  assert.equal(nameKey("caffe macinati"), "caff macinat");
});
