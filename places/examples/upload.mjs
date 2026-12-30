// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node upload.mjs <a compiled example that exports POST and sends on the file of a visitor>
// Sends it a file as a browser does, and wants the id of the job that it started.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { POST } = await import(pathToFileURL(process.argv[2]).href);
const file = readFileSync("film.mov");
const call = { method: "POST", headers: { "content-length": String(file.length) }, body: file };
const answer = await POST(new Request("http://127.0.0.1/upload", call));
const said = await answer.text();
if (!answer.ok || !JSON.parse(said).id) throw new Error(`the example answers ${answer.status} ${said}`);
process.exit(0);
