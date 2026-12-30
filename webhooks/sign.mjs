// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Signs a made-up event as the API does, and finds the messages of messages.json. A message without a time gets the one of
// this computer's clock and is signed when the test starts.
import { createHash, createHmac, createPrivateKey, createPublicKey, sign as signWith } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILE = join(import.meta.dirname, "messages.json");
/** Made from a sentence, so there is nothing secret in it. */
const pair = (sentence) =>
  createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      createHash("sha256").update(sentence).digest(),
    ]),
    format: "der",
    type: "pkcs8",
  });
export const OURS = pair("the webhooks of the suite, nothing secret");
export const publicKeyOf = (key) =>
  `whpk_${createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64")}`;

/** `secrets` gives a signature with each of them, `endpoint` one with the key pair for this webhook. */
export const signMessage = ({ id, time, body, secrets = [], endpoint, key = OURS }) => {
  const text = `${id}.${time}.${body}`;
  return [
    ...secrets.map(
      (secret) =>
        `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
          .update(text)
          .digest("base64")}`,
    ),
    ...(endpoint
      ? [`v2a,${signWith(null, createHash("sha256").update(`${endpoint}.${text}`).digest(), key).toString("base64")}`]
      : []),
  ].join(" ");
};

/** The message as a program gets it: body, headers, what the customer gives, and the time it is. */
export const messageFor = (id) => {
  const message = JSON.parse(readFileSync(FILE, "utf8")).messages.find((one) => one.id === id);
  if (!message) throw new Error(`There is no message "${id}" in webhooks/messages.json.`);
  if (message.now !== null) return message;
  const { age_seconds: age = 0, ...rest } = message;
  const time = String(Math.floor(Date.now() / 1000) - age);
  const headers = {
    "webhook-id": message.event_id,
    "webhook-timestamp": time,
    "webhook-signature": signMessage({
      id: message.event_id,
      time,
      body: message.body,
      secrets: [message.with.secret].flat(),
    }),
  };
  return { ...rest, headers };
};
