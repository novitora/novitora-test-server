// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// A slip in a scenario must be red: a check that nobody makes looks green.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isOnlySlow, judge } from "../suite/judge.mjs";
import { everythingSaid } from "../suite/one.mjs";

const run = { answer: { ends: "ok", ms: 5 }, said: "", ms: 9 };
const all = { client: "node", runs: [run], journal: { calls: [], jobs: [] }, files: {}, given: new Set() };
const judged = (expect) => judge(expect, { ...all, before: {}, scenario: {}, outside: [] });

test("what fits is green", () => assert.deepEqual(judged({ ends: "ok", starts: 0, within_ms: 5 }), []));

test("a slip is red", () => {
  assert.equal(judged({ end: "ok" }).length, 1);
  assert.equal(judged({ saved: "hole" }).length, 1);
  assert.equal(judged({ ends: "ok", but: { nod: { ends: "error" } } }).length, 1);
  assert.throws(() => judged({ calls: { starts: 0 } }), /no kind of call/);
  assert.throws(() => judged({ headers: { strat: { "user-agent": "x" } } }), /no kind of call/);
});

test("headers of calls that nobody made are red", () => {
  assert.equal(judged({ headers: { start: { authorization: null } } }).length, 1);
});

test("a control character is seen as it was, although the driver packs it in letters", () => {
  const answer = { ends: "error", said: "\u001b[2Jgone\n::set-env name=PATH::/evil" };
  const said = everythingSaid("", JSON.stringify(answer), answer);
  const wrong = (text) =>
    judge({ never_says: [text] }, { ...all, runs: [{ ...run, answer, said }], before: {}, scenario: {}, outside: [] });
  assert.equal(wrong("\u001b[2J").length, 1);
  assert.equal(wrong("\n::set-env").length, 1);
});

test("too early is not slow", () => {
  assert.equal(isOnlySlow(judged({ within_ms: 1 })), true);
  assert.equal(isOnlySlow(judged({ at_least_ms: 100 })), false);
  assert.equal(isOnlySlow([]), false);
  const waited = (ms) => {
    const calls = [0, ms].map((at_ms) => ({ kind: "start", at_ms }));
    const expect = { pauses_ms: { start: [[900, 2000]] } };
    return judge(expect, { ...all, journal: { calls, jobs: [] }, before: {}, scenario: {}, outside: [] });
  };
  assert.equal(isOnlySlow(waited(2500)), true);
  assert.equal(isOnlySlow(waited(12)), false);
  assert.equal(isOnlySlow([...waited(2500), "exit code 1, and should be 0"]), false);
});

test("only who was ended by force may be silent", () => {
  const silent = (isForced) =>
    judge(
      { exits: [130] },
      { ...all, runs: [{ ...run, answer: null, exit: 1, isForced }], before: {}, scenario: {}, outside: [] },
    );
  assert.deepEqual(silent(true), []);
  assert.equal(silent(false).length, 2);
});
