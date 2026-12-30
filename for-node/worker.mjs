// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The server in a thread of its own. So a program that is busy, or whose clock a test has stopped, doesn't hold it up, and
// several of them can run side by side.
import { workerData } from "node:worker_threads";
import { DEMO_SECRET } from "./server/accounts.mjs";
import { control, listen } from "./server/main.mjs";
import { FOR_PROGRAMS } from "./server/ways.mjs";

const { port, done, options } = workerData;

const answer = (value) => {
  port.postMessage(value);
  Atomics.store(done, 0, 1);
  Atomics.notify(done, 0);
};

try {
  const started = await listen({ ...FOR_PROGRAMS, ...options });
  port.on("message", ({ method, path, body }) => {
    try {
      answer({ value: control(method, path, Buffer.from(JSON.stringify(body ?? null))) });
    } catch (error) {
      answer({ error: error.message });
    }
  });
  port.postMessage({ value: { port: started.port, webhookSecret: DEMO_SECRET } });
} catch (error) {
  port.postMessage({ error: error.message });
}
