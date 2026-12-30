/** The contract's error codes a visitor can run into, in plain words. */
const CONTRACT_ERRORS: Record<number, string> = {
  5: "Someone else got there first: this answer has already been challenged or made final.",
  6: "This answer is no longer being judged.",
  7: "The time to challenge this answer has passed.",
  8: "This answer can still be challenged, so it cannot be made final yet.",
  9: "Only this question's judges can vote.",
  10: "You have already voted on this question.",
  11: "New activity is paused on this contract.",
  22: "You posted this answer, so you cannot challenge it. Use another account.",
  27: "You are part of this dispute, so you cannot judge it.",
  29: "The question or source is too long.",
};

const BY_NAME: Record<string, number> = {
  NotPending: 5,
  NotDisputed: 6,
  ChallengeWindowClosed: 7,
  ChallengeWindowOpen: 8,
  NotAResolver: 9,
  AlreadyVoted: 10,
  Paused: 11,
  SelfDispute: 22,
  SelfVote: 27,
  InvalidClaim: 29,
};

export function explainError(error: unknown): string {
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : String(error);
  const code = /Error\(Contract, #(\d+)\)/.exec(message)?.[1] ?? BY_NAME[message];
  const known = code === undefined ? undefined : CONTRACT_ERRORS[Number(code)];
  if (known) return known;
  if (/declin|reject|denied/i.test(message)) return "You cancelled the signature. Nothing was sent.";
  if (/balance|underfunded|insufficient/i.test(message)) {
    return "This account does not have enough test XLM for the stake.";
  }
  if (/fetch|network|timeout/i.test(message)) {
    return "Stellar did not answer. Check your connection and try again.";
  }
  // Messages thrown by this app are already written for a reader.
  return message.length < 160 && !message.includes("{") ? message : "That did not go through. Try again.";
}
