// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Tries one version of the test server as a stranger would: somebody who knows only the two READMEs.
//
//   node stranger/test-server.mjs test-server <exact version> --from <npm|folder>
//     [--folder <path>]   the packed files, with --from folder: before they are published, or broken on purpose
//     [--expect <file>]   JSON with `files`, name to checksum: the packed files have to be exactly these
//     [--wait <seconds>]  how long the registries may take until they hand the version out. 0 when left out
//
// It installs the packages for Node.js and Python in empty folders, with the lines from their READMEs, and runs every example
// of both, unchanged. `--from npm` takes each package from where people get it: npm, PyPI and, when a container is among the
// expected files, ghcr.io. The container is held against its checksum here. It is started by examples/run.sh, because there
// is no Docker in an empty room. It needs no key: the server is made for tests without one. Node.js 24 or later with npm, and
// a Python with venv.
//
// The last line of the output is JSON, as in try.mjs, and so is the exit code: 0 it works, 1 it does not, 2 nothing can be said
// about the package. `step` is the first thing that went wrong: signed, install, version, node_examples, python_examples.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { parseArgs } from "node:util";

const NODE = "@novitora/test-server";
const PYTHON = "novitora-test-server";
const IMAGE = "novitora/novitora-test-server";
const MINUTES = 5;

class Fault extends Error {
  constructor(step, message) {
    super(message);
    this.step = step;
  }
}
/** Something else is in the way, so nothing can be said about the package. */
class NoFault extends Error {}

const { values: given, positionals } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(["from", "folder", "expect", "wait"].map((name) => [name, { type: "string" }])),
});
const [kind, version] = positionals;
if (
  positionals.length !== 2 ||
  kind !== "test-server" ||
  !/^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(version) ||
  !["npm", "folder"].includes(given.from) ||
  (given.from === "folder") !== Boolean(given.folder)
) {
  console.error("usage: node stranger/test-server.mjs test-server <exact version> --from <npm|folder> …");
  process.exit(2);
}
/** Python writes 1.0.0-rc.1 as 1.0.0rc1. */
const pythonVersion = version.replace("-rc.", "rc");

const root = realpathSync(mkdtempSync(join(tmpdir(), "stranger-")));
const packed = join(root, "packed");
const forNode = join(root, "node");
const forPython = join(root, "python");
for (const folder of [packed, forNode, forPython]) mkdirSync(folder);

/** Nothing of this machine's settings, and no key: a stranger has none. */
const plain = {
  PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
  LANG: "C.UTF-8",
  HOME: root,
  TMPDIR: root,
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
  npm_config_min_release_age: "0",
  PIP_CONFIG_FILE: "/dev/null",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  PIP_NO_CACHE_DIR: "1",
};
const run = (command, args, cwd) =>
  new Promise((done) => {
    const child = spawn(command, args, { cwd, env: plain, stdio: ["ignore", "pipe", "pipe"] });
    let all = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (all += part));
    const timer = setTimeout(() => {
      all += `\nError: it was still running after ${MINUTES} minutes`;
      child.kill("SIGKILL");
    }, MINUTES * 60_000);
    child.on("error", (error) => done({ code: 127, all: `${command}: ${error.message}` }));
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 124, all });
    });
  });

/** An empty room has npm beside its Node.js, and no command of that name. */
const npmCli = () => {
  const node = dirname(realpathSync(process.execPath));
  const found = [join(node, "node_modules"), join(node, "../lib/node_modules")]
    .map((folder) => join(folder, "npm/bin/npm-cli.js"))
    .find(existsSync);
  if (!found) throw new NoFault("this Node.js has no npm beside it");
  return found;
};

/** The one line of an error that says what happened. */
const firstError = (text) => {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const telling =
    lines.find((line) => /^(E\s+)?[\w.]*(Error|Exception)\b.*:/.test(line)) ??
    lines.find((line) => /^npm error (?!code\b)/.test(line)) ??
    lines.find((line) => /error|not found|cannot/i.test(line)) ??
    lines.at(-1) ??
    "it ended without a word";
  return telling.replaceAll(root, "…").slice(0, 300);
};

const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));
/** The bytes at an address. A 404 is an answer: this version is not there, or not yet. */
const fetched = async (url, headers = {}) => {
  for (let tries = 1; ; tries++) {
    try {
      const answer = await fetch(url, {
        signal: AbortSignal.timeout(60_000),
        headers: { "cache-control": "no-cache", ...headers },
      });
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
      return Buffer.from(await answer.arrayBuffer());
    } catch (error) {
      if (tries === 3)
        throw new NoFault(`${new URL(url).host} can't be reached: ${error.cause?.code ?? error.message}`);
      await pause(2 * tries);
    }
  }
};

/** Name to bytes of what people get, or null while one place does not hand it out. */
const fromTheRegistries = async (hasContainer) => {
  const files = {};
  const atNpm = await fetched(`https://registry.npmjs.org/${NODE.replace("/", "%2f")}/${version}`);
  if (!atNpm) return null;
  files[`${NODE.slice(1).replace("/", "-")}-${version}.tgz`] = await fetched(JSON.parse(atNpm).dist.tarball);
  const atPypi = await fetched(`https://pypi.org/pypi/${PYTHON}/${pythonVersion}/json`);
  if (!atPypi) return null;
  for (const { filename, url } of JSON.parse(atPypi).urls) files[filename] = await fetched(url);
  if (hasContainer) {
    const pass = await fetched(`https://ghcr.io/token?service=ghcr.io&scope=repository:${IMAGE}:pull`);
    files[`${IMAGE.split("/")[1]}-${version}.image.json`] = await fetched(
      `https://ghcr.io/v2/${IMAGE}/manifests/${version}`,
      {
        authorization: `Bearer ${JSON.parse(pass ?? "{}").token}`,
        accept: "application/vnd.oci.image.index.v1+json",
      },
    );
  }
  return Object.values(files).every(Boolean) ? files : null;
};

/** Written the way each place states it: npm in one form, PyPI and containers in another. */
const sha = (name, bytes) =>
  name.endsWith(".tgz")
    ? `sha512-${createHash("sha512").update(bytes).digest("base64")}`
    : `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Every example of a README in one language, each as a file of its own. */
const takeOut = (readme, language, folder, name) => {
  const blocks = [...readme.matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\``, "gm"))];
  if (blocks.length === 0) throw new Fault("install", `the README has no example in ${language}`);
  for (const [number, [, code]] of blocks.entries()) writeFileSync(join(folder, name(number)), code);
  return blocks.length;
};
const mustSay = (readme, line) => {
  if (!readme.includes(line)) throw new Fault("install", `the README does not say "${line}" any more`);
};

/** Installs once more when it failed. A registry that stumbles is no fault of the package. */
const install = async (command, args, cwd) => {
  let done = await run(command, args, cwd);
  if (done.code !== 0) {
    await fetched("https://registry.npmjs.org/novitora");
    await fetched("https://pypi.org/simple/novitora/");
    await pause(3);
    done = await run(command, args, cwd);
  }
  if (done.code === 0) return;
  if (
    /\b(E5\d\d|E429|ENOTFOUND|EAI_AGAIN|ECONN\w+|ENOSPC|EACCES)\b|(ConnectTimeout|ReadTimeout|NewConnection|NameResolution)Error|No space left/.test(
      done.all,
    )
  )
    throw new NoFault(`nothing could be installed here: ${firstError(done.all)}`);
  throw new Fault("install", firstError(done.all));
};

const say = (text) => console.log(text.replaceAll(root, "…"));
const began = Date.now();
let waited = 0;
const answer = {
  package: kind,
  version,
  source: given.from,
  files: {},
  outcome: "ok",
  step: null,
  reason: null,
  error: null,
  started_at: new Date(began).toISOString(),
};
try {
  const expected = given.expect ? (JSON.parse(readFileSync(given.expect, "utf8")).files ?? {}) : null;
  if (given.from === "folder") {
    for (const name of readdirSync(given.folder).filter((one) => /\.(tgz|whl|image\.json)$/.test(one)))
      cpSync(join(given.folder, name), join(packed, name));
  } else {
    const hasContainer = Object.keys(expected ?? {}).some((name) => name.endsWith(".image.json"));
    const end = began + Number(given.wait ?? 0) * 1000;
    let files = await fromTheRegistries(hasContainer);
    while (!files && Date.now() < end) {
      await pause(10);
      files = await fromTheRegistries(hasContainer);
    }
    if (!files) throw new NoFault(`not every place hands out ${version} yet`);
    waited = Math.round((Date.now() - began) / 1000);
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(packed, name), bytes);
  }
  const names = readdirSync(packed).sort();
  answer.files = Object.fromEntries(names.map((name) => [name, sha(name, readFileSync(join(packed, name)))]));
  say(`${kind} ${version}, from ${given.from}: ${names.join(", ")}`);
  if (expected) {
    const other = [...new Set([...Object.keys(expected), ...names])].find(
      (name) => expected[name] !== answer.files[name],
    );
    if (other || names.length === 0) throw new Fault("signed", `${other} is not the file that was signed`);
    say("signed: the packed files are the ones that were signed");
  }
  const tarball = names.find((name) => name.endsWith(".tgz"));
  const wheel = names.find((name) => name.endsWith(".whl"));
  if (!tarball || !wheel) throw new NoFault("there is not one packed file for Node.js and one for Python");

  // What was just compared is what gets installed, also when it came from a registry.
  writeFileSync(join(forNode, "package.json"), '{ "name": "me", "private": true, "type": "module" }');
  await install(process.execPath, [npmCli(), "install", "--save-dev", "@novitora/sdk", join(packed, tarball)], forNode);
  const installed = join(forNode, "node_modules", NODE);
  const readme = readFileSync(join(installed, "README.md"), "utf8");
  mustSay(readme, `npm install --save-dev ${NODE}`);
  const saidByNode = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).version;
  if (saidByNode !== version) throw new Fault("version", `the package for Node.js says that it is ${saidByNode}`);
  const inNode = takeOut(readme, "js", forNode, (number) => `example-${number}.test.js`);
  const nodeDone = await run("node", ["--test"], forNode);
  if (nodeDone.code !== 0) throw new Fault("node_examples", firstError(nodeDone.all));
  if (!(Number(/^\S* ?pass (\d+)$/m.exec(nodeDone.all)?.[1]) >= inNode))
    throw new Fault("node_examples", "fewer tests ran than the README has examples");
  say(`node_examples: all ${inNode} of the README work`);

  if ((await run("python3", ["-m", "venv", "venv"], forPython)).code !== 0)
    throw new NoFault("this Python makes no environment");
  const python = join(forPython, "venv/bin/python");
  await install(python, ["-m", "pip", "install", "-q", "pytest", "novitora", join(packed, wheel)], forPython);
  const about = await run(
    python,
    [
      "-c",
      `import importlib.metadata as m; d = m.distribution("${PYTHON}"); print(d.version); print(d.metadata.get_payload() or d.metadata["Description"])`,
    ],
    forPython,
  );
  if (about.code !== 0) throw new Fault("install", firstError(about.all));
  const [saidByPython, ...text] = about.all.split("\n");
  if (saidByPython !== pythonVersion)
    throw new Fault("version", `the package for Python says that it is ${saidByPython}`);
  mustSay(text.join("\n"), `pip install ${PYTHON}`);
  const inPython = takeOut(text.join("\n"), "python", forPython, (number) => `test_example_${number}.py`);
  const pythonDone = await run(python, ["-m", "pytest", "-q", "--ignore=venv"], forPython);
  if (pythonDone.code !== 0) throw new Fault("python_examples", firstError(pythonDone.all));
  if (!(Number(/^(\d+) passed/m.exec(pythonDone.all)?.[1]) >= inPython))
    throw new Fault("python_examples", "fewer tests ran than the README has examples");
  say(`python_examples: all ${inPython} of the README work`);
} catch (error) {
  if (error instanceof Fault) Object.assign(answer, { outcome: "failed", step: error.step, error: error.message });
  else
    Object.assign(answer, {
      outcome: "no_fault",
      reason: "setup",
      error: error instanceof NoFault ? error.message : `the try itself broke: ${error.message.replaceAll(root, "…")}`,
    });
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
answer.waited = waited;
answer.took = Math.round((Date.now() - began) / 1000) - waited;
console.log(JSON.stringify(answer));
process.exitCode = { ok: 0, failed: 1, no_fault: 2 }[answer.outcome];
