// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Mistakes in one word, for whoever tests a program and not a client: the next job fails, an answer gets lost, a webhook
// comes twice. Each of these is one more `do` at POST /_faults, beside the ones in faults.mjs:
//
//   { "do": "fail_job", "tool": "convert", "code": "password_required" }     the next job ends like this
//   { "do": "slow_job", "tool": "convert", "seconds": 20 }                   the next job takes so long, in real seconds
//   { "do": "lose_answer", "tool": "convert" }                               the next start works, its answer gets lost
//   { "do": "limit", "seconds": 1 }                                          the next call hears "come back later"
//   { "do": "webhook_late", "seconds": 5 }                                   the next event comes so much later
//   { "do": "webhook_twice" }                                                the next event comes twice
//   { "do": "webhook_order" }                                                the next two events change places
//
// `times` says for how many, 1 when it is left out and 0 for always. The same word again stands in line behind the first.
import { spec, tools } from "./catalogue.mjs";
import { Fail, near, RETRY, STATUS_OF } from "./errors.mjs";

const TAKES = {
  fail_job: ["tool", "code", "at"],
  slow_job: ["tool", "seconds"],
  lose_answer: ["tool"],
  limit: ["seconds"],
  webhook_late: ["seconds"],
  webhook_twice: [],
  webhook_order: [],
};
export const WORDS = Object.keys(TAKES);
/** What the API says before it makes a job: with these there is none. */
const KNOWN_BEFORE = ["insufficient_credits", "spending_cap_reached", "pass_used_up"];

let plans = [];
/** How many of these still wait. */
export const waiting = () => plans.filter((plan) => plan.left > 0).length;
export const keptPlans = () => plans.length;
/** All of them, or those that came after the first `kept`. */
export const forgetPlans = (kept = 0) => {
  plans = plans.slice(0, kept);
};

/** The API's own words for each code, from its specification: an example where there is one, otherwise the description. */
const { ErrorDetail } = spec.components.schemas;
const told = new Map(
  [...ErrorDetail.properties.code.description.matchAll(/^- `([a-z_]+)`: (.*) \(retryable: (yes|no)/gm)].map(
    ([, code, message, again]) => [code, { code, message, param: null, retryable: again === "yes" }],
  ),
);
for (const example of ErrorDetail.examples ?? []) told.set(example.code, example);
const errorFor = (code) => ({
  code,
  message: code,
  param: null,
  retryable: RETRY.has(code),
  ...told.get(code),
  docs_url: `https://novitora.com/docs/api/errors/${code}`,
  request_id: null,
});

const wrong = (text) => {
  throw new Fail("invalid_request", text);
};
const seconds = (value, otherwise) => {
  const given = value ?? otherwise;
  if (typeof given !== "number" || !(given >= 0 && given <= 86_400)) wrong('"seconds" is a number from 0 to 86400.');
  return given;
};
/** Behind the ones of the same kind that still wait. */
const inLine = (faults, call) =>
  1 +
  faults
    .filter((fault) => fault.call === call && Number.isFinite(fault.last_call))
    .reduce((most, fault) => Math.max(most, fault.last_call - fault.count), 0);

/** Takes one word. Gives back a fault for faults.mjs, or null when it is kept here. */
export const readWord = (given, faults) => {
  const { do: word, times = 1, tool, code, at } = given;
  const known = ["do", "times", ...TAKES[word]];
  for (const key of Object.keys(given))
    if (!known.includes(key)) wrong(`"${word}" takes no "${key}". It takes: ${known.join(", ")}.`);
  if (!Number.isInteger(times) || times < 0) wrong('"times" counts from 0, which means always.');
  if (TAKES[word].includes("tool") && !Object.hasOwn(tools, tool))
    wrong(
      `There is no tool ${JSON.stringify(tool ?? null)}.${near(String(tool), Object.keys(tools)) || ` There are: ${Object.keys(tools).join(", ")}.`}`,
    );
  if (word === "lose_answer") {
    const call = `POST /v1/tools/${tool}`;
    return { call, nth: inLine(faults, call), times, do: "drop_answer" };
  }
  if (word === "limit")
    return {
      call: "any",
      nth: inLine(faults, "any"),
      times,
      do: "come_back_later",
      seconds: seconds(given.seconds, 1),
    };
  const plan = { word, tool, left: times || Number.POSITIVE_INFINITY };
  if (word === "fail_job") {
    const can = tools[tool].error_codes;
    if (!can.includes(code))
      wrong(`A job of ${tool} never fails with ${JSON.stringify(code ?? null)}. It can fail with: ${can.join(", ")}.`);
    if (at !== undefined && !["start", "job"].includes(at)) wrong('"at" is "start" or "job".');
    if (at === "start" && !STATUS_OF[code]) wrong(`"${code}" only ever comes from a job, never from its start.`);
    plan.error = errorFor(code);
    plan.isAtStart = (at ?? (KNOWN_BEFORE.includes(code) ? "start" : "job")) === "start";
  }
  if (word === "slow_job") plan.seconds = seconds(given.seconds, 10);
  if (word === "webhook_late") plan.seconds = seconds(given.seconds, 5);
  if (word === "webhook_order") plan.left *= 2; // two events that change places are one mistake
  plans.push(plan);
  return null;
};

const take = (fits) => {
  const plan = plans.find((one) => one.left > 0 && fits(one));
  if (plan) plan.left--;
  return plan ?? null;
};

/** Throws when not even the next start of this tool is to work. */
export const refuseOnPurpose = (tool) => {
  const fail = take((one) => one.isAtStart && one.tool === tool);
  if (fail) throw new Fail(fail.error.code, fail.error.message, fail.error.param);
};
/** What was planned for the next job of this tool. */
export const planFor = (tool) => {
  const slow = take((one) => one.word === "slow_job" && one.tool === tool);
  const fail = take((one) => one.word === "fail_job" && !one.isAtStart && one.tool === tool);
  return { ms: slow ? slow.seconds * 1000 : null, error: fail ? { ...fail.error } : null };
};
/** What was planned for the next event, or null. */
export const planForEvent = () => {
  const plan = take(({ word }) => word.startsWith("webhook_"));
  if (!plan) return null;
  plan.isFirst = !plan.isFirst;
  return { word: plan.word, ms: (plan.seconds ?? 0) * 1000, isFirst: plan.isFirst };
};
