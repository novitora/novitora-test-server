// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The suite never talks to the real API: half an address, or a network that can be reached, ends it before it begins.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { wholeAddress } from "../suite/guard.mjs";
import { CLIENTS, inside, linkInside } from "../suite/one.mjs";

const ROOT = join(import.meta.dirname, "..");
const WRONG = [
  "",
  "http://127.0.0.1",
  "http://127.0.0.1:",
  "http://127.0.0.1:0",
  "http://127.0.0.1:8080/",
  "http://127.0.0.1:8080@api.novitora.com",
  "http://127.0.0.1.novitora.com:8080",
  "http://localhost:8080",
  "https://127.0.0.1:8080",
  "127.0.0.1:8080",
  "https://api.novitora.com",
  "api.novitora.com",
];

test("only a whole address of this machine is taken", () => {
  assert.equal(wholeAddress("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  for (const address of [...WRONG, "http://127.0.0.1:65536", undefined, null])
    assert.throws(() => wholeAddress(address), /whole address/, String(address));
});

for (const [client, { runtime, args }] of Object.entries(CLIENTS))
  test(`the driver of ${client} refuses every other address before it loads a package`, () => {
    for (const address of WRONG) {
      const { status, stdout, stderr } = spawnSync(runtime, [join(ROOT, args[0]), ...args.slice(1)], {
        input: `${JSON.stringify({ base_url: address, api_key: "nvt_live_eu_demo", run: { do: ["account"] } })}\n`,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NOVITORA_PACKAGES: ROOT },
        encoding: "utf8",
      });
      assert.equal(status, 2, `${address}: ${stderr}`);
      assert.equal(stdout, "");
      assert.match(stderr, /whole address/);
    }
  });

/** Behind a whole address, or beside it, a scenario could still name another one. */
const BESIDE = [
  { client: { base_url_ends: "@api.novitora.com" } },
  { client: { base_url_ends: ".novitora.com" } },
  { client: { base_url_ends: "0" } },
];
for (const [client, { runtime, args }] of Object.entries(CLIENTS))
  test(`the driver of ${client} takes no other address from a scenario`, () => {
    for (const one of BESIDE) {
      const { status, stdout, stderr } = spawnSync(runtime, [join(ROOT, args[0]), ...args.slice(1)], {
        input: JSON.stringify({ base_url: "http://127.0.0.1:8080", api_key: "nvt_live_eu_demo", run: {}, ...one }),
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NOVITORA_PACKAGES: ROOT },
        encoding: "utf8",
      });
      assert.equal(status, 2, stderr);
      assert.equal(stdout, "");
      assert.match(stderr, /whole address/);
    }
  });

test("no scenario gives the Action an address or a key", () => {
  const folder = mkdtempSync(join(tmpdir(), "action-"));
  writeFileSync(join(folder, "action.yml"), "inputs:\n  api-key:\n    required: true\noutputs:\n");
  for (const name of ["base-url", "Base-Url", "API-KEY"]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, "drivers", "action.mjs")], {
      input: JSON.stringify({
        base_url: "http://127.0.0.1:8080",
        run: { inputs: { [name]: "https://api.novitora.com" } },
      }),
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NOVITORA_PACKAGES: folder },
      encoding: "utf8",
    });
    assert.equal(status, 2, stderr);
    assert.equal(stdout, "");
    assert.match(stderr, /gives .* itself/);
  }
  rmSync(folder, { recursive: true });
});

const isConnected = Object.values(networkInterfaces()).some((all) => all.some(({ internal }) => !internal));
for (const program of ["run.mjs", "breaks.mjs", "show.mjs", "options.mjs"])
  test(`${program} refuses to run where something else can be reached`, { skip: !isConnected }, () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, "suite", program)], {
      encoding: "utf8",
    });
    assert.notEqual(status, 0);
    assert.equal(stdout, "");
    assert.match(stderr, /does not run (where|while)/);
  });

test("no path of a scenario leads out of its folder", () => {
  const work = resolve("/some/where/work");
  assert.equal(inside(work, "in/a.docx"), join(work, "in", "a.docx"));
  for (const path of ["..", ".", "", "../work-of-another", "in/../../home", "/etc", "in/../.."])
    assert.throws(() => inside(work, path), /leads out/, path);
});

test("a link of a scenario leads to nothing outside its folder", () => {
  const work = resolve(tmpdir(), "work");
  assert.equal(linkInside(work, "in/link", "../out"), join(work, "in", "link"));
  assert.equal(linkInside(work, "in/link", ".."), join(work, "in", "link"));
  for (const to of ["../..", "../../work-of-others", "../../etc", resolve("/etc")])
    assert.throws(() => linkInside(work, "in/link", to), /leads out/, to);
});
