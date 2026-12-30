import assert from "node:assert/strict";
import { test } from "node:test";
import { explainError } from "./errors";

test("contract errors read as sentences, from a simulation or a result", () => {
  const expected = "The time to challenge this answer has passed.";
  assert.equal(explainError(new Error("HostError: Error(Contract, #7)\nEvent log...")), expected);
  assert.equal(explainError(new Error("ChallengeWindowClosed")), expected);
  assert.equal(explainError({ message: "ChallengeWindowClosed" }), expected);
});

test("an unknown technical failure is not shown raw", () => {
  assert.equal(explainError(new Error("x".repeat(500))), "That did not go through. Try again.");
});
