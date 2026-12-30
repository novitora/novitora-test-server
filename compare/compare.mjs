#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * Sends the same calls to the real API and to the server of this repository, and says where the answers differ.
 *
 *   NOVITORA_TEST_KEY=nvt_test_… node compare/compare.mjs [--only word,word] [--json file]
 *
 * It takes a free test key and nothing else: about 60 jobs of the 500 a day. It takes about two minutes, and ends with
 *   0  nothing differs but what stands in known.json
 *   1  something differs, or something in known.json no longer does
 *   2  it could not be found out: no key, or the API did not answer
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { listen } from "../server/main.mjs";
import { exampleOf } from "../server/results.mjs";
import { FOR_PROGRAMS } from "../server/ways.mjs";
import { cases, NEEDS, STARTS } from "./cases.mjs";
import { differences, shapeOf } from "./shape.mjs";

const API = "https://api.novitora.com";
const AT_ONCE = 6;
const TRIES = 5;
const { values: asked } = parseArgs({ options: { only: { type: "string" }, json: { type: "string" } } });
const stop = (text) => {
  console.error(text);
  process.exit(2);
};
const key = process.env.NOVITORA_TEST_KEY ?? "";
if (!/^nvt_test_/.test(key))
  stop("NOVITORA_TEST_KEY has to be a test key, nvt_test_…: with a live one this would cost credits.");

/** A lost connection says nothing about how the API answers, so it is asked again. */
const reach = async (url, init) => {
  for (let tries = 1; ; tries++) {
    try {
      const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
      return { status: answer.status, headers: answer.headers, text: await answer.text() };
    } catch (error) {
      if (tries >= TRIES) throw new Error(`${url} cannot be reached: ${error.cause?.code ?? error.message}`);
      await sleep(1000 * 2 ** tries);
    }
  }
};
const ask = async (path, headers) => {
  try {
    const { status, text } = await reach(`${API}${path}`, { headers });
    if (status >= 500) stop(`The API answered ${status} to GET ${path}.`);
    return JSON.parse(text);
  } catch (error) {
    return stop(error.message);
  }
};

/** One side: every answer it gave to a case, in order. */
const side =
  (base, token, answers) =>
  async (method, path, body, headers = {}, { isPolled = false } = {}) => {
    const url = path.startsWith("http") ? path : `${base}${path}`;
    const own = new URL(url).origin === base && !url.includes("/_files/");
    const all = {
      ...(own && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
      // A lost answer is asked for again, and must not start a second job.
      ...(own && method === "POST" && { "idempotency-key": randomUUID() }),
      ...headers,
    };
    for (const name of Object.keys(all)) if (!all[name]) delete all[name];
    for (let tries = 1; ; tries++) {
      const answer = await reach(url, {
        method,
        headers: all,
        body: typeof body === "object" ? JSON.stringify(body) : body,
      });
      const { text } = answer;
      const isJson = /json/.test(answer.headers.get("content-type") ?? "");
      const said = isJson && text ? JSON.parse(text) : undefined;
      const code = said?.error?.code;
      // Not now: that says nothing about how the API answers.
      if (tries < TRIES && (answer.status >= 500 || code === "rate_limited" || code === "queue_full")) {
        await sleep(1000 * Math.min(30, Number(answer.headers.get("retry-after")) || 2 ** tries));
        continue;
      }
      if (answer.status >= 500 || answer.status === 429)
        throw new Error(`${method} ${path}: ${answer.status} ${code ?? ""}`);
      const isWaiting = isPolled && ["queued", "running"].includes(said?.status);
      // The end comes with the start or with a later look, as fast as a side is. Compared is the end, not the way to it.
      const isEnd = isPolled && answer.status === 201;
      const headersSeen = new Headers(answer.headers); // those of an answer cannot be changed
      if (isEnd) headersSeen.delete("location");
      if (!isWaiting)
        answers.push({
          call: `${method} ${path.replace(/_[A-Za-z0-9]{10,}/g, "_…").replace(/^http.*/, "its link")}`,
          status: isEnd ? 200 : answer.status,
          headers: headersSeen,
          body: said,
        });
      return said ?? {};
    }
  };

const { port } = await listen(FOR_PROGRAMS);
const words = asked.only?.split(",");
const queue = Object.keys(cases).filter((name) => !words || words.some((word) => name.includes(word)));
if (!queue.length) stop(`No case has one of these words in its name: ${asked.only}.`);
const found = [];
const failed = [];
const left = [];

/** A key may do only what it was made for. What it may not do is left out, and said. */
const { caller } = await ask("/v1/account", { authorization: `Bearer ${key}` });
if (!caller) stop("The API does not take this key.");
if (!caller.scopes.includes("run")) stop('The key has no right "run", and nearly every case starts a job.');
for (const [name, right] of Object.entries(NEEDS))
  if (!caller.scopes.includes(right) && queue.includes(name)) {
    queue.splice(queue.indexOf(name), 1);
    left.push(`${name}: the key has no right "${right}"`);
  }

const known = JSON.parse(readFileSync(join(import.meta.dirname, "known.json"), "utf8"));
const fits = (rule, one) =>
  new RegExp(`^(${rule.case})$`).test(one.case) && new RegExp(`^(${rule.where})$`).test(one.where);
const isKnown = (one) => known.some((rule) => fits(rule, one));

/** What differs in one case, with every answer of both sides beside the other. */
const differs = async (name) => {
  const [real, ours] = [[], []];
  const ends = await Promise.allSettled([
    cases[name](side(API, key, real)),
    cases[name](side(`http://127.0.0.1:${port}`, `nvt_test_eu_${caller.owner === "person" ? "person" : "demo"}`, ours)),
  ]);
  if (ends[0].status === "rejected") throw ends[0].reason;
  const all = [];
  if (ends[1].status === "rejected")
    return [{ case: name, where: "the whole case", api: "works", here: ends[1].reason.message }];
  for (let at = 0; at < Math.max(real.length, ours.length); at++) {
    if (!real[at] || !ours[at]) {
      const [api, here] = [real, ours].map((answers) => answers[at]?.call ?? "none");
      all.push({ case: name, where: `answer ${at + 1}`, api, here });
      break;
    }
    for (const one of differences(shapeOf(real[at]), shapeOf(ours[at])))
      all.push({ case: name, call: real[at].call, ...one });
  }
  return all;
};
/** The same difference, whatever id or reference the call had. */
const same = ({ call: _, ...one }) => JSON.stringify(one);
/** On a crowded day a job takes longer, and one answer more or less comes of it. So what differs has to do it twice. */
const compare = async (name) => {
  try {
    let all = await differs(name);
    if (all.some((one) => !isKnown(one))) {
      const again = (await differs(name)).map(same);
      all = all.filter((one) => isKnown(one) || again.includes(same(one)));
    }
    found.push(...all);
  } catch (error) {
    failed.push(`${name}: ${error.message}`);
  }
};
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) await compare(name);
  }),
);

if (!words) {
  const { data } = await ask("/v1/tools");
  for (const { name } of data)
    if (!STARTS[name])
      found.push({ case: `tool ${name}`, where: "compare/cases.mjs", api: "a tool", here: "no case for it" });
  const formats = await ask("/v1/formats");
  for (const to of new Set(formats.data.flatMap((format) => format.converts_to)))
    if (!exampleOf(to)) found.push({ case: "files", where: "server/results", api: `writes ${to}`, here: "no example" });
}

const fresh = found.filter((one) => !isKnown(one));
const gone =
  words || failed.length ? [] : known.filter((rule) => rule.always !== true && !found.some((one) => fits(rule, one)));
if (asked.json)
  writeFileSync(
    asked.json,
    `${JSON.stringify({ at: new Date().toISOString(), differs: fresh, known: found.length - fresh.length, gone, failed, left }, null, 1)}\n`,
  );

for (const one of fresh)
  console.log(`${one.case} · ${one.call ?? ""} · ${one.where}: the API ${one.api}, here ${one.here}`);
for (const rule of gone)
  console.log(`known.json says "${rule.case}" differs in "${rule.where}", and it no longer does`);
for (const text of failed) console.log(`not compared: ${text}`);
for (const text of left) console.log(`left out: ${text}`);
console.log(
  `${fresh.length} new differences, ${found.length - fresh.length} known ones, ${failed.length} cases not compared`,
);
process.exit(failed.length ? 2 : fresh.length || gone.length ? 1 : 0);
