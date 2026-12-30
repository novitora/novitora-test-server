// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/examples.mjs <folder made by packages.mjs> [--only node|python|cli|action] [--spoil]
//                                 [--readme <file>]  (with --only: another README in place of the one in the package)
// Runs every example that our packages bring: each block of code in the README, llms.txt or guide inside the packed file,
// unchanged, against the test server. TypeScript goes through the strict compiler too. Ends with 1 at the first page that
// has a mistake in it. A kind of block that nobody runs is a mistake as well: then this program has to learn it.
// --spoil puts one mistake into the pages of each package first, and ends with 0 only when every one of them was noticed.
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { each, fail, flags, HERE, KEY, openRoom, places } from "./lib.mjs";

const { rest, options } = flags(process.argv.slice(2), ["only", "readme"], ["spoil"]);
if (process.platform !== "linux") fail("the examples run on Linux, in a container without a network");
const packages = resolve(rest[0] ?? fail("name the folder made by packages.mjs"));
if (options.readme && !options.only) fail("--readme needs --only, or nobody knows whose README it is");
const require = createRequire(join(HERE, "tools/package.json"));
const work = mkdtempSync(join(tmpdir(), "places-examples-"));
const newest = places.images.node["26"];
const wrong = [];
let ran = 0;
const tell = (what, ok, text = "") => {
  ran++;
  if (!ok) wrong.push(what);
  if (!options.spoil)
    console.log(`${ok ? "ok    " : "FAILED"} example: ${what}${ok ? "" : `\n${text.trim().slice(0, 2500)}`}`);
};

/** The files that the pages name. A page that names another one adds it here. Always the same bytes: a repeat key counts on it. */
const FILES = [
  "invoice.docx",
  "cover.pdf",
  "report.pdf",
  "report.docx",
  "photo.jpg",
  "film.mov",
  "film.mp4",
  "film.srt",
  "book.pdf",
  "a.png",
  "b.png",
  "contract.pdf",
  "talk.mov",
  "scans/1.pdf",
  "scans/2.pdf",
  "scans/3.pdf",
  "letters/one.docx",
  "letters/2026/may.docx",
  "docs/a.docx",
  "docs/2026/guide.docx",
  "docs/plan.pdf",
  "images/a.png",
  "images/b.jpg",
  "captions/en.srt",
  "archive/2025/old.docx",
  "inbox/new.docx",
];
const newFolder = (name) => {
  const folder = join(work, name);
  for (const file of FILES) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), `${file.endsWith(".pdf") ? "%PDF-1.4 " : ""}the file ${file}`);
  }
  return folder;
};

/** The Action's package is its repository, so these lie beside its README. */
const NOT_FOR_CUSTOMERS = /^(AGENTS|CHANGELOG|CODE_OF_CONDUCT|CONTRIBUTING|SECURITY)\.md$/;
/** All blocks of code in the pages of a package: `{ kind, code, page, line }`. */
const blocksOf = (whose, folder, given) => {
  const pages = given
    ? [resolve(given)]
    : globSync(["*.md", "llms.txt", "{docs,guides,guide,skills}/**/*.md"], { cwd: folder })
        .filter((one) => !NOT_FOR_CUSTOMERS.test(one))
        .map((one) => join(folder, one));
  if (!pages.length) fail(`${folder} has no README`);
  const blocks = pages.flatMap((page) => {
    const text = readFileSync(page, "utf8").replaceAll("\r\n", "\n");
    return [...text.matchAll(/^```(\w*)[^\n]*\n(.*?)^```$/gms)].map((found) => ({
      kind: found[1],
      code: found[2],
      page: basename(page),
      line: text.slice(0, found.index).split("\n").length + 1,
    }));
  });
  const first =
    options.spoil &&
    !spoilt.has(whose) &&
    blocks.find(({ kind, code }) => ["ts", "python", "sh", "yaml"].includes(kind) && TO_PDF.test(code));
  if (first) {
    first.code = first.code.replace(TO_PDF, "too$1");
    spoilt.set(whose, first);
  }
  return blocks;
};
/** The mistake of --spoil: an option that nobody knows, as after a new name that the page did not follow. */
const TO_PDF = /\bto(["']?:? ["']?pdf)/;
const spoilt = new Map();
const nameOf = (whose, { page, line }) => `${whose}, ${page}:${line}`;
/** Install lines are not run, the room has no internet. But they have to name a package that is ours. */
const OURS = {
  npm: /^npm (install|i)( --global| -g)? (@novitora\/sdk|novitora)$/,
  pip: /^(pip|uv pip) install "?novitora(\[[\w,-]+\])?"?$/,
};
const isInstall = (line) => Object.values(OURS).some((one) => one.test(line));
const unknown = (whose, block) =>
  tell(
    `${nameOf(whose, block)} (${block.kind || "no kind"})`,
    false,
    `Nobody runs a block of this kind:\n${block.code}`,
  );

// ---------------------------------------------------------------------------------------------------------------- Node.js
/** What a page takes for granted when it goes on from an earlier example. Only names that an example leaves open are added. */
const GRANTED = {
  novitora: "const novitora = new Novitora();",
  job: 'const job = await novitora.run("convert", { file: "https://novitora.com/samples/invoice.docx", to: "pdf" });',
  id: 'const { id } = await novitora.start("convert", { file: "https://example.com/a-60s.docx", to: "pdf" });',
  token: 'const token: string = "nvt_tmp_eu_x";',
  handlers: 'const handlers = { "job.succeeded": () => {} };',
  redis: `const kept = ((globalThis as any).keptInRedis = new Map()); const redis: any = { get: async (key: string) => kept.get(key) ?? null, del: async (key: string) => kept.delete(key), set: async (key: string, value: string, { NX }: any = {}) => (NX && kept.has(key) ? null : (kept.set(key, value), "OK")) };`,
};
/** What the examples for a server take beside our library. */
const SERVERS = ["express", "fastify"];
/** The stand-ins of examples/stores.mjs, by the names of the real packages. All of them lie in the first, which has what a Worker has without an import. */
const WORKER = "what-a-worker-has";
const STORES = {
  [WORKER]: ["env", "FixedLengthStream"],
  "@aws-sdk/client-s3": ["GetObjectCommand", "S3Client"],
  "@aws-sdk/lib-storage": ["Upload"],
  "@azure/storage-blob": ["BlobServiceClient"],
  "@google-cloud/storage": ["Storage"],
};
/** What the strict compiler says only because plain JavaScript names no types. */
const NO_TYPES = new Set([7005, 7006, 7016, 7031, 7034]);
const node = async (room, readme) => {
  const ts = require("typescript");
  const folder = newFolder("node");
  cpSync(join(packages, "node/node_modules"), join(folder, "node_modules"), { recursive: true });
  for (const one of ["@types/node", "undici-types"])
    cpSync(join(HERE, "tools/node_modules", one), join(folder, "node_modules", one), { recursive: true });
  for (const one of [...SERVERS, "@opentelemetry/api"]) {
    mkdirSync(dirname(join(folder, "node_modules", one)), { recursive: true });
    symlinkSync(join(HERE, "tools/node_modules", one), join(folder, "node_modules", one));
  }
  for (const [one, names] of Object.entries(STORES)) {
    const at = join(folder, "node_modules", one);
    mkdirSync(at, { recursive: true });
    for (const ending of ["mjs", "d.mts"])
      if (one === WORKER) cpSync(join(HERE, `examples/stores.${ending}`), join(at, `index.${ending}`));
      else writeFileSync(join(at, `index.${ending}`), `export { ${names.join(", ")} } from "${WORKER}";\n`);
    writeFileSync(join(at, "package.json"), '{ "type": "module", "exports": "./index.mjs" }\n');
  }
  writeFileSync(join(folder, "package.json"), '{ "private": true, "type": "module" }\n');
  const settings = {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts"],
    types: ["node"],
    typeRoots: [join(folder, "node_modules/@types")],
    strict: true,
    skipLibCheck: true,
    outDir: join(folder, "out"),
    rootDir: folder,
  };
  const blocks = blocksOf("node", join(packages, "node/node_modules/@novitora/sdk"), readme);
  const examples = blocks.filter(({ kind }) => ["ts", "js", "typescript", "javascript"].includes(kind));
  for (const block of blocks.filter((one) => !examples.includes(one))) {
    if (block.kind === "sh")
      tell(
        nameOf("node", block),
        block.code.trim().split("\n").every(isInstall),
        `This installs something that is not ours:\n${block.code}`,
      );
    else unknown("node", block);
  }
  const imported = new Map([["Novitora", "@novitora/sdk"], ...STORES[WORKER].map((one) => [one, WORKER])]);
  for (const { code } of examples)
    for (const [, names, from] of code.matchAll(/^import \{(.*?)\} from "(.*?)"/gms))
      for (const name of names
        .split(",")
        .map((one) => one.trim())
        .filter(Boolean))
        imported.set(name, from);
  const heads = examples.map(() => new Set());
  const file = (i) => join(folder, `example${i}.ts`);
  const write = (i) => {
    const imports = [...heads[i]]
      .filter((one) => imported.has(one))
      .map((one) => `import { ${one} } from "${imported.get(one)}";`);
    const granted = Object.keys(GRANTED)
      .filter((one) => heads[i].has(one))
      .map((one) => GRANTED[one]);
    // One line in front, so that the compiler's numbers are those of the block, plus one.
    writeFileSync(file(i), `${[...imports, ...granted].join(" ")}\n${examples[i].code}\nexport {};\n`);
  };
  for (const i of examples.keys()) write(i);
  let said;
  let program;
  // Each round adds the names that are missing, until none is left that we know.
  for (let more = true; more; ) {
    more = false;
    program = ts.createProgram(
      examples.map((_, i) => file(i)),
      settings,
    );
    said = examples.map(({ kind }, i) =>
      ts
        .getPreEmitDiagnostics(program, program.getSourceFile(file(i)))
        .filter(({ code }) => !(/^(js|javascript)$/.test(kind) && NO_TYPES.has(code))),
    );
    said.forEach((all, i) => {
      for (const { messageText } of all) {
        const name = /^Cannot find name '(\w+)'|^No value exists in scope for the shorthand property '(\w+)'/.exec(
          ts.flattenDiagnosticMessageText(messageText, "\n"),
        );
        const missing = name?.[1] ?? name?.[2];
        if (missing && !heads[i].has(missing) && (imported.has(missing) || GRANTED[missing])) {
          heads[i].add(missing);
          more = true;
        }
      }
      write(i);
    });
  }
  program.emit();
  const env = {
    NOVITORA_API_KEY: KEY,
    MY_KEY: KEY,
    NOVITORA_BASE_URL: room.address,
    AZURE_STORAGE_CONNECTION_STRING: "UseDevelopmentStorage=true",
  };
  const numbered = examples.map((block, i) => ({
    block,
    i,
    port: /\blisten\(\s*(?:\{[^}]*?\bport:[^,})]*?|[^"'{},)]*?)(\d+)/.exec(block.code)?.[1],
  }));
  const tryOne = async ({ block, i, port }) => {
    const what = nameOf("node", block);
    if (said[i].length)
      return tell(
        what,
        false,
        said[i]
          .map(
            ({ start, messageText, file: at }) =>
              `line ${block.line + (at?.getLineAndCharacterOfPosition(start).line ?? 1) - 1}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`,
          )
          .join("\n"),
      );
    const own = newFolder(`node/run${i}`);
    const program = join(folder, `out/example${i}.js`);
    const path = /\.post\("(.*?)"/.exec(block.code)?.[1];
    const isPost = /export (async function|function|const) POST\b/.test(block.code);
    const isCalled = port || isPost;
    if (!isCalled && (heads[i].has("redis") || SERVERS.some((one) => new RegExp(`["']${one}["']`).test(block.code))))
      return tell(
        what,
        false,
        `Nobody calls this server: it neither listens at a port nor exports POST.\n${block.code}`,
      );
    const isUpload = isPost && /\bfromStream\(/.test(block.code);
    const command = isUpload
      ? ["node", join(HERE, "examples/upload.mjs"), program]
      : isCalled
        ? ["node", join(HERE, "examples/webhook.mjs"), program, ...(port ? [`http://127.0.0.1:${port}${path}`] : [])]
        : ["node", program];
    const { code, out, err } = await room.run(newest, command, { cwd: own, env, write: [work], seconds: 50 });
    const isStore =
      Object.keys(STORES).some((one) => block.code.includes(`"${one}"`)) ||
      [...heads[i]].some((one) => STORES[imported.get(one)]);
    const hasSaved = globSync("stored/**", { cwd: own })
      .map((one) => statSync(join(own, one)))
      .some((one) => one.isFile() && one.size);
    if (code === 0 && isStore && !hasSaved) return tell(what, false, `It saved nothing in the store.\n${block.code}`);
    tell(what, code === 0, `ended with ${code}\n${block.code}\n${out}${err}`);
  };
  await each(
    numbered.filter(({ port }) => !port),
    4,
    tryOne,
  );
  // One after the other: they share a network, and the pages give all of them the same port.
  await each(
    numbered.filter(({ port }) => port),
    1,
    tryOne,
  );
};

// ----------------------------------------------------------------------------------------------------------------- Python
const python = async (room, readme) => {
  const { pythons } = JSON.parse(readFileSync(join(packages, "installed.json"), "utf8")).python;
  const version = pythons.at(-1);
  const folder = newFolder("python");
  const site = join(packages, "python", `${version}-newest`);
  const inWheel = join(folder, "README.md");
  if (!readme) {
    const [metadata] = globSync("novitora-*.dist-info/METADATA", { cwd: site });
    writeFileSync(inWheel, readFileSync(join(site, metadata), "utf8").replace(/^.*?\n\n/s, ""));
  }
  const blocks = [
    ...blocksOf("python", folder, readme ?? inWheel),
    ...(readme
      ? []
      : globSync("**/*.md", { cwd: join(site, "novitora") }).flatMap((one) =>
          blocksOf("python", site, join(site, "novitora", one)),
        )),
  ];
  for (const block of blocks.filter(({ kind }) => !["python", "py"].includes(kind))) {
    if (block.kind === "sh")
      tell(
        nameOf("python", block),
        block.code.trim().split("\n").every(isInstall),
        `This installs something that is not ours:\n${block.code}`,
      );
    else unknown("python", block);
  }
  const examples = blocks.filter(({ kind }) => ["python", "py"].includes(kind));
  writeFileSync(join(folder, "blocks.json"), JSON.stringify(examples.map(({ kind, code }) => ({ kind, code }))));
  const env = {
    NOVITORA_API_KEY: KEY,
    MY_KEY: KEY,
    NOVITORA_BASE_URL: room.address,
    PYTHONPATH: [site, join(packages, "python/servers")].join(":"),
  };
  const { out, err } = await room.run(
    places.images.python[version],
    ["python", join(HERE, "examples/run.py"), "blocks.json"],
    { cwd: folder, env, write: [work], seconds: 55 },
  );
  let answer;
  try {
    answer = JSON.parse(out.trim().split("\n").at(-1));
  } catch {
    return tell("python, all of them", false, `${out}${err}`);
  }
  const reports = err.split(/^(?=example \d+ of )/m);
  for (const [i, block] of examples.entries())
    tell(
      nameOf("python", block),
      !answer.wrong.includes(i + 1),
      reports.find((one) => one.startsWith(`example ${i + 1} of `)),
    );
};

// ----------------------------------------------------------------------------------------------- the command line and the Action
const isSubset = (shown, real, at = "") => {
  if (
    Array.isArray(shown) !== Array.isArray(real) ||
    (shown === null) !== (real === null) ||
    typeof shown !== typeof real
  )
    return `${at || "it"} is ${JSON.stringify(real)}`;
  if (shown === null || typeof shown !== "object") return "";
  if (Array.isArray(shown)) return shown.length ? isSubset(shown[0], real[0], `${at}[0]`) : "";
  const [a, b] = [Object.keys(shown), Object.keys(real)];
  return a.join() === b.join()
    ? (a.map((one) => isSubset(shown[one], real[one], `${at}.${one}`)).find(Boolean) ?? "")
    : `${at || "it"} has ${b}`;
};
const cli = async (room, readme) => {
  const program = join(packages, "cli/node_modules/novitora");
  const folder = newFolder("cli");
  rmSync(join(folder, "report.pdf")); // the first example makes it
  const bin = join(work, "bin");
  mkdirSync(bin);
  const {
    bin: { novitora: start },
  } = JSON.parse(readFileSync(join(program, "package.json"), "utf8"));
  writeFileSync(join(bin, "novitora"), `#!/bin/sh\nexec node ${join(program, start)} "$@"\n`, { mode: 0o755 });
  writeFileSync(
    join(bin, "npx"),
    '#!/bin/sh\n[ "$1" = --yes ] && shift\ncase "$1" in novitora|novitora@1) ;; *) echo "npx $1 is not ours" >&2; exit 9 ;; esac\nshift\nexec novitora "$@"\n',
    { mode: 0o755 },
  );
  // A reader has one home, where the command remembers things from one call to the next.
  const home = join(work, "home");
  mkdirSync(home);
  let secret = "";
  const env = {
    HOME: home,
    NOVITORA_API_KEY: KEY,
    NOVITORA_BASE_URL: room.address,
    PDF_PASSWORD: "secret",
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
  };
  const shell = (line, more = {}) =>
    room.run(newest, ["bash", "-euo", "pipefail", "-c", line], {
      cwd: folder,
      env,
      write: [work],
      seconds: 50,
      ...more,
    });
  /** Whoever signs in says yes in a browser. Here the same command gets a key instead. */
  const BY_HAND = /^((?:npx )?novitora login\b)([^#\n]*)(?:#.*)?$/gm;
  /** Commands that go on until somebody stops them. They have to be at work still after a few seconds, without a word of error. */
  const goesOn = (line) => /^novitora (listen\b|.* --watch\b)/.test(line);
  // One after the other: a page tells a story, and a later command finds what an earlier one made.
  for (const block of blocksOf("cli", program, readme)) {
    const what = nameOf("cli", block);
    if (block.kind === "sh") {
      // The key in the page is only a picture of one.
      const lines = block.code
        .replace(/nvt_live_eu_\.\.\./g, KEY)
        .replace(BY_HAND, `$1 --key-stdin --no-keychain$2 <<< ${KEY}`)
        .trim()
        .split("\n");
      // Events go to a program of the reader, which has the secret that `listen` showed.
      if (secret && block.code.includes("novitora trigger") && !existsSync(join(packages, "node")))
        fail("cli examples need node too: packages.mjs --only cli,node");
      const receiver =
        secret && block.code.includes("novitora trigger")
          ? `NOVITORA_WEBHOOK_SECRET='${secret}' node ${join(HERE, "examples/receive.mjs")} ${join(packages, "node")} 3000 /novitora 2> receiver.log & until grep -q receives receiver.log 2> /dev/null; do sleep 0.1; done\n`
          : "";
      const { code, out, err } = await shell(receiver + (lines.filter((line) => !goesOn(line)).join("\n") || "true"));
      let problem = code === 0 ? "" : `ended with ${code}\n${out}${err}`;
      for (const line of lines.filter(goesOn)) {
        const long = await shell(
          `code=0; timeout -s INT 6 ${line.replace(/\s+#.*$/, "")} || code=$?; echo "ended with $code"`,
        );
        secret = /whsec_[\w+/=]+/.exec(long.out + long.err)?.[0] ?? secret;
        if (!/ended with (124|130)\n$/.test(long.out)) problem ||= `${line}\n${long.out}${long.err}`;
      }
      tell(what, !problem, `${block.code}\n${problem}`);
    } else if (block.kind === "text") {
      // What a command shows, not something to run.
    } else if (block.kind === "json") {
      const { out, err } = await shell("novitora convert report.docx --to pdf --json --again --out shown/");
      let real;
      try {
        real = JSON.parse(out);
      } catch {
        real = null;
      }
      const difference = real ? isSubset(JSON.parse(block.code), real) : `nothing that is JSON: ${out}${err}`;
      tell(what, !difference, `The command really prints other fields: ${difference}`);
    } else if (block.kind === "yaml") {
      const { script } = Object.values(require("yaml").parse(block.code))[0];
      const { code, out, err } = await shell(script.join("\n"));
      tell(what, code === 0, `ended with ${code}\n${block.code}\n${out}${err}`);
    } else unknown("cli", block);
  }
};

const action = async (room, readme) => {
  const yaml = require("yaml");
  const theAction = join(packages, "action");
  const { inputs, runs } = yaml.parse(readFileSync(join(theAction, "action.yml"), "utf8"));
  const image =
    places.images.node[runs.using.replace("node", "")] ??
    fail(`the Action asks for ${runs.using}, and places.json has no such image`);
  await each(
    blocksOf("action", theAction, readme).map((block, i) => ({ block, i })),
    3,
    async ({ block, i }) => {
      if (block.kind !== "yaml") return unknown("action", block);
      const what = nameOf("action", block);
      const found = yaml.parse(block.code);
      const steps = Array.isArray(found) ? found : Object.values(found.jobs)[0].steps;
      const folder = newFolder(`action-${i}`);
      const outputs = {};
      // Only what our pages write: a secret, and one value out of an earlier step's JSON.
      const fill = (value) =>
        String(value).replace(/\$\{\{ (.*?) \}\}/g, (_, said) => {
          if (said === "secrets.NOVITORA_API_KEY") return KEY;
          const [, id, output, way] = /^fromJSON\(steps\.(\w+)\.outputs\.(\w+)\)(.*)$/.exec(said) ?? [];
          const value =
            id &&
            [...way.matchAll(/\[(\d+)\]|\.(\w+)/g)].reduce(
              (at, [, place, name]) => at?.[place ?? name],
              JSON.parse(outputs[id]?.[output] ?? "null"),
            );
          return value ?? `(nothing for ${said})`;
        });
      let problem = "";
      for (const step of steps) {
        let result;
        if (step.uses?.startsWith("novitora/novitora-convert-action@")) {
          const unknownInput = Object.keys(step.with).find((name) => !inputs[name]);
          if (unknownInput) problem ||= `the Action has no input "${unknownInput}"`;
          const given = {
            ...Object.fromEntries(
              Object.entries(inputs)
                .filter(([, one]) => one.default !== undefined)
                .map(([name, one]) => [name, one.default]),
            ),
            ...step.with,
            "base-url": room.address,
          };
          const file = join(folder, `.output-${steps.indexOf(step)}`);
          writeFileSync(file, "");
          const env = Object.fromEntries(
            Object.entries(given).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, fill(value)]),
          );
          result = await room.run(image, ["node", join(theAction, runs.main)], {
            cwd: folder,
            write: [work],
            seconds: 50,
            env: {
              ...env,
              GITHUB_ACTIONS: "true",
              GITHUB_WORKSPACE: folder,
              GITHUB_OUTPUT: file,
              GITHUB_ACTION_REF: step.uses.split("@")[1],
            },
          });
          outputs[step.id] = Object.fromEntries(
            [...readFileSync(file, "utf8").matchAll(/^(\w+)<<(\S+)\n(.*?)\n\2$/gms)].map(([, name, , value]) => [
              name,
              value,
            ]),
          );
        } else if (step.run) {
          const env = Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, fill(value)]));
          result = await room.run(image, ["bash", "-euc", step.run], { cwd: folder, write: [work], env });
          if (Object.values(env).some((value) => value.startsWith("(nothing for"))) problem ||= JSON.stringify(env);
        } else if (/^actions\/upload-artifact@v\d+$/.test(step.uses)) {
          if (!existsSync(join(folder, step.with.path))) problem ||= `the Action made no ${step.with.path}`;
        } else if (!/^actions\/checkout@v\d+$/.test(step.uses)) problem ||= `nobody knows what ${step.uses} does`;
        if (result && result.code !== 0) problem ||= `ended with ${result.code}\n${result.out}${result.err}`;
      }
      tell(what, !problem, `${problem}\n${block.code}`);
    },
  );
};

const all = { node, python, cli, action };
const chosen = options.only ? [options.only] : Object.keys(all);
if (chosen.some((one) => !all[one])) fail(`--only takes ${Object.keys(all).join(", ")}`);
const rooms = [];
try {
  // A server for each, so that no page finds the jobs of another one.
  await Promise.all(
    chosen.map(async (one) => {
      const room = await openRoom({ folders: [packages, work] });
      rooms.push(room);
      await all[one](room, options.readme);
    }),
  );
} finally {
  await Promise.all(rooms.map((room) => room.close()));
  rmSync(work, { recursive: true, force: true });
}
if (options.spoil) {
  const missed = chosen.filter((one) => !spoilt.has(one) || !wrong.includes(nameOf(one, spoilt.get(one))));
  if (missed.length) fail(`a mistake in the pages of ${missed.join(", ")} was not noticed`);
  console.log(`examples: a mistake in the pages of ${chosen.join(", ")} turned each of them red`);
  process.exit(0);
}
if (wrong.length || !ran) fail(`${wrong.length} of ${ran} examples are wrong`);
console.log(`examples: all ${ran} ok`);
