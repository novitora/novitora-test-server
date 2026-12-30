// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/wait.mjs http://127.0.0.1:<port>
// Ends as soon as the test server answers there, or with 1 after 25 seconds.
const address = process.argv[2] ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(address))
  throw new Error(`"${address}" is no complete address of this machine`);
for (const end = Date.now() + 25_000; ; await new Promise((next) => setTimeout(next, 100))) {
  try {
    const { ok, status } = await fetch(`${address}/v1/tools`);
    if (ok) break;
    throw new Error(`it answers ${status}`);
  } catch (error) {
    if (Date.now() > end) throw error;
  }
}
