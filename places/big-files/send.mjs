// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node|bun|deno run -A send.mjs <folder of the installed library> <address> <file> <folder for the result>
// Sends one file from the disk, waits, saves the result, and prints how that ended as one line of JSON.

import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const [library, baseURL, file, out] = process.argv.slice(2);
const { fromPath, Novitora, save } = await import(
  pathToFileURL(join(library, "node_modules/@novitora/sdk/dist/esm/node.js")).href
);
const said = {};
try {
  const novitora = new Novitora({ apiKey: "nvt_live_eu_demo", baseURL });
  const job = await novitora.run("convert", { file: fromPath(file), to: "pdf" });
  said.status = job.status;
  said.saved = await save(novitora.download(job), `${out}/`);
} catch (error) {
  said.error = `${error?.name}: ${error?.message}`;
}
console.log(JSON.stringify(said));
