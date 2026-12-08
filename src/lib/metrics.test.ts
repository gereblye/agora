// Tests for the two vote readings on a statement (docs/PLAN.md §3.4, §5):
// "wisdom of crowds" (one person, one vote) vs. "expert opinion" (expertise
// weighted). Self-contained; run with `npm run test:metrics` (tsx, no framework).
//
// tallyVotes is pure (no DB), so it pins the aggregation math directly: the two
// readings diverge exactly when the weighting function stops being constant,
// which is the seam the still-TODO expert model will fill.

import { tallyVotes, expertWeight, type VoteScore } from "./metrics";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}
const approx = (a: number, b: number) => Math.abs(a - b) < 1e-9;

const vote = (value: number, reputation = 0) => ({ value, user: { reputation } });
const equal = () => 1;

// ---- 1. Empty ballots fall back to the neutral prior, not NaN. ----
{
  const s = tallyVotes([], equal);
  check("no votes → neutral 0.5", s.score === 0.5);
  check("no votes → zero voters", s.voters === 0);
  check("no votes → zero weight", s.forWeight === 0 && s.againstWeight === 0);
}

// ---- 2. Wisdom of crowds: every voter counts equally. ----
{
  const votes = [vote(1), vote(1), vote(1), vote(-1)];
  const s = tallyVotes(votes, equal);
  check("3 for / 1 against → 75%", approx(s.score, 0.75));
  check("voters counts every ballot", s.voters === 4);
  check("for-weight is the agree count", s.forWeight === 3);
  check("against-weight is the disagree count", s.againstWeight === 1);
}

// ---- 3. Unanimity reads as 1 or 0 regardless of turnout. ----
{
  check("all agree → 100%", tallyVotes([vote(1), vote(1)], equal).score === 1);
  check("all disagree → 0%", tallyVotes([vote(-1)], equal).score === 0);
}

// ---- 4. Expertise weighting can diverge from the crowd. ----
// Uses a hypothetical weight model (reputation as weight) to prove the machinery
// already distinguishes the two readings — the real model is still TODO.
{
  // One high-reputation dissenter outweighs three equal-weight agreers.
  const votes = [vote(1, 1), vote(1, 1), vote(1, 1), vote(-1, 10)];
  const byReputation = (u: { reputation: number }) => u.reputation;
  const crowd = tallyVotes(votes, equal);
  const expert = tallyVotes(votes, byReputation);
  check("crowd favors the majority", approx(crowd.score, 0.75));
  check("expert weighting flips below half", expert.score < 0.5, `got ${expert.score}`);
  check("expert for-weight sums reputations", expert.forWeight === 3);
  check("expert against-weight sums reputations", expert.againstWeight === 10);
  check("both readings see the same sample size", crowd.voters === expert.voters);
}

// ---- 5. The shipped expertWeight is a neutral placeholder (every voter == 1). ----
// So today the expert reading must equal the crowd reading on identical ballots.
{
  const votes = [vote(1, 5), vote(1, 0), vote(-1, 99)];
  const crowd: VoteScore = tallyVotes(votes, equal);
  const expert: VoteScore = tallyVotes(votes, expertWeight);
  check("placeholder expertWeight returns 1", expertWeight({ reputation: 42 }) === 1);
  check("expert reading currently mirrors the crowd", approx(crowd.score, expert.score));
}

// ---- 6. Negative weights are clamped to zero (defensive). ----
{
  const s = tallyVotes([vote(1, 0), vote(-1, 0)], (u) => (u.reputation === 0 ? -5 : 1));
  check("negative weights clamp to 0", s.forWeight === 0 && s.againstWeight === 0);
  check("fully-clamped tally is neutral", s.score === 0.5);
}

// ---- report ----
console.log(`\n${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
}
console.log("All vote-scoring checks passed. ✓");
