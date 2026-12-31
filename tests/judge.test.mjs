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

/** What is wrong when a library writes this line, or tells this. */
const toldOf = ({ line = "", event, ...more }) => {
  const answer = { ...run.answer, ...(event && { told: [event] }) };
  return judge({}, { ...all, runs: [{ ...run, err: line, answer }], before: {}, scenario: {}, outside: [], ...more });
};

test("a secret in the log is seen, in whatever form the line is", () => {
  const given = new Set(["in/film.mov", "a\\b.txt"]);
  for (const line of [
    "novitora: run=1 GET http://127.0.0.1:1/x",
    "DEBUG:novitora:uploading film.mov",
    "  second line of film.mov",
    "novitora run=1 call key=nvt_test_eu_other",
  ])
    assert.equal(toldOf({ line, given }).length, 1, line);
  assert.equal(toldOf({ line: "DEBUG:novitora:film.mov", given, client: "cli" }).length, 1);
  assert.equal(toldOf({ event: { file: "a\\b.txt" }, given }).length, 1);
  assert.deepEqual(toldOf({ line: "See https://novitora.com/docs/api/changelog.\n at x (file:///p/y.js:1:2)" }), []);
});

test("what is excused hides nothing else", () => {
  const given = new Set(["in/film.mov"]);
  assert.equal(toldOf({ line: "novitora run=1 upload file:///tmp/in/film.mov", given }).length, 2);
  assert.equal(toldOf({ event: { error: "file:///p/y.js:1:2", file: "film.mov" }, given }).length, 2);
  const log = { given, client: "python", scenario: { run: { log: true } } };
  assert.equal(toldOf({ ...log, line: "WARNING:novitora:again with film.mov" }).length, 1);
  assert.deepEqual(toldOf({ ...log, line: "INFO:httpx2:HTTP Request: GET http://127.0.0.1:1/..." }), []);
  for (const name of ["../evil.pdf", "..\\evil.pdf"]) {
    const journal = { calls: [], jobs: [{ outputs: [{ name }] }] };
    assert.equal(toldOf({ line: "novitora run=1 not saved: evil.pdf", journal }).length, 1, name);
  }
});

test("a file that was saved or was there before has a name too, and a link is one without its beginning", () => {
  assert.equal(toldOf({ line: "saved mine.pdf", files: { "out/mine.pdf": { start: "" } } }).length, 1);
  assert.equal(toldOf({ line: "to mine.pdf", scenario: { run: { save_to: "out/mine.pdf" } } }).length, 1);
  const calls = [{ kind: "download", path: "/_files/0123456789abcdef0123/r.pdf?x=1" }];
  assert.equal(toldOf({ line: "GET /_files/0123456789abcdef0123", journal: { calls, jobs: [] } }).length, 1);
});

test("with everything on, a library that tells nothing is red", () => {
  const journal = { calls: [{ kind: "start", path: "/v1/tools/convert" }], jobs: [] };
  const line = "2026-12-30T10:00:00Z novitora run=1 run tool=convert state=started";
  const event = { type: "run", run: 1 };
  assert.equal(toldOf({ told: true, journal }).length, 2);
  assert.equal(toldOf({ told: true, journal, line }).length, 1);
  assert.equal(toldOf({ told: true, journal, event }).length, 1);
  assert.deepEqual(toldOf({ told: true, journal, line, event }), []);
  // A warning comes without the log as well.
  assert.deepEqual(toldOf({ told: true, journal, line: "WARNING:novitora:on_event failed", event }), [
    "the log has no line",
  ]);
  assert.deepEqual(toldOf({ journal }), []);
});
