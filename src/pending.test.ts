import assert from "node:assert/strict";
import test from "node:test";
import {
  clearPending,
  getPending,
  isCancelReply,
  parseAmountReply,
  parsePickReply,
  setPending,
} from "./pending";

test("parsePickReply capisce numeri e ordinali", () => {
  assert.equal(parsePickReply("2", 3), 2);
  assert.equal(parsePickReply("la 2", 3), 2);
  assert.equal(parsePickReply("numero 3", 3), 3);
  assert.equal(parsePickReply("il secondo", 3), 2);
  assert.equal(parsePickReply("la prima", 3), 1);
  assert.equal(parsePickReply("quella con 145g", 3), null);
});

test("parsePickReply rifiuta indici fuori intervallo", () => {
  assert.equal(parsePickReply("9", 3), null);
  assert.equal(parsePickReply("0", 3), null);
  assert.equal(parsePickReply("boh", 3), null);
});

test("parseAmountReply interpreta pesi, pezzi e 'tutto'", () => {
  assert.deepEqual(parseAmountReply("83g"), { kind: "measure", base: "g", amount: 83 });
  assert.deepEqual(parseAmountReply("83 grammi"), { kind: "measure", base: "g", amount: 83 });
  assert.deepEqual(parseAmountReply("0,5 l"), { kind: "measure", base: "ml", amount: 500 });
  assert.deepEqual(parseAmountReply("2"), { kind: "count", count: 2 });
  assert.deepEqual(parseAmountReply("mezza"), { kind: "count", count: 0.5 });
  assert.equal(parseAmountReply("tutto"), "all");
  assert.equal(parseAmountReply("tutti"), "all");
  assert.equal(parseAmountReply("ho finito tutto"), "all");
  assert.equal(parseAmountReply("boh"), null);
});

test("isCancelReply riconosce le rinunce", () => {
  assert.equal(isCancelReply("annulla"), true);
  assert.equal(isCancelReply("lascia stare"), true);
  assert.equal(isCancelReply("niente"), true);
  assert.equal(isCancelReply("2"), false);
});

test("lo stato in sospeso si conserva e si azzera", () => {
  const chatId = 42;
  setPending(chatId, {
    kind: "amount",
    action: "consume",
    itemId: 7,
    name: "zucchero di canna bio",
    question: "quanto ne hai usato?",
    at: Date.now(),
  });

  const pending = getPending(chatId);
  assert.equal(pending?.kind, "amount");
  if (pending?.kind === "amount") {
    assert.equal(pending.itemId, 7);
  }

  clearPending(chatId);
  assert.equal(getPending(chatId), undefined);
});
