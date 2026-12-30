// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// A customer's test in Jest with its made-up browser.
const { readFileSync, writeFileSync } = require("node:fs");
// The environment has the Blob of Node.js, but the File and the crypto of jsdom, which do not go together with it.
globalThis.File = require("node:buffer").File;
Object.defineProperty(globalThis, "crypto", { value: require("node:crypto").webcrypto });
const sdk = require("@novitora/sdk");
const { takeThrough } = require("./steps.cjs");

test("a scenario", async () => {
  const { given, answer } = JSON.parse(readFileSync(process.env.PLACES_SCENARIO, "utf8"));
  writeFileSync(answer, JSON.stringify(await takeThrough(sdk, given)));
}, 60_000);
