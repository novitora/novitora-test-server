// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Does test-server.mjs see a broken version? Breaks copies of packed files on purpose and wants each one named.
//
//   node stranger/prove-test-server.mjs <folder> <version>    the folder is what scripts/release/in-container.sh made
//
// About ten seconds, all at the same time. It needs what test-server.mjs needs, and `tar`.
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [from, version] = process.argv.slice(2);
if (!version) {
  console.error("usage: node stranger/prove-test-server.mjs <folder> <version>");
  process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), "prove-"));
const TRY = join(import.meta.dirname, "test-server.mjs");

/** Changes one file in the package for Node.js. Without a change the file is left out. */
const inTheTarball = (path, change) => (folder) => {
  const file = join(
    folder,
    readdirSync(folder).find((name) => name.endsWith(".tgz")),
  );
  const work = `${folder}-tgz`;
  mkdirSync(work);
  execFileSync("tar", ["-xzf", file, "-C", work]);
  const one = join(work, "package", path);
  if (change) {
    const text = readFileSync(one, "utf8");
    if (change(text) === text) throw new Error(`the break of ${path} changes nothing any more`);
    writeFileSync(one, change(text));
  } else rmSync(one);
  execFileSync("tar", ["-czf", file, "-C", work, "package"]);
};
const REPACK = `import sys, zipfile
path, name, old, new = sys.argv[1:]
with zipfile.ZipFile(path) as wheel:
    files = {one.filename: wheel.read(one) for one in wheel.infolist()}
[found] = [one for one in files if one.endswith(name)]
if old:
    assert old.encode() in files[found]
    files[found] = files[found].replace(old.encode(), new.encode())
else:
    del files[found]
with zipfile.ZipFile(path, "w") as wheel:
    for one, data in files.items():
        wheel.writestr(one, data)
`;
/** The same for the package for Python. pip does not hold the files against the checksums in the package. */
const inTheWheel =
  (path, old = "", other = "") =>
  (folder) => {
    const file = join(
      folder,
      readdirSync(folder).find((name) => name.endsWith(".whl")),
    );
    execFileSync("python3", ["-c", REPACK, file, path, old, other]);
  };

const BREAKS = {
  "nothing is broken": [null, null],
  "another file than the signed one": [
    "signed",
    (folder) => {
      const all = readdirSync(folder).filter((name) => /\.(tgz|whl|image\.json)$/.test(name));
      const files = Object.fromEntries(all.map((name) => [name, "sha256:0"]));
      writeFileSync(`${folder}.json`, JSON.stringify({ files }));
    },
  ],
  "the server is missing for Node.js": ["node_examples", inTheTarball("server/main.mjs")],
  "the answer that should get lost arrives": [
    "node_examples",
    inTheTarball("server/send.mjs", (text) => text.replace('case "drop_answer":', 'case "nothing":')),
  ],
  "the package for Node.js has another number": [
    "version",
    inTheTarball("package.json", (text) => text.replace(`"version": "${version}"`, '"version": "9.9.9"')),
  ],
  "the README for Node.js installs something else": [
    "install",
    inTheTarball("README.md", (text) =>
      text.replaceAll("npm install --save-dev @novitora/test-server", "npm install x"),
    ),
  ],
  "the server is missing for Python": ["python_examples", inTheWheel("server/main.mjs")],
  "the README for Python installs something else": [
    "install",
    inTheWheel(".dist-info/METADATA", "pip install novitora-test-server", "pip install x"),
  ],
};

let wrong = 0;
await Promise.all(
  Object.entries(BREAKS).map(async ([name, [step, spoil]], number) => {
    const folder = join(root, String(number));
    cpSync(resolve(from), folder, { recursive: true });
    spoil?.(folder);
    const args = [TRY, "test-server", version, "--from", "folder", "--folder", folder];
    if (step === "signed") args.push("--expect", `${folder}.json`);
    const said = await new Promise((done) => execFile(process.execPath, args, (_, out) => done(out)));
    const answer = JSON.parse(said.trim().split("\n").at(-1) || "{}");
    const isRight = answer.step === step && answer.outcome === (step ? "failed" : "ok");
    if (!isRight) wrong++;
    console.log(`${isRight ? "right" : "WRONG"}  ${name}: ${answer.step ?? answer.outcome}, ${answer.error ?? "fine"}`);
  }),
);
rmSync(root, { recursive: true, force: true });
console.log(wrong ? `${wrong} not named as they should be` : `all ${Object.keys(BREAKS).length} are right`);
process.exitCode = wrong ? 1 : 0;
