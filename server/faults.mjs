// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Mistakes on demand. A fault says what goes wrong with the nth call of a kind:
//
//   { "call": "start", "nth": 1, "times": 1, "do": "drop_answer" }
//
// `call` is one of KINDS, or a method and a path with stars: "GET /v1/jobs/*". `nth` counts from the moment the fault was
// sent, `times: 0` means from then on, and `for_ms` for so long after the first one. `before: true` lets it happen before
// any work is done; otherwise the server does what it was asked and only the answer goes wrong. docs/faults.md has the list.
import { gzipSync } from "node:zlib";
import { Fail } from "./errors.mjs";
import { WORDS } from "./on-purpose.mjs";

/** What a client does, whatever the address of it is. */
const KINDS = {
  any: () => true,
  start: (m, p) => m === "POST" && /^\/v1\/tools\/[^/]+$/.test(p),
  read: (m, p) => m === "GET" && /^\/v1\/jobs\/[^/]+$/.test(p),
  list: (m, p) => m === "GET" && /^\/v1\/(jobs|batches|files|webhooks|deliveries)$/.test(p),
  cancel: (m, p) => m === "POST" && /^\/v1\/(jobs|batches)\/[^/]+\/cancel$/.test(p),
  delete: (m) => m === "DELETE",
  upload: (m, p) => m === "POST" && p === "/v1/files",
  import: (m, p) => m === "POST" && p === "/v1/files/import",
  start_upload: (m, p) => m === "POST" && p === "/v1/files/start-upload",
  part: (m, p) => m === "PUT" && p.startsWith("/_upload/"),
  read_file: (m, p) => m === "GET" && /^\/v1\/files\/[^/]+$/.test(p),
  download: (m, p) => m === "GET" && (/^\/_(files|zip)\//.test(p) || /^\/v1\/.+\/content$/.test(p)),
  start_batch: (m, p) => m === "POST" && /^\/v1\/batches\/[^/]+$/.test(p),
  read_batch: (m, p) => m === "GET" && /^\/v1\/batches\/[^/]+$/.test(p),
  account: (m, p) => m === "GET" && p === "/v1/account",
  tools: (m, p) => m === "GET" && /^\/v1\/tools(\/[^/]+)?$/.test(p),
};
/** The kinds of calls, for whoever counts them. */
export const kinds = Object.keys(KINDS);
export const kindOf = (method, path) =>
  Object.keys(KINDS).find((kind) => kind !== "any" && KINDS[kind](method, path)) ?? null;

/** What each fault takes beside `call`, `nth`, `times`, `do` and `before`. */
const TAKES = {
  status: ["status", "code", "message", "headers", "text"],
  come_back_later: ["status", "seconds", "date_in_seconds", "header"],
  expired_link: [],
  drop_answer: [],
  drop_request: [],
  silence: [],
  late: ["ms"],
  slow: ["bytes", "every_ms", "from_byte"],
  cut: ["after_bytes", "from_the_end", "size"],
  wrong_size: ["by"],
  other_bytes: ["at"],
  arrives_changed: ["at"],
  swap_parts: [],
  ignore_range: [],
  answer_at_once: [],
  web_page: ["text"],
  redirect: ["to", "status"],
  broken_json: ["text"],
  endless: ["first"],
  change_answer: ["set", "headers"],
  only_a_part: ["from_byte"],
  pack: ["damaged"],
};
/** What the values may be, whichever fault takes them. */
const atLeast = (least) => [(v) => Number.isInteger(v) && v >= least, `a whole number from ${least}`];
const aText = [(v) => typeof v === "string", "a text"];
const anObject = [(v) => v !== null && typeof v === "object" && !Array.isArray(v), "an object"];
const VALUES = {
  before: [(v) => typeof v === "boolean", "true or false"],
  damaged: [(v) => typeof v === "boolean", "true or false"],
  status: [(v) => Number.isInteger(v) && v >= 200 && v <= 599, "a number from 200 to 599"],
  size: [(v) => ["known", "unknown", "chunks"].includes(v), '"known", "unknown" or "chunks"'],
  by: [Number.isInteger, "a whole number"],
  date_in_seconds: [Number.isFinite, "a number"],
  seconds: [(v) => Number.isFinite(v) && v >= 0, "a number from 0"],
  nth: atLeast(1),
  bytes: atLeast(1),
  for_ms: atLeast(1),
  headers: anObject,
  set: anObject,
  ...Object.fromEntries(["call", "code", "message", "text", "to", "first", "header"].map((name) => [name, aText])),
  ...Object.fromEntries(
    ["times", "ms", "every_ms", "from_byte", "after_bytes", "from_the_end", "at"].map((name) => [name, atLeast(0)]),
  ),
};

const COMMON = ["call", "nth", "times", "for_ms", "do", "before"];

export const readFault = (given) => {
  const wrong = (text) => {
    throw new Fail("invalid_request", text);
  };
  if (!given || typeof given !== "object") wrong("A fault is a JSON object.");
  if (typeof given.do !== "string" || !Object.hasOwn(TAKES, given.do))
    wrong(`"do" is one of: ${[...Object.keys(TAKES), ...WORDS].join(", ")}.`);
  const known = [...COMMON, ...TAKES[given.do]];
  for (const key of Object.keys(given))
    if (!known.includes(key)) wrong(`"${given.do}" takes no "${key}". It takes: ${known.join(", ")}.`);
  for (const [name, value] of Object.entries(given)) {
    const [isGood, what] = VALUES[name] ?? [() => true];
    if (!isGood(value)) wrong(`"${name}" is ${what}.`);
  }
  if (given.times !== undefined && given.for_ms !== undefined) wrong('Either "times" or "for_ms".');
  const { call = "any", nth = 1, times = 1 } = given;
  const pattern = /^([A-Z]+) (\/\S*)$/.exec(call);
  if (!pattern && !Object.hasOwn(KINDS, call))
    wrong(`"call" is one of ${Object.keys(KINDS).join(", ")}, or like "GET /v1/jobs/*".`);
  const path = pattern && new RegExp(`^${pattern[2].replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
  const fits = pattern ? (m, p) => m === pattern[1] && path.test(p) : KINDS[call];
  const before = given.before ?? given.do === "drop_request";
  return {
    ...given,
    before,
    fits,
    first_call: nth,
    last_call: times ? nth + times - 1 : Number.POSITIVE_INFINITY,
    count: 0,
  };
};

/** Whether it is the turn of this fault, which has just counted a call. */
const isDue = (fault) => {
  if (fault.count < fault.first_call) return false;
  if (fault.for_ms === undefined) return fault.count <= fault.last_call;
  fault.until ??= Date.now() + fault.for_ms;
  return Date.now() < fault.until;
};

/** Those this call is about. Every one counts it, also when another one was first. */
const counted = (faults, method, path) => {
  const mine = faults.filter((fault) => fault.fits(method, path));
  for (const fault of mine) fault.count++;
  return mine;
};

/** The fault this call runs into, or null. */
export const faultFor = (faults, method, path) =>
  counted(
    faults.filter((fault) => fault.do !== "answer_at_once"),
    method,
    path,
  ).find(isDue) ?? null;

/** Whether this call is answered at once, although it asked to be held until the job ends: the API may do that. */
export const isAtOnce = (faults, method, path) =>
  counted(
    faults.filter((fault) => fault.do === "answer_at_once"),
    method,
    path,
  ).some(isDue);

const json = (status, value, headers = {}) => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: Buffer.from(JSON.stringify(value)),
});

/** A value deep inside an answer: "outputs.0.size". What every object has in common is no part of the answer. */
const put = (value, path, to) => {
  const steps = path.split(".");
  const last = steps.pop();
  let at = value;
  for (const step of steps) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, step)) return;
    at = at[step];
  }
  if (at !== null && typeof at === "object") at[last] = to;
};

/** Takes a header away when it is null. */
const withHeaders = (answer, headers = {}) => {
  const all = { ...answer.headers };
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) delete all[name.toLowerCase()];
    else all[name.toLowerCase()] = String(value);
  }
  return { ...answer, headers: all };
};

/** The answer as the fault wants it. What happens on the wire is in send.mjs. */
export const spoil = (fault, answer) => {
  switch (fault.do) {
    case "status": {
      const { status = 500, code = "internal_error", message = "Our fault: made on purpose.", headers, text } = fault;
      const error = { code, message, param: null, retryable: status >= 500 || status === 429, docs_url: null };
      const made = json(status, { error: { ...error, request_id: answer.headers["request-id"] ?? null } });
      const said = text === undefined ? made : { ...made, body: Buffer.from(text) };
      return withHeaders(
        { ...said, headers: { "request-id": answer.headers["request-id"], ...said.headers } },
        headers,
      );
    }
    case "come_back_later": {
      const { status = 429, seconds = 1, date_in_seconds: date, header } = fault;
      const value = header ?? (date === undefined ? seconds : new Date(Date.now() + date * 1000).toUTCString());
      const error = { code: status === 429 ? "rate_limited" : "temporarily_unavailable", message: "Come back later." };
      return json(
        status,
        { error: { ...error, param: null, retryable: true, docs_url: null, request_id: answer.headers["request-id"] } },
        { "retry-after": value, "request-id": answer.headers["request-id"] },
      );
    }
    case "expired_link":
      return json(404, {
        error: { code: "not_found", message: "This link has run out.", param: null, retryable: false, docs_url: null },
      });
    case "web_page": {
      const { text = "<!doctype html><title>Sign in</title><h1>Sign in to the network</h1>" } = fault;
      return { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: Buffer.from(text) };
    }
    case "redirect":
      return { status: fault.status ?? 302, headers: { location: fault.to ?? "/" }, body: Buffer.alloc(0) };
    case "broken_json": {
      const body =
        fault.text === undefined ? answer.body.subarray(0, answer.body.length >> 1) : Buffer.from(fault.text);
      return withHeaders({ ...answer, body }, { "content-length": null });
    }
    case "change_answer": {
      let { body } = answer;
      if (fault.set) {
        const value = JSON.parse(body.toString());
        for (const [path, to] of Object.entries(fault.set)) put(value, path, to);
        body = Buffer.from(JSON.stringify(value));
      }
      return withHeaders({ ...answer, body }, fault.headers);
    }
    case "only_a_part": {
      const { from_byte: from = 1 } = fault;
      if (answer.status !== 200) return answer;
      const headers = { "content-range": `bytes ${from}-${answer.body.length - 1}/${answer.body.length}` };
      return withHeaders(
        { ...answer, status: 206, body: answer.body.subarray(from) },
        { ...headers, "content-length": null },
      );
    }
    case "pack": {
      if (answer.status !== 200 || !answer.body.length) return answer;
      let body = gzipSync(answer.body);
      if (fault.damaged) {
        const other = Buffer.from(answer.body);
        other[other.length >> 1] ^= 1;
        // The last eight bytes are a sum of what was packed, and its size: here those of the right file.
        body = Buffer.concat([gzipSync(other).subarray(0, -8), body.subarray(-8)]);
      }
      return withHeaders({ ...answer, body }, { "content-encoding": "gzip", "content-length": null });
    }
    case "other_bytes": {
      const body = Buffer.from(answer.body);
      const at = fault.at ?? body.length >> 1;
      if (at < body.length) body[at] ^= 1;
      return { ...answer, body };
    }
    default:
      return answer;
  }
};
