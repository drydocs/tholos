import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerOf,
  elapsed,
  explain,
  formatDuration,
  formatLeft,
  formatXlm,
  phaseOf,
  sourceLink,
  type Claim,
} from "./claims";

const claim: Claim = {
  id: 0,
  question: "Did it rain?",
  source: "",
  claimed: false,
  final: null,
  status: "Pending",
  asserter: "GAAAAAAAAAAAAAAAAAAA1111",
  challenger: null,
  bond: 50_000_000n,
  askedAt: 1000,
  endsAt: 1600,
  judges: ["a", "b", "c"],
  voted: [],
  votesFor: 0,
  votesAgainst: 0,
};
const challenged = { ...claim, challenger: "GBBBBBBBBBBBBBBBBBBB2222" };

test("a claim can be challenged through the last second of its window", () => {
  assert.equal(phaseOf(claim, 1600), "open");
  assert.equal(phaseOf(claim, 1601), "ready");
  assert.equal(elapsed(claim, 1300), 0.5);
  assert.equal(elapsed(claim, 9999), 1);
});

test("an overturned answer shows the corrected one and who won", () => {
  const overturned: Claim = {
    ...challenged,
    status: "Resolved",
    final: true,
    votesAgainst: 2,
  };
  assert.equal(phaseOf(overturned, 0), "final");
  assert.equal(answerOf(overturned), "Yes");
  assert.equal(
    explain(overturned, 0),
    "GAAA…1111 said no. GBBB…2222 challenged it, and the judges agreed with the challenge, 2 to 0.",
  );
});

test("an upheld answer says the judges sided with the asserter", () => {
  const upheld: Claim = {
    ...challenged,
    status: "Resolved",
    final: false,
    votesFor: 2,
    votesAgainst: 1,
  };
  assert.equal(answerOf(upheld), "No");
  assert.match(explain(upheld, 0), /sided with GAAA…1111, 2 to 1/);
});

test("a stalled dispute has no answer", () => {
  const stalled: Claim = { ...challenged, status: "Resolved" };
  assert.equal(phaseOf(stalled, 0), "void");
  assert.match(explain(stalled, 0), /Both stakes were returned/);
});

test("amounts and times are exact", () => {
  assert.equal(formatXlm(50_000_000n), "5 XLM");
  assert.equal(formatXlm(500_001n), "0.0500001 XLM");
  assert.equal(formatLeft(65), "1:05 left");
  assert.equal(formatLeft(-3), "0:00 left");
  assert.equal(formatLeft(11_400), "3 h 10 min left");
  assert.equal(formatDuration(600), "10 minutes");
  assert.equal(formatDuration(3600), "1 hour");
});

test("only web links become clickable", () => {
  assert.equal(sourceLink("https://example.com/a?b=1")?.site, "example.com");
  assert.equal(sourceLink("javascript:alert(1)"), null);
  assert.equal(sourceLink("The Guardian, page 3"), null);
});
