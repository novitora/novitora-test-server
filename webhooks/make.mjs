#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/** Writes messages.json anew: node webhooks/make.mjs. The result is the same each time. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OURS, publicKeyOf, signMessage } from "./sign.mjs";

const secretOf = (text) => `whsec_${Buffer.from(text.padEnd(24, "-")).toString("base64")}`;
const SECRET = secretOf("the secret of the suite");
const OLD = secretOf("the secret before it");
const OTHER = secretOf("the secret of another one");
const ENDPOINT = "wh_ofTheSuite0000000";
const NOW = 1_798_000_000;
const YEAR = 365 * 86_400;
const event = (type, more = {}) =>
  JSON.stringify({
    id: "evt_suite0000000000001",
    type,
    timestamp: "2026-12-22T16:26:40Z",
    data: { id: "job_suite0000000000001", tool: "convert", status: "succeeded", ...more },
  });
const RIGHT = event("job.succeeded");

/** What makes each message different from the right one. */
const message = (id, why, expect, how = {}) => {
  const {
    age = 0,
    body = RIGHT,
    sent = body,
    secrets = [SECRET],
    endpoint,
    key,
    given = { secret: SECRET },
    change,
    ...more
  } = how;
  const time = String(NOW - age);
  const event_id = "evt_suite0000000000001";
  const headers = {
    "webhook-id": event_id,
    "webhook-timestamp": time,
    "webhook-signature": signMessage({ id: event_id, time, body, secrets, endpoint, key }),
  };
  change?.(headers);
  return { id, why, body: sent, headers, with: given, now: NOW, expect, ...more };
};
const byPublicKey = {
  secrets: [],
  endpoint: ENDPOINT,
  given: { public_keys: [publicKeyOf(OURS)], endpoint_id: ENDPOINT },
};
/** Signed when the test starts, so it has no headers here. */
const live = (id, why, expect, age_seconds, how = {}) => ({
  id,
  why,
  event_id: "evt_suite0000000000001",
  age_seconds,
  body: RIGHT,
  with: { secret: SECRET, ...how },
  now: null,
  expect,
});

const messages = [
  message("right", "An ordinary message.", "accepted"),
  message("300-seconds-old", "The oldest that is still taken.", "accepted", { age: 300 }),
  message("301-seconds-old", "One second too old.", "refused", { age: 301 }),
  message("from-last-year", "Somebody kept a real message and sends it again.", "refused", { age: YEAR }),
  message("301-seconds-ahead", "A time that has not come yet.", "refused", { age: -301 }),
  message("changed-on-the-way", "The body is not what was signed.", "refused", {
    sent: RIGHT.replace("succeeded", "succeeded "),
  }),
  message("time-changed-on-the-way", "An old message with a new time on it.", "refused", {
    age: YEAR,
    change: (headers) => {
      headers["webhook-timestamp"] = String(NOW);
    },
  }),
  message("id-changed-on-the-way", "With another id the same event would count as a new one.", "refused", {
    change: (headers) => {
      headers["webhook-id"] = "evt_suite0000000000002";
    },
  }),
  message("wrong-secret", "Signed by somebody else.", "refused", { secrets: [OTHER] }),
  message("old-and-new-secret", "While a secret is changed, both sign.", "accepted", { secrets: [OLD, SECRET] }),
  message("only-the-old-secret", "The old secret is over.", "refused", { secrets: [OLD] }),
  message("two-secrets-given", "The customer knows the new secret and the one before it.", "accepted", {
    secrets: [OLD],
    given: { secret: [SECRET, OLD] },
  }),
  message("public-key", "Signed with our key pair. The customer has nothing secret.", "accepted", byPublicKey),
  message("public-key-changed-on-the-way", "The body is not what was signed.", "refused", {
    ...byPublicKey,
    sent: RIGHT.replace("convert", "Convert"),
  }),
  message("for-another-customer", "A real message of ours, but for the webhook of somebody else.", "refused", {
    ...byPublicKey,
    endpoint: "wh_ofSomebodyElse000",
  }),
  message("no-signature", "A message without any signature.", "refused", {
    change: (headers) => {
      delete headers["webhook-signature"];
    },
  }),
  message("empty-signature-of-a-kind", "A signature that is no signature.", "refused", {
    change: (headers) => {
      headers["webhook-signature"] = "v1, v1,%%% v9,AAAA";
    },
  }),
  message(
    "unknown-signature-beside-it",
    "A kind of signature that does not exist yet stands before the right one.",
    "accepted",
    {
      change: (headers) => {
        headers["webhook-signature"] = `v9,AAAA ${headers["webhook-signature"]}`;
      },
    },
  ),
  message("unknown-kind", "A type of event that the package has never heard of.", "accepted", {
    body: event("job.paused"),
  }),
  message("unknown-fields", "An event with fields that did not exist yet.", "accepted", {
    body: event("job.succeeded", { mood: "good", parts: [{ deep: [1, null] }] }),
  }),
  message("letters-of-every-kind", "The bytes are signed, not the letters.", "accepted", {
    body: event("job.succeeded", { name: "Größe – 契約書 🧾.pdf" }),
  }),
  message("sent-twice", "The same event can come twice: both are real, and both have the same id.", "accepted", {
    times: 2,
  }),
  message("tolerance-that-is-no-number", "A slip in the setup must not switch the check of the age off.", "refused", {
    age: YEAR,
    given: { secret: SECRET, tolerance: "NaN" },
  }),
  message("tolerance-without-end", "Nor must this one.", "refused", {
    age: YEAR,
    given: { secret: SECRET, tolerance: "Infinity" },
  }),
  live("by-the-real-clock", "Signed now, and compared with the clock of this computer.", "accepted", 0),
  live("too-old-by-the-real-clock", "Ten minutes old by the clock of this computer.", "refused", 600),
  message("without-an-id-in-its-body", "The id that counts is the signed one, in the header.", "accepted", {
    body: JSON.stringify({ ...JSON.parse(RIGHT), id: undefined }),
  }),
];
writeFileSync(join(import.meta.dirname, "messages.json"), `${JSON.stringify({ messages }, null, 2)}\n`);
console.log(`${messages.length} messages`);
