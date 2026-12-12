import assert from "node:assert/strict";
import test from "node:test";

process.env.BOT_TOKEN = "test";
process.env.OWNER_USER_ID = "1";
process.env.LLM_API_KEY = "test";

test("shouldRetry ritenta i rate limit e gli errori del server", async () => {
  const { shouldRetry } = await import("./llm");

  assert.equal(shouldRetry(429), true);
  assert.equal(shouldRetry(500), true);
  assert.equal(shouldRetry(503), true);
  assert.equal(shouldRetry(408), true);
  assert.equal(shouldRetry(400), false);
  assert.equal(shouldRetry(401), false);
  assert.equal(shouldRetry(404), false);
});
