// Does the try notice when a package is broken? Takes the published packages, breaks each copy in one place, and wants the try to
// name that place. A step that was never red proves nothing. Every kind also has an untouched copy, which has to pass, and a copy
// whose registry is away, which has to say nothing about the package. Run it after every change here.
//
//   node stranger/prove.mjs [<part of a name>]
//
// It needs what `try.mjs` needs, and Python 3. Nothing is published: the broken copies lie in a folder that is deleted at the
// end. About 30 jobs of the test key, less than a minute.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const AT_ONCE = 4;
const root = mkdtempSync(join(tmpdir(), "prove-"));
const json = async (url) => (await fetch(url)).json();
const sh = (command, args, cwd = root) => {
  const { status, stderr } = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (status !== 0) throw new Error(`${command} ${args[0]}: ${stderr}`);
};

// ---- The published packages, unpacked ----

const versions = {
  node: (await json("https://registry.npmjs.org/@novitora%2fsdk/latest")).version,
  cli: (await json("https://registry.npmjs.org/novitora/latest")).version,
  python: (await json("https://pypi.org/pypi/novitora/json")).info.version,
};
const listed = spawnSync(
  "git",
  ["ls-remote", "--tags", "--sort=v:refname", "https://github.com/novitora/novitora-convert-action.git"],
  { encoding: "utf8" },
);
if (listed.status !== 0)
  throw new Error(`git could not list the versions of the Action: ${listed.error?.message ?? listed.stderr}`);
versions.action = listed.stdout
  .match(/refs\/tags\/v\d+\.\d+\.\d+$/gm)
  .at(-1)
  .slice("refs/tags/v".length);
const wheel = `novitora-${versions.python}-py3-none-any.whl`;
const places = {
  node: `https://registry.npmjs.org/@novitora/sdk/-/sdk-${versions.node}.tgz`,
  cli: `https://registry.npmjs.org/novitora/-/novitora-${versions.cli}.tgz`,
  python: (await json(`https://pypi.org/pypi/novitora/${versions.python}/json`)).urls.find(
    ({ filename }) => filename === wheel,
  ).url,
  action: `https://codeload.github.com/novitora/novitora-convert-action/tar.gz/refs/tags/v${versions.action}`,
};
for (const [kind, url] of Object.entries(places)) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  writeFileSync(join(root, `${kind}.packed`), Buffer.from(await answer.arrayBuffer()));
  mkdirSync(join(root, kind));
  if (kind === "python") sh("python3", ["-I", "-m", "zipfile", "-e", "python.packed", "python"]);
  else sh("tar", ["-xzf", `${kind}.packed`, "-C", kind]);
}

/** Packs a changed copy again as its registry would hold it. */
const pack = (kind, from, to) => {
  mkdirSync(to);
  if (kind === "python") {
    const names =
      "import os,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor d,_,f in os.walk('.'):\n for n in f: z.write(os.path.join(d,n))\nz.close()";
    sh("python3", ["-I", "-c", names, join(to, wheel)], from);
  } else if (kind === "action")
    sh("tar", ["-czf", join(to, "action.tar.gz"), `novitora-convert-action-${versions.action}`], from);
  else sh("tar", ["-czf", join(to, "package.tgz"), "package"], from);
};

// ---- What gets broken ----

const inJson = (change) => (text) => {
  const facts = JSON.parse(text);
  change(facts);
  return JSON.stringify(facts);
};
const swap = (from, to) => (text) => {
  if (!text.includes(from)) throw new Error(`"${from}" is not there any more`);
  return text.replaceAll(from, to);
};
/** Nothing listens there. */
const AWAY = "http://127.0.0.1:9/";
const UNTOUCHED = "untouched";
const NO_REGISTRY = "its registry is away";
const HANGS = "hangs while it converts";
const same = (text) => text;
/** So that npm has something to fetch: a package that exists. */
const needsAnother = inJson((facts) => {
  facts.dependencies = { ms: "2.1.3" };
});
const inAction = `novitora-convert-action-${versions.action}`;
/** Name, package, file, the change, and the step that has to be named. No change: the file goes. No step: it has to pass. */
const CASES = [
  [UNTOUCHED, "node", "package/README.md", same, null],
  [UNTOUCHED, "cli", "package/README.md", same, null],
  [UNTOUCHED, "python", "novitora/_client.py", same, null],
  [UNTOUCHED, "action", `${inAction}/README.md`, same, null],
  [NO_REGISTRY, "node", "package/package.json", needsAnother, null],
  [NO_REGISTRY, "cli", "package/package.json", needsAnother, null],
  [NO_REGISTRY, "python", "novitora/_client.py", same, null],
  [
    "needs a package that does not exist",
    "node",
    "package/package.json",
    inJson((facts) => {
      facts.dependencies = { "@novitora/there-is-no-such-package": "1.0.0" };
    }),
    "install",
  ],
  [
    "has another number inside",
    "node",
    "package/package.json",
    inJson((facts) => {
      facts.version = "0.0.1";
    }),
    "install",
  ],
  ["came without its README", "node", "package/README.md", null, "install"],
  ["came without its file", "action", `${inAction}/dist/index.mjs`, null, "install"],
  ["can't be imported", "node", "package/dist/esm/node.js", (text) => `import "./gone.js";\n${text}`, "first_call"],
  [
    "its README names a function that is not there",
    "node",
    "package/README.md",
    swap("fromPath(", "fromFile("),
    "whole_job",
  ],
  [
    "leaves half a file and then says that all is well",
    "node",
    "package/README.md",
    (text) => {
      const at = text.search(/^## .*Start/m);
      const spoiled =
        '$&import { existsSync, writeFileSync } from "node:fs";\nif (existsSync("invoice.pdf")) process.exit(0);\nwriteFileSync("invoice.pdf", "%PDF-");\nprocess.exit(1);\n';
      return text.slice(0, at) + text.slice(at).replace(/^```(ts|js)\n/m, spoiled);
    },
    "whole_job",
  ],
  [
    "takes every webhook for a real one",
    "node",
    "package/dist/esm/webhooks.js",
    swap("let good = false", "let good = true"),
    "webhook",
  ],
  ["refuses every webhook", "node", "package/dist/esm/webhooks.js", swap("good = true", "good = false"), "webhook"],
  [
    "never repeats a start",
    "node",
    "package/dist/esm/transport.js",
    swap("const TRIES = 3", "const TRIES = 1"),
    "lost_answer",
  ],
  [
    "starts a second job when an answer gets lost",
    "node",
    "package/dist/esm/transport.js",
    swap(
      "let isAnswered = false;",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: it is written into the package
      'let isAnswered = false; if (headers["idempotency-key"]) headers["idempotency-key"] += `-${tried}`;',
    ),
    "lost_answer",
  ],
  [
    "takes half a file for a whole one",
    "node",
    "package/dist/esm/download.js",
    swap("await take(await askAgain(cause))", "return undefined"),
    "cut_download",
  ],
  ["can't be imported", "cli", "package/dist/cli.js", (text) => `${text}\nimport "./gone.js";\n`, "first_call"],
  [
    HANGS,
    "cli",
    "package/dist/cli.js",
    (text) =>
      text.replace(
        /^#!.*\n/,
        '$&if (process.argv.includes("--again")) await new Promise(() => setInterval(() => {}, 1000));\n',
      ),
    "whole_job",
  ],
  [
    "can't be imported",
    "python",
    "novitora/_client.py",
    (text) => text.replace(/^from __future__.*$/m, (line) => `${line}\nimport gone`),
    "first_call",
  ],
  [
    "starts a second job when an answer gets lost",
    "python",
    "novitora/_steps.py",
    swap(
      "        tried += 1\n",
      "        tried += 1\n        if 'idempotency-key' in headers:\n            headers['idempotency-key'] += f'-{tried}'\n",
    ),
    "lost_answer",
  ],
  [
    "names a file that is not there",
    "action",
    `${inAction}/action.yml`,
    swap("main: dist/index.mjs", "main: dist/gone.mjs"),
    "install",
  ],
  [
    "does not start",
    "action",
    `${inAction}/dist/index.mjs`,
    (text) => `throw new Error("broken on purpose");\n${text}`,
    "whole_job",
  ],
];

// A new kind is not proven before it has both. One that installs nothing has no registry that could be away.
for (const file of readdirSync(join(import.meta.dirname, "kinds")).filter((one) => one.endsWith(".mjs"))) {
  const kind = file.slice(0, -4);
  const { trouble } = await import(`./kinds/${file}`);
  for (const name of trouble ? [UNTOUCHED, NO_REGISTRY] : [UNTOUCHED])
    if (!CASES.some((one) => one[0] === name && one[1] === kind)) throw new Error(`${kind} has no copy "${name}"`);
}

const wanted = process.argv[2] ?? "";
const jobs = CASES.map((one, index) => [index, ...one]).filter(([, name, kind]) => `${kind} ${name}`.includes(wanted));
let wrong = 0;
const next = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const [index, name, kind, file, change, step] = job;
    const copy = join(root, `copy-${index}`);
    cpSync(join(root, kind), copy, { recursive: true });
    try {
      if (change) writeFileSync(join(copy, file), change(readFileSync(join(copy, file), "utf8")));
      else rmSync(join(copy, file));
    } catch (error) {
      // A new version is written differently, and this break has to be fitted to it. The others still say what they have to.
      wrong++;
      console.log(`BAD ${kind}: ${name} -> it can't be broken this way any more: ${error.message}`);
      continue;
    }
    const folder = join(root, `packed-${index}`);
    pack(kind, copy, folder);
    const args = [join(import.meta.dirname, "try.mjs"), kind, versions[kind], "--from", "folder", "--folder", folder];
    if (name === NO_REGISTRY) args.push("--registry", AWAY);
    // Everything before that is over in some seconds.
    if (name === HANGS) args.push("--minutes", "0.25");
    const line = await new Promise((done) => {
      const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      child.stdout.on("data", (part) => {
        out += part;
      });
      child.on("close", () => done(out.trim().split("\n").at(-1)));
    });
    const said = JSON.parse(line);
    const outcome = name === NO_REGISTRY ? "no_fault" : step ? "failed" : "ok";
    const isRight =
      said.outcome === outcome && said.step === step && (outcome !== "no_fault" || said.reason === "setup");
    if (!isRight) wrong++;
    console.log(
      `${isRight ? "ok " : "BAD"} ${kind}: ${name} -> ${said.outcome} ${said.step ?? ""} ${said.error ?? ""}`,
    );
  }
};
try {
  await Promise.all(Array.from({ length: AT_ONCE }, next));
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(wrong === 0 ? "Every break was noticed, and named." : `${wrong} went wrong.`);
process.exitCode = wrong === 0 ? 0 : 1;
