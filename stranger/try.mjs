// Tries one published package as a stranger would: somebody who knows only its README and has never heard of this code.
//
//   node stranger/try.mjs <node|cli|python|action> <exact version> --from <npm|pypi|github|folder>
//     [--folder <path>]     the packed files, with --from folder: before they are published, or broken on purpose
//     [--expect <file>]     JSON with `files`, name to checksum: the packed files have to be exactly these
//     [--runtime <program>] which node, bun, deno or python runs the package. Otherwise this Node.js, or the usual Python
//     [--wait <seconds>]    how long a registry may take until it hands the version out. 0 when left out
//     [--json <file>]       where the answer goes too. It is always the last line of the output
//
// It needs a free test key in NOVITORA_API_KEY, Node.js 22 or later with npm, `tar`, and for the Python package a Python.
// It works in an empty folder of its own, which it deletes. Two jobs at the real API, and up to five more when something fails.
//
// Exit code 0: it works. 1: it does not, and `error` is what a customer would have seen. 2: nothing can be said about the
// package, because the API, the limit of the test key or this machine is in the way (`reason`: api, limit, setup).
// `step` is the first thing that went wrong:
//   install       the line from the README                 signed        the packed files are not the expected ones
//   first_call    a call that starts no job                compare       other files were installed than were packed
//   whole_job     the first example of the README, as is   lost_answer   the answer to a start got lost: one job, paid once?
//   webhook       a signed message, and one changed        cut_download  a download broke off: is the saved file whole?
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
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
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { startProxy } from "./proxy.mjs";

const API = "https://api.novitora.com";
const HERE = import.meta.dirname;
const WINDOWS = process.platform === "win32";
const NAMES = {
  node: "@novitora/sdk",
  cli: "novitora",
  python: "novitora",
  action: "novitora/novitora-convert-action",
};
const PLACES = { node: "npm", cli: "npm", python: "pypi", action: "github" };

/** The package is at fault. `step` says where. */
class Fault extends Error {
  constructor(step, message) {
    super(message);
    this.step = step;
  }
}
/** Something else is in the way, so nothing can be said about the package. */
class NoFault extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

const { values: given, positionals } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(
    ["from", "folder", "expect", "runtime", "wait", "json"].map((name) => [name, { type: "string" }]),
  ),
});
const [kind, version] = positionals;
const isGood =
  positionals.length === 2 &&
  NAMES[kind] &&
  /^\d[\w.+-]*$/.test(version) &&
  [PLACES[kind], "folder"].includes(given.from) &&
  (given.from === "folder") === Boolean(given.folder);
if (!isGood) {
  console.error(
    "usage: node stranger/try.mjs <node|cli|python|action> <exact version> --from <npm|pypi|github|folder> …",
  );
  console.error("The first lines of the file say the rest.");
  process.exit(2);
}

const key = process.env.NOVITORA_API_KEY ?? "";
const began = Date.now();
const say = (text) => console.log(clean(text));
/** Nothing that leaves this program holds the key, or a link that opens a file. */
function clean(text) {
  const hidden = key ? String(text).replaceAll(key, "***") : String(text);
  return hidden.replace(/nvt_(live|test)_\w+/g, "***").replace(/(https?:\/\/[^\s?"'<>]+)\?[^\s"'<>]*/g, "$1?…");
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "stranger-")));
const home = join(root, "home");
const packed = join(root, "packed");
const place = join(root, "place");
for (const folder of [home, packed, place]) mkdirSync(folder);

// The programs that a stranger has, and nothing of this machine's settings: no token, no registry, no waiting time.
const runtime = given.runtime ?? (kind === "python" ? (WINDOWS ? "python" : "python3") : process.execPath);
const KEPT = [
  "LANG",
  "SystemRoot",
  "SYSTEMROOT",
  "WINDIR",
  "ComSpec",
  "COMSPEC",
  "PATHEXT",
  "SystemDrive",
  "ProgramFiles",
  "ProgramData",
];
const path = [
  ...(kind !== "python" && runtime.includes(sep) ? [dirname(resolve(runtime))] : []),
  dirname(process.execPath),
  process.env.PATH ?? process.env.Path ?? "",
].join(delimiter);
const plain = {
  ...Object.fromEntries(KEPT.filter((name) => process.env[name]).map((name) => [name, process.env[name]])),
  PATH: path,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "AppData"),
  LOCALAPPDATA: join(home, "AppData"),
  TMPDIR: root,
  TEMP: root,
  TMP: root,
  npm_config_userconfig: join(home, "npmrc"),
  npm_config_globalconfig: join(home, "npmrc-global"),
  npm_config_cache: join(home, "npm-cache"),
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  // npm can hold new versions back for some days. A stranger's machine may, this one must not.
  npm_config_min_release_age: "0",
  PIP_CONFIG_FILE: WINDOWS ? "nul" : "/dev/null",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  PIP_NO_CACHE_DIR: "1",
  PYTHONUTF8: "1",
};

/** Runs a program to its end, three minutes at most. Gives its exit code and all it wrote. */
const run = (command, args, { cwd = place, env = {}, minutes = 3 } = {}) =>
  new Promise((done) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...plain, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let all = "";
    child.stdout.on("data", (part) => {
      out += part;
      all += part;
    });
    child.stderr.on("data", (part) => {
      all += part;
    });
    let hung = false;
    const timer = setTimeout(() => {
      hung = true;
      child.kill("SIGKILL");
    }, minutes * 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ code: 127, out, all: `${command}: ${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done(
        hung
          ? { code: 124, out, all: `${all}\nError: it was still running after ${minutes} minutes` }
          : { code, out, all },
      );
    });
  });

/** The one line of an error that says what happened, as a customer would read it first. */
const firstError = (text) => {
  const lines = clean(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const telling =
    lines.findLast((line) => /^[\w.]*(Error|Exception|Exit)\b.*:/.test(line)) ??
    lines.find((line) => /^npm error (?!code\b)/.test(line)) ??
    lines.find((line) => /^(error|novitora:|::error)/i.test(line)) ??
    lines.find((line) => /error|not found|cannot/i.test(line)) ??
    lines.at(-1) ??
    "it ended without a word";
  return telling.replaceAll(root, "…").slice(0, 300);
};

const npmCli = () => {
  const node = dirname(realpathSync(process.execPath));
  const places = [join(node, "node_modules/npm/bin/npm-cli.js"), join(node, "../lib/node_modules/npm/bin/npm-cli.js")];
  const found = places.find((one) => existsSync(one));
  if (!found) throw new NoFault("setup", "this Node.js has no npm beside it");
  return found;
};
const npm = (args, options) => run(process.execPath, [npmCli(), ...args], options);

/** Something failed while a package was installed. Was it the registry, the line to it or this machine? */
const checkRegistry = async ({ all }) => {
  const npmFailed =
    /^npm (error|ERR!) code (E5\d\d|E429|ENOTFOUND|EAI_AGAIN|ECONN\w+|ENETUNREACH|EHOSTUNREACH|EPIPE|EPROTO|\w*TIMEDOUT|\w*TIMEOUT|\w*CERT\w*|\w*SIGNATURE|ENOSPC|EACCES|EPERM)$/m;
  const pipFailed =
    /(NewConnectionError|ConnectTimeoutError|ReadTimeoutError|NameResolutionError|ProtocolError|SSLError|ProxyError|HTTP error (5\d\d|429)|too many (5\d\d|429) error|No space left|Permission denied)/;
  if (npmFailed.test(all) || (kind === "python" && pipFailed.test(all)))
    throw new NoFault("setup", `nothing could be installed here: ${firstError(all)}`);
  // pip does not say that the registry answered with an error, only that it found no version.
  await fetched(kind === "python" ? "https://pypi.org/simple/novitora/" : "https://registry.npmjs.org/novitora");
};

/** When a step fails, `check` asks whether the fault lies elsewhere, and throws when it does. If not, the step runs once more: an API or
 * a registry that stumbled for a second is well again, and a broken package fails again. */
const twice = async (name, work, isGood, check) => {
  let done = await timed(name, work);
  if (isGood(done)) return done;
  await check(done);
  say(`${name}: failed, and nobody else is to blame. Once more`);
  done = await timed(name, work);
  if (!isGood(done)) await check(done);
  return done;
};

/** A file that every one of our packages has. Without it the package is broken. */
const partOf = (folder, name) => {
  const file = join(folder, name);
  if (!existsSync(file)) throw new Fault("install", `${name} is missing in the package`);
  return readFileSync(file);
};

/** Written the way the registry states it: PyPI in one form, npm in another. */
const sha = (bytes) =>
  kind === "python"
    ? `sha256:${createHash("sha256").update(bytes).digest("hex")}`
    : `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

/** Fetches a file or JSON of a registry. A 404 is an answer: this version is not there, or not yet. */
const fetched = async (url) => {
  for (let tries = 1; ; tries++) {
    try {
      const answer = await fetch(url, {
        signal: AbortSignal.timeout(60_000),
        headers: { "cache-control": "no-cache" },
      });
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
      return Buffer.from(await answer.arrayBuffer());
    } catch (error) {
      if (tries === 3)
        throw new NoFault("setup", `${new URL(url).host} can't be reached: ${error.cause?.code ?? error.message}`);
      await pause(2 * tries);
    }
  }
};

/** Where the registry keeps the packed files of this version: name to address. Null while it does not hand it out. */
const addresses = async () => {
  if (kind === "action") {
    return { [`v${version}.tar.gz`]: `https://codeload.github.com/${NAMES.action}/tar.gz/refs/tags/v${version}` };
  }
  if (kind === "python") {
    const page = await fetched(`https://pypi.org/pypi/${NAMES.python}/${version}/json`);
    return page && Object.fromEntries(JSON.parse(page).urls.map(({ filename, url }) => [filename, url]));
  }
  const page = await fetched(`https://registry.npmjs.org/${NAMES[kind].replace("/", "%2f")}/${version}`);
  const url = page && JSON.parse(page).dist.tarball;
  // Named as `npm pack` names it, because that is the file that was signed. The registry leaves the scope out.
  return url && { [`${NAMES[kind].replace("@", "").replace("/", "-")}-${version}.tgz`]: url };
};

/** Puts the packed files into `packed` and gives their checksums. */
let waited = 0;
const collect = async () => {
  if (given.from === "folder") {
    const wanted = kind === "python" ? /\.(whl|tar\.gz)$/ : /\.(tgz|tar\.gz)$/;
    for (const name of readdirSync(given.folder).filter((one) => wanted.test(one)))
      cpSync(join(given.folder, name), join(packed, name));
  } else {
    for (const end = Date.now() + Number(given.wait ?? 0) * 1000; ; await pause(10)) {
      const list = await addresses();
      const files = [];
      for (const [name, url] of Object.entries(list ?? {})) files.push([name, await fetched(url)]);
      if (files.length > 0 && files.every(([, bytes]) => bytes)) {
        for (const [name, bytes] of files) writeFileSync(join(packed, name), bytes);
        waited = Math.round((Date.now() - began) / 1000);
        break;
      }
      if (Date.now() >= end) throw new NoFault("setup", `${given.from} does not hand out ${NAMES[kind]} ${version}`);
    }
  }
  const names = readdirSync(packed).sort();
  if (names.length === 0) throw new NoFault("setup", `no packed file in ${given.folder}`);
  // GitHub packs a tag anew for everybody who asks, so its archive has no checksum that stays. The files in it do.
  if (kind !== "action") return Object.fromEntries(names.map((name) => [name, sha(readFileSync(join(packed, name)))]));
  await unpack(join(packed, names[0]), join(root, "unpacked"));
  return Object.fromEntries(
    ["action.yml", "dist/index.mjs"].map((name) => [name, sha(partOf(join(root, "unpacked"), name))]),
  );
};

const unpack = async (archive, folder) => {
  mkdirSync(folder, { recursive: true });
  const { code, all } = await run(
    "tar",
    ["-xzf", relative(folder, archive).split(sep).join("/"), "--strip-components=1"],
    { cwd: folder },
  );
  if (code !== 0) throw new Fault("install", `the packed file can't be opened: ${firstError(all)}`);
};

const everyFile = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)));

/** What was installed is what was packed, file by file. */
const compareFolders = (ours, installed) => {
  const names = everyFile(ours);
  const there = new Set(everyFile(installed).filter((name) => !name.startsWith(`node_modules${sep}`)));
  for (const name of names) {
    if (!there.delete(name)) throw new Fault("compare", `${name} is in the package and was not installed`);
    if (!readFileSync(join(ours, name)).equals(readFileSync(join(installed, name))))
      throw new Fault("compare", `${name} was installed with other content`);
  }
  if (there.size > 0) throw new Fault("compare", `${[...there][0]} was installed and is not in the package`);
};

/** The first block of code below a heading of a README. */
const example = (readme, heading, language) => {
  const below = readme.split(new RegExp(`^## ${heading}\\s*$`, "m"))[1]?.split(/^## /m)[0] ?? "";
  const code = below.match(new RegExp(`^\`\`\`(?:${language})\\s*\\n([\\s\\S]*?)^\`\`\``, "m"))?.[1];
  if (!code) throw new Fault("whole_job", `the README has no example below "${heading}"`);
  return code;
};

const isPdf = (file) => existsSync(file) && readFileSync(file).subarray(0, 5).toString() === "%PDF-";

// ---- What is special in each package ----

const invoice = join(HERE, "invoice.docx");
const only = (ending) => {
  const name = readdirSync(packed).find((one) => one.endsWith(ending));
  if (!name) throw new NoFault("setup", `no ${ending} file among the packed ones`);
  return join(packed, name);
};
/** What stands behind `npm install`: the version from the registry, or the packed file. */
const npmSpec = () => (given.from === "folder" ? only(".tgz") : `${NAMES[kind]}@${version}`);

const WEBHOOK_JS = `import { readFileSync } from "node:fs";
import { verifyWebhook, WebhookVerificationError } from "@novitora/sdk";
const { secret, headers, good, changed } = JSON.parse(readFileSync("webhook.json", "utf8"));
const event = await verifyWebhook(good, headers, { secret });
if (event.type !== "job.succeeded") throw new Error("the event came out wrong");
const refused = await verifyWebhook(changed, headers, { secret }).then(() => false, (error) => error instanceof WebhookVerificationError);
if (!refused) throw new Error("a changed message passed as a real one");
`;
const WEBHOOK_PY = `import json
from novitora import WebhookVerificationError, verify_webhook
given = json.load(open("webhook.json", encoding="utf-8"))
event = verify_webhook(given["good"], given["headers"], secret=given["secret"])
assert event["type"] == "job.succeeded", "the event came out wrong"
try:
    verify_webhook(given["changed"], given["headers"], secret=given["secret"])
except WebhookVerificationError:
    pass
else:
    raise SystemExit("Error: a changed message passed as a real one")
`;
const CALL_JS = `import { Novitora } from "@novitora/sdk/node";
await new Novitora().account.get();
`;
const CALL_PY = `from novitora import Novitora
Novitora().account.get()
`;

/** Runs a JavaScript file with the runtime that was asked for. */
const script = (file, args, options) => {
  const name = basename(runtime).replace(/\.exe$/i, "");
  const before = name === "deno" ? ["run", "-A", "--node-modules-dir=manual"] : name === "bun" ? ["run"] : [];
  return run(runtime, [...before, file, ...args], options);
};

const KINDS = {
  node: {
    async install() {
      writeFileSync(join(place, "package.json"), '{ "name": "me", "private": true, "type": "module" }');
      const done = await npm(["install", npmSpec()]);
      const folder = join(place, "node_modules/@novitora/sdk");
      return { done, folder, readme: () => partOf(folder, "README.md").toString(), line: `npm install ${NAMES.node}` };
    },
    prepare(readme) {
      cpSync(invoice, join(place, "invoice.docx"));
      writeFileSync(join(place, "first.js"), example(readme, "Start", "ts|js"));
      writeFileSync(join(place, "call.js"), CALL_JS);
      writeFileSync(join(place, "webhook.js"), WEBHOOK_JS);
    },
    call: (env) => script("call.js", [], { env }),
    first: (env) => script("first.js", [], { env }),
    webhook: () => script("webhook.js", []),
    result: () => join(place, "invoice.pdf"),
    runtime: () => run(runtime, ["--version"]),
  },
  cli: {
    async install() {
      const prefix = join(root, "global");
      mkdirSync(prefix, { recursive: true });
      const done = await npm(["install", "--global", "--prefix", prefix, npmSpec()]);
      const folder = join(prefix, WINDOWS ? "" : "lib", "node_modules/novitora");
      return {
        done,
        folder,
        readme: () => partOf(folder, "README.md").toString(),
        line: "npm install --global novitora",
      };
    },
    prepare(readme, folder) {
      cpSync(invoice, join(place, "report.docx"));
      // Signing in with a browser comes first there. A machine has its key in NOVITORA_API_KEY instead, as the README says.
      const line = example(readme, "Start", "sh").match(/^npx novitora (convert .+)$/m)?.[1];
      if (!line) throw new Fault("whole_job", "the README has no line that starts with npx novitora convert");
      // `--again`: the same file with the same options is the same job for 24 hours, and this key takes only our samples.
      this.args = [...line.split(" "), "--again"];
      const command = JSON.parse(partOf(folder, "package.json")).bin?.novitora;
      if (!command) throw new Fault("install", "the package brings no command called novitora");
      partOf(folder, command);
      this.program = join(folder, command);
    },
    call: (env) => script(KINDS.cli.program, ["tools", "convert"], { env }),
    first: (env) =>
      env.NOVITORA_BASE_URL
        ? script(KINDS.cli.program, KINDS.cli.args, { env })
        : npm(["exec", "--yes", "--package", npmSpec(), "--", "novitora", ...KINDS.cli.args], { env }),
    result: () => join(place, "report.pdf"),
    runtime: () => run(runtime, ["--version"]),
  },
  python: {
    async install() {
      const venv = join(root, "venv");
      const made = await run(runtime, ["-m", "venv", venv]);
      if (made.code !== 0) throw new NoFault("setup", `this Python makes no environment: ${firstError(made.all)}`);
      this.python = join(venv, WINDOWS ? "Scripts/python.exe" : "bin/python");
      const done = await run(this.python, [
        "-m",
        "pip",
        "install",
        given.from === "folder" ? only(".whl") : `novitora==${version}`,
      ]);
      const asked = await run(this.python, [
        "-c",
        'import json, importlib.metadata as m; d = m.distribution("novitora"); print(json.dumps({"readme": d.metadata.get_payload() or d.metadata["Description"], "folder": str(d.locate_file("")), "version": d.version}))',
      ]);
      if (done.code === 0 && asked.code !== 0) throw new Fault("install", firstError(asked.all));
      const facts = asked.code === 0 ? JSON.parse(asked.out) : {};
      return {
        done,
        folder: facts.folder,
        version: facts.version,
        readme: () => facts.readme ?? "",
        line: "pip install novitora",
      };
    },
    prepare(readme) {
      cpSync(invoice, join(place, "invoice.docx"));
      writeFileSync(join(place, "first.py"), example(readme, "Start", "python"));
      writeFileSync(join(place, "call.py"), CALL_PY);
      writeFileSync(join(place, "webhook.py"), WEBHOOK_PY);
    },
    call: (env) => run(KINDS.python.python, ["call.py"], { env }),
    first: (env) => run(KINDS.python.python, ["first.py"], { env }),
    webhook: () => run(KINDS.python.python, ["webhook.py"]),
    result: () => join(place, "invoice.pdf"),
    runtime: () => run(KINDS.python.python ?? runtime, ["--version"]),
  },
  action: {
    // GitHub's runner does no more than this: it unpacks the tag and starts one file with the inputs in its environment.
    async install() {
      const folder = join(root, "unpacked");
      // What GitHub starts, and with which Node.js. Its own refusal of anything else shows only in a workflow.
      const runs =
        partOf(folder, "action.yml")
          .toString()
          .split(/^runs:/m)[1] ?? "";
      const [using, main] = ["using", "main"].map(
        (name) => runs.match(new RegExp(`^ +${name}: *["']?([^"'\\s]+)`, "m"))?.[1],
      );
      if (!["node20", "node24"].includes(using) || main !== "dist/index.mjs")
        throw new Fault(
          "install",
          `action.yml starts ${main ?? "no file"} with ${using ?? "nothing"}, not dist/index.mjs with a Node.js of GitHub's`,
        );
      return {
        done: { code: 0, all: "" },
        folder,
        readme: () => partOf(folder, "README.md").toString(),
        line: `uses: ${NAMES.action}@v${version.split(".")[0]}`,
      };
    },
    prepare(readme, folder) {
      mkdirSync(join(place, "docs"));
      cpSync(invoice, join(place, "docs/invoice.docx"));
      this.file = join(folder, "dist/index.mjs");
      const lines = example(readme, "Usage", "yaml").split("\n");
      const input = (name) =>
        lines
          .find((line) => line.trim().startsWith(`${name}:`))
          ?.split(`${name}:`)[1]
          .trim();
      const defaults = Object.fromEntries(
        [
          ...readFileSync(join(folder, "action.yml"), "utf8").matchAll(
            /^ {2}([\w-]+):\n(?: {4}.*\n)*? {4}default: "?([^"\n]*)"?$/gm,
          ),
        ].map(([, name, text]) => [name, text]),
      );
      this.inputs = { ...defaults, files: input("files"), to: input("to"), again: "true" };
      if (!this.inputs.files || !this.inputs.to)
        throw new Fault("whole_job", "the README's first example names no files or no format");
    },
    first({ NOVITORA_API_KEY, NOVITORA_BASE_URL }) {
      const inputs = {
        ...KINDS.action.inputs,
        "api-key": NOVITORA_API_KEY,
        ...(NOVITORA_BASE_URL ? { "base-url": NOVITORA_BASE_URL } : {}),
      };
      const env = Object.fromEntries(
        Object.entries(inputs).map(([name, text]) => [`INPUT_${name.toUpperCase()}`, text]),
      );
      return script(KINDS.action.file, [], {
        env: { ...env, GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: place, GITHUB_ACTION_REF: `v${version}` },
      });
    },
    result: () => join(place, "novitora-output/invoice.pdf"),
    runtime: () => run(runtime, ["--version"]),
  },
};
// ---- The try ----

const seconds = {};
const timed = async (name, work) => {
  const start = Date.now();
  const done = await work();
  seconds[name] = Math.round((Date.now() - start) / 100) / 10;
  return done;
};

const ask = (path, options = {}) =>
  fetch(`${API}${path}`, {
    signal: AbortSignal.timeout(120_000),
    ...options,
    headers: { authorization: `Bearer ${key}`, ...options.headers },
  });

/** Is the API there, and does it take our key? Asked without any package. */
const checkApi = async () => {
  let answer;
  for (let tries = 1; !answer; tries++) {
    answer = await ask("/v1/account").catch((error) => {
      if (tries === 3) throw new NoFault("api", `the API can't be reached: ${error.cause?.code ?? error.message}`);
    });
    if (!answer || answer.status >= 500) await pause(2);
    if (answer?.status >= 500 && tries < 3) answer = undefined;
  }
  if (answer.status >= 500) throw new NoFault("api", `the API answers ${answer.status}`);
  if (answer.status !== 200) throw new NoFault("setup", `the API does not take the test key: ${answer.status}`);
};

/** The README's example did not work. Would the same job work without our package? If not, it is not the package. */
const checkSameJob = async (all) => {
  if (/unpaid_limit_reached/.test(all)) throw new NoFault("limit", "the test key has used up its free jobs of today");
  const form = new FormData();
  form.set("file", new Blob([readFileSync(invoice)]), "invoice.docx");
  form.set("to", "pdf");
  const started = await ask("/v1/tools/convert", {
    method: "POST",
    body: form,
    headers: { "idempotency-key": randomUUID() },
  }).catch(() => null);
  const job = await started?.json().catch(() => null);
  if (started?.status === 429) throw new NoFault("limit", "the test key has used up its jobs");
  for (const end = Date.now() + 120_000; job?.id && Date.now() < end; await pause(2)) {
    const now = await ask(`/v1/jobs/${job.id}`)
      .then((answer) => answer.json())
      .catch(() => ({}));
    if (now.status === "succeeded") {
      const file = now.download_url ? fetch(now.download_url) : ask(`/v1/jobs/${job.id}/content`);
      const bytes = await file.then((got) => (got.ok ? got.arrayBuffer() : null)).catch(() => null);
      if (bytes && Buffer.from(bytes).subarray(0, 5).toString() === "%PDF-") return;
      break;
    }
    if (["failed", "canceled"].includes(now.status)) break;
  }
  throw new NoFault("api", "the API does not finish this job without our package either");
};

const answer = {
  package: kind,
  version,
  source: given.from,
  files: {},
  system: process.platform,
  runtime: null,
  outcome: "ok",
  step: null,
  reason: null,
  error: null,
  seconds,
  started_at: new Date(began).toISOString(),
};
try {
  if (!key.startsWith("nvt_test_")) throw new NoFault("setup", "NOVITORA_API_KEY has to be a free test key");
  await checkApi();
  answer.files = await collect();
  say(`${NAMES[kind]} ${version}, from ${given.from}: ${Object.keys(answer.files).join(", ")}`);
  if (given.expect) {
    const wanted = JSON.parse(readFileSync(given.expect, "utf8")).files ?? {};
    const all = new Set([...Object.keys(wanted), ...Object.keys(answer.files)]);
    const other = [...all].find((name) => wanted[name] !== answer.files[name]);
    if (other || all.size === 0) throw new Fault("signed", `${other} is not the file that was signed`);
    say("signed: the packed files are the ones that were signed");
  }

  const it = KINDS[kind];
  const {
    done,
    folder,
    version: found,
    readme,
    line,
  } = await twice(
    "install",
    () => it.install(),
    (one) => one.done.code === 0,
    (one) => checkRegistry(one.done),
  );
  const about = await it.runtime();
  if (about.code !== 0) throw new NoFault("setup", `${runtime} does not start here`);
  answer.runtime =
    about.out
      .trim()
      .split("\n")[0]
      .replace(/^v/, "node ")
      .replace(/^(?=\d)/, "bun ")
      .toLowerCase() || null;
  if (done.code !== 0) throw new Fault("install", firstError(done.all));
  const now = found ?? (kind === "action" ? version : JSON.parse(partOf(folder, "package.json")).version);
  if (now !== version) throw new Fault("install", `it says that it is ${now}`);
  const text = readme();
  if (!text.includes(line)) throw new Fault("install", `the README does not say "${line}" any more`);
  say(`install: ${line} works, ${seconds.install} s`);

  if (kind === "python") {
    const check = join(HERE, "compare.py");
    const compared = await run(it.python, ["-I", check, only(".whl"), folder]);
    if (compared.code !== 0) throw new Fault("compare", firstError(compared.all));
  } else if (kind !== "action") {
    const ours = join(root, "ours");
    await unpack(only(".tgz"), ours);
    compareFolders(ours, folder);
  }
  if (kind !== "action") say("compare: the installed files are the packed ones");

  it.prepare(text, folder);
  const env = { NOVITORA_API_KEY: key };
  if (it.call) {
    const called = await twice(
      "first_call",
      () => it.call(env),
      (one) => one.code === 0,
      checkApi,
    );
    if (called.code !== 0) throw new Fault("first_call", firstError(called.all));
    say(`first_call: ${seconds.first_call} s`);
  }

  const isWhole = (one) => one.code === 0 && isPdf(it.result());
  const fromNothing = () => {
    // Half a file of the attempt before must not pass for the result of this one.
    rmSync(it.result(), { force: true });
    return it.first(env);
  };
  const first = await twice("whole_job", fromNothing, isWhole, async (one) => {
    // npx fetches the package once more.
    if (kind === "cli" && one.code !== 0) await checkRegistry(one);
    await checkSameJob(one.all);
  });
  if (!isWhole(first))
    throw new Fault(
      "whole_job",
      first.code === 0 ? "the example ended well, and there is no PDF" : firstError(first.all),
    );
  say(`whole_job: the first example of the README made a PDF, ${seconds.whole_job} s`);

  if (it.webhook) {
    const secret = randomBytes(24);
    const id = `evt_${randomBytes(8).toString("hex")}`;
    const at = Math.floor(Date.now() / 1000);
    const good = JSON.stringify({
      id,
      type: "job.succeeded",
      created_at: new Date(at * 1000).toISOString(),
      data: { id: "job_example", status: "succeeded" },
    });
    const signature = createHmac("sha256", secret).update(`${id}.${at}.${good}`).digest("base64");
    const headers = { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${signature}` };
    writeFileSync(
      join(place, "webhook.json"),
      JSON.stringify({
        secret: `whsec_${secret.toString("base64")}`,
        headers,
        good,
        changed: good.replace("job_example", "job_another"),
      }),
    );
    const checked = await it.webhook();
    if (checked.code !== 0) throw new Fault("webhook", firstError(checked.all));
    say("webhook: a signed message passes, a changed one does not");
  }

  const onABadDay = async () => {
    rmSync(it.result(), { force: true });
    const proxy = await startProxy();
    const bad = await it.first({ ...env, NOVITORA_BASE_URL: proxy.address });
    await proxy.stop();
    return { bad, seen: proxy.seen };
  };
  // A job paid twice and a broken file that passes for a whole one are the package's own doing. Those need no second look.
  const { bad, seen } = await twice(
    "bad_day",
    onABadDay,
    (one) => one.bad.code === 0 || one.seen.jobs.size > 1,
    async (one) => {
      if (one.seen.trouble) throw new NoFault("api", one.seen.trouble);
      await checkSameJob(one.bad.all);
    },
  );
  const saved = existsSync(it.result()) ? readFileSync(it.result()) : null;
  const fault = (() => {
    if (seen.starts === 0) return new Fault("lost_answer", `no start came through: ${firstError(bad.all)}`);
    if (seen.jobs.size > 1)
      return new Fault(
        "lost_answer",
        `the answer to a start got lost, and ${seen.jobs.size} jobs were paid for one file`,
      );
    if (seen.cuts === 0) return new Fault("lost_answer", `the answer to a start got lost: ${firstError(bad.all)}`);
    if (bad.code !== 0) return new Fault("cut_download", `a download broke off: ${firstError(bad.all)}`);
    if (!saved) return new Fault("cut_download", "a download broke off, and no file was saved");
    if (createHash("sha256").update(saved).digest("hex") !== seen.sha256)
      return new Fault(
        "cut_download",
        `a download broke off, and the saved file is broken: ${saved.length} of ${seen.size} bytes`,
      );
  })();
  if (fault && seen.limit) throw new NoFault("limit", "the test key has used up its free jobs of today");
  if (fault && seen.trouble) throw new NoFault("api", seen.trouble);
  if (fault) throw fault;
  say(`lost_answer: ${seen.starts} starts, one job, paid once`);
  say(`cut_download: it broke off in the middle, and all ${seen.size} bytes are there`);
} catch (error) {
  if (error instanceof Fault)
    Object.assign(answer, { outcome: "failed", step: error.step, error: clean(error.message) });
  else {
    const reason = error instanceof NoFault ? error.reason : "setup";
    Object.assign(answer, {
      outcome: "no_fault",
      reason,
      error: clean(error instanceof NoFault ? error.message : `the try itself broke: ${error.message}`),
    });
    if (!(error instanceof NoFault)) console.error(clean(error.stack));
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// How long the registry took to hand the version out, and all the rest.
answer.waited = waited;
answer.took = Math.round((Date.now() - began) / 1000) - waited;
const line = JSON.stringify(answer);
if (given.json) writeFileSync(given.json, `${line}\n`);
console.log(line);
process.exitCode = { ok: 0, failed: 1, no_fault: 2 }[answer.outcome];
