// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The list itself: nothing in it may be forgotten or misspelled without somebody noticing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CLIENTS } from "../suite/one.mjs";
import { cannot, scenarios, whyNot } from "../suite/scenarios.mjs";

const read = (path) => JSON.parse(readFileSync(join(import.meta.dirname, "..", path), "utf8"));
const all = scenarios();
const ids = new Set(all.map(({ id }) => id));
const PLAIN_WORDS = /^(?!.*(?:\/\/|\bwww\.))[\p{L}\p{N} .,;:'"`()\-+/%!?=…]{1,300}$/iu;
const { breaks } = read("breaks.json");
/** The small disk is there in the container alone. */
const why = (one, client) => whyNot({ ...one, needs: one.needs?.filter((need) => need !== "a small disk") }, client);

test("every scenario has a name of its own, a reason, and something it expects", () => {
  assert.equal(ids.size, all.length);
  for (const { id, title, why, expect } of all) {
    assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(why?.endsWith("."), `${id} says in a sentence why it matters`);
    assert.match(title ?? "", /^[\p{Lu}\d].{1,78}[^\s.]$/u, `${id} has a title that a customer understands`);
    // The public page shows both, and leaves out what is more than plain words.
    for (const text of [title, why]) assert.match(text, PLAIN_WORDS, `${id}: "${text}" is plain words, without a link`);
    assert.ok(Object.keys(expect ?? {}).length, `${id} expects something`);
    assert.ok(expect.within_ms, `${id} says how long it may take`);
  }
});

test("every scenario was red once, and says with which version", () => {
  for (const { id, failed } of all) {
    assert.ok(CLIENTS[failed?.client] && failed.version, `${id} names the version that failed`);
    if (failed.break)
      assert.ok(
        breaks.find((one) => one.id === failed.break)?.red.includes(id),
        `${failed.break} has ${id} in its list`,
      );
  }
  for (const { id, red, client } of breaks)
    for (const one of red) {
      assert.ok(ids.has(one), `${id} names ${one}, which is there`);
      assert.equal(
        why(
          all.find((scenario) => scenario.id === one),
          client,
        ),
        null,
        `${client} can do ${one}`,
      );
    }
});

test("every scenario is done by at least one client, and every reason for leaving one out is used", () => {
  const clients = Object.keys(CLIENTS);
  for (const one of all)
    assert.ok(
      clients.some((client) => why(one, client) === null),
      one.id,
    );
  const needs = new Set(all.flatMap((one) => one.needs ?? []));
  for (const [client, { can_not: list = {}, not_these: some = {} }] of Object.entries(cannot)) {
    for (const need of Object.keys(list)) assert.ok(needs.has(need), `${client}: some scenario needs "${need}"`);
    for (const id of Object.keys(some)) assert.ok(ids.has(id), `${client}: there is a scenario ${id}`);
  }
  for (const [client, list] of Object.entries(read("known-red.json")))
    for (const id of Object.keys(list)) assert.ok(CLIENTS[client] && ids.has(id), `known-red.json: ${client} ${id}`);
});

test("the short list is short", () => {
  const short = all.filter((one) => one.short);
  assert.ok(short.length >= 5 && short.length <= 8, `${short.length} scenarios are short`);
});

test("every signed message has its scenario", () => {
  for (const { id } of read("webhooks/messages.json").messages) assert.ok(ids.has(`webhook-${id}`), id);
});
