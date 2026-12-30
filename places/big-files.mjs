// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/big-files.mjs <folder made by packages.mjs> [--only node|python]
// Sends files from the disk that are just over 20 MB (from there on a file goes in parts), 1 GB, and a little over 4 GB,
// and compares every part that arrived with the disk. The result, up to 100 MB of it, breaks off in the middle and has
// to be saved whole. A file over 4 GB has to be refused in words that name its size, before a byte of it is sent. Each client
// gets half a gigabyte of memory: one that reads a file into it ends there.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { contentAt, MB } from "./big-files/content.mjs";
import { each, fail, flags, HERE, isGreen, isKnown, openRoom, places } from "./lib.mjs";

const { rest, options } = flags(process.argv.slice(2), ["only"]);
if (options.only && !["node", "python"].includes(options.only)) fail("--only takes node or python");
const packages = resolve(rest[0] ?? fail("name the folder made by packages.mjs"));
// This much through one disk can stop a machine with ZFS, and why is not known. So it never touches such a disk. It runs
// in a virtual machine or on GitHub's machines, and has no flag against this.
const ZFS = 0x2fc12fc1;
if (process.platform === "linux" && [tmpdir(), packages].some((one) => statfsSync(one).type === ZFS))
  fail(
    "big files are never tried on ZFS, where they can stop the whole machine. Run it in a virtual machine or on GitHub",
  );
const work = mkdtempSync(join(tmpdir(), "places-big-"));
const SIZES = { "20 MB and a bit": 20 * MB + 10, "1 GB": 1024 * MB, "4 GB and a bit": 4096 * MB + 10 };
const TOO_BIG = 1024 * MB;

const fileOf = (size) => join(work, `${size}.bin`);
for (const size of Object.values(SIZES)) {
  const file = openSync(fileOf(size), "w");
  // Of the one that must not be sent only the two ends matter: whoever sends "a little of it" sends the end.
  if (size > TOO_BIG) {
    writeSync(file, contentAt(0, 4096), 0, 4096, 0);
    writeSync(file, Buffer.alloc(10, 7), 0, 10, size - 10);
  } else
    for (let at = 0; at < size; at += MB)
      writeSync(file, contentAt(at, Math.min(MB, size - at)), 0, Math.min(MB, size - at), at);
  closeSync(file);
}
const hashOf = async (file, start, bytes) => {
  const hash = createHash("sha256");
  if (bytes)
    for await (const chunk of createReadStream(file, { start, end: start + bytes - 1, highWaterMark: 4 * MB }))
      hash.update(chunk);
  return hash.digest("hex");
};
const known = new Map();
const onDisk = (file, start, bytes) => {
  const name = `${file} ${start} ${bytes}`;
  if (!known.has(name)) known.set(name, hashOf(file, start, bytes));
  return known.get(name);
};

const here = process.platform !== "linux";
const pythonOf = (version) =>
  here ? execFileSync("uv", ["python", "find", "--no-project", version], { encoding: "utf8" }).trim() : "python";
const node = join(packages, "node");
const { node: hasNode, python } = JSON.parse(readFileSync(join(packages, "installed.json"), "utf8"));
const want = (kind) => !options.only || options.only === kind;
if (want("node") && !hasNode) fail("node is not installed");
if (want("python") && !python) fail("python is not installed");
const script = join(HERE, "big-files/send.mjs");
const clients = [
  ...(want("node")
    ? [
        ...Object.entries(places.images.node).map(([version, image]) => ({
          name: `Node.js ${version}`,
          kind: "node",
          image,
          start: ["node", script, node],
        })),
        { name: "Bun", kind: "node", image: places.images.bun, start: ["bun", script, node] },
        { name: "Deno", kind: "node", image: places.images.deno, start: ["deno", "run", "-A", script, node] },
      ]
    : []),
  ...(want("python")
    ? [...new Set([python.pythons[0], python.pythons.at(-1)])].map((version) => ({
        name: `Python ${version}`,
        kind: "python",
        image: places.images.python[version],
        // Looked for only when it is its turn: outside Linux most of these are not tried.
        get start() {
          return [pythonOf(version), join(HERE, "big-files/send.py")];
        },
        env: { PYTHONPATH: join(packages, "python", `${version}-newest`) },
      }))
    : []),
]
  // On macOS and Windows one of each is enough: the one that is installed there.
  .filter(({ name }, i, all) => !here || name === "Node.js 26" || (name.startsWith("Python") && i === all.length - 1));

const check = async (size, said, { parts, ranges }) => {
  const file = fileOf(size);
  if (size > TOO_BIG) {
    if (parts.length)
      return `it should have been refused, and ${JSON.stringify(parts.map(({ sha256, ...one }) => one))} arrived`;
    if (!said.error) return `it should have been refused, and ended with ${JSON.stringify(said)}`;
    return said.error.includes(String(size)) || /1 GB|too (large|big|many)/i.test(said.error)
      ? ""
      : `the refusal doesn't say that the file is too big: ${said.error}`;
  }
  if (said.status !== "succeeded" || said.error) return JSON.stringify(said);
  if (parts.some(({ inside }) => inside)) return `it came inside the start, ${parts[0].inside} bytes`;
  // The same part may come twice after a break, but each has to be there, and right.
  let next = 0;
  for (const { offset, bytes, sha256 } of parts.sort((a, b) => a.offset - b.offset)) {
    if (sha256 !== (await onDisk(file, offset, bytes))) return `the part at ${offset} is not what the disk has there`;
    if (offset > next) return `nothing arrived between ${next} and ${offset}`;
    next = Math.max(next, offset + bytes);
  }
  if (next !== size) return `${next} of ${size} bytes arrived, and it said "${said.status}"`;
  const made = Math.min(size, 100 * MB);
  if (statSync(said.saved).size !== made)
    return `the result was saved with ${statSync(said.saved).size} of ${made} bytes`;
  if ((await hashOf(said.saved, 0, made)) !== (await onDisk(file, 0, made)))
    return "the saved result is not what was sent";
  return ranges.length > 1 && ranges.at(-1) > 0 ? "" : `the download did not go on where it stopped: ${ranges}`;
};

const server = { command: ["node", join(HERE, "big-files/server.mjs")], folder: HERE };
const wrong = [];
try {
  // Two at a time: each moves a gigabyte. Outside Linux there is one room.
  await each(clients, here ? 1 : 2, async ({ name, kind, image, start, env }) => {
    const label = `big files in ${name}`;
    let isRed = false;
    const room = await openRoom({ folders: [packages, work], server });
    try {
      for (const [what, size] of Object.entries(SIZES)) {
        const out = join(work, `${name.replaceAll(" ", "-")}-${size}`);
        mkdirSync(out);
        const began = Date.now();
        const {
          code,
          out: said,
          err,
        } = await room.run(image, [...start, room.address, fileOf(size), out], {
          env,
          write: [work],
          memory: "512m",
          seconds: 55,
        });
        const arrived = JSON.parse(
          (
            await room.run(places.images.node["26"], [
              "node",
              "-e",
              `fetch("${room.address}/_arrived").then(async (one) => { console.log(await one.text()); await fetch("${room.address}/_reset"); })`,
            ])
          ).out,
        );
        let problem;
        try {
          problem = await check(size, JSON.parse(said.trim().split("\n").at(-1)), arrived);
        } catch (error) {
          problem = `ended with ${code}${code === 137 ? " (out of memory)" : ""}: ${said}${err || error.message}`;
        }
        const known = problem && isKnown(label, kind);
        if (problem) isRed = true;
        if (problem && !known) wrong.push(name);
        console.log(
          `${known ? "known " : problem ? "FAILED" : "ok    "} big file: ${name}, ${what}, ${((Date.now() - began) / 1000).toFixed(1)} s${problem ? `\n${problem.trim().slice(0, 1200)}` : ""}`,
        );
        rmSync(out, { recursive: true, force: true });
      }
      if (!isRed) isGreen(label);
    } finally {
      await room.close();
    }
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (wrong.length || !clients.length) fail(`${wrong.length} of ${clients.length * 3} big files went wrong`);
console.log(`big files: ${clients.length * 3} tried, nothing new is wrong`);
