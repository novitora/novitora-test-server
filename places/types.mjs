// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/types.mjs <folder made by packages.mjs> [--only typescript|python]
// Reads the types of the packed packages as the strictest customer does: TypeScript with every strict setting there is,
// with `import` and with `require`, in Node.js and in a web page, by an old and by the newest compiler; mypy and pyright at
// their strictest. A slip in a name has to be an error there. It never skips our own .d.ts files, as many projects do.
import { execFile } from "node:child_process";
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fail, flags, HERE, isGreen, isKnown } from "./lib.mjs";

const { rest, options } = flags(process.argv.slice(2), ["only"]);
if (options.only && !["typescript", "python"].includes(options.only)) fail("--only takes typescript or python");
const packages = resolve(rest[0] ?? fail("name the folder made by packages.mjs"));
const run = (program, args, cwd) =>
  promisify(execFile)(program, args, { cwd, maxBuffer: 1 << 26 }).then(
    ({ stdout }) => ({ code: 0, out: stdout, text: stdout }),
    (error) => ({ code: error.code ?? 1, out: error.stdout, text: `${error.stdout}${error.stderr}` }),
  );
const work = mkdtempSync(join(tmpdir(), "places-types-"));
const results = [];
const tell = (whose, what, ok, text = "") => {
  const known = !ok && isKnown(what, whose);
  results.push(ok || known);
  if (ok) isGreen(what);
  console.log(
    `${ok ? "ok    " : known ? "known " : "FAILED"} types: ${what}${ok || known ? "" : `\n${text.trim().slice(0, 3000)}`}`,
  );
};

const STRICT = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  noPropertyAccessFromIndexSignature: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  isolatedModules: true,
  verbatimModuleSyntax: false,
  allowUnreachableCode: false,
  allowUnusedLabels: false,
  skipLibCheck: false,
  noEmit: true,
};
const PLACES = {
  "import in Node.js": {
    files: ["strict.mts", "strict-node.mts"],
    set: { module: "nodenext", moduleResolution: "nodenext", lib: ["es2023"], types: ["node"] },
  },
  "require in Node.js": {
    files: ["strict.cts", "strict-node.cts"],
    set: { module: "nodenext", moduleResolution: "nodenext", lib: ["es2023"], types: ["node"] },
  },
  "a web page behind a bundler": {
    files: ["strict.ts"],
    set: { module: "esnext", moduleResolution: "bundler", lib: ["es2023", "dom", "dom.iterable"], types: [] },
  },
};
const typescript = async () => {
  const folder = join(work, "ts");
  mkdirSync(folder);
  cpSync(join(packages, "node/node_modules"), join(folder, "node_modules"), { recursive: true });
  cpSync(join(HERE, "tools/node_modules/@types/node"), join(folder, "node_modules/@types/node"), { recursive: true });
  cpSync(join(HERE, "tools/node_modules/undici-types"), join(folder, "node_modules/undici-types"), { recursive: true });
  writeFileSync(join(folder, "package.json"), '{ "private": true, "type": "module" }\n');
  for (const name of new Set(Object.values(PLACES).flatMap(({ files }) => files)))
    cpSync(join(HERE, "types", name.replace(/\.\w+$/, ".ts")), join(folder, name));
  await Promise.all(
    Object.entries(PLACES).flatMap(([place, { files, set }], i) => {
      writeFileSync(
        join(folder, `tsconfig.${i}.json`),
        JSON.stringify({ compilerOptions: { ...STRICT, target: "es2023", ...set }, files }),
      );
      return ["typescript", "typescript-7"].map(async (compiler) => {
        const at = join(HERE, "tools/node_modules", compiler);
        const { version } = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
        const { code, text } = await run(process.execPath, [join(at, "bin/tsc"), "-p", `tsconfig.${i}.json`], folder);
        tell("node", `TypeScript ${version}, ${place}`, code === 0, text);
      });
    }),
  );
};

/** Both tools have to complain about exactly the lines that are marked, and about no other. */
const compare = (what, lines) => {
  const source = readFileSync(join(HERE, "types/strict.py"), "utf8").split("\n");
  const wanted = source.flatMap((line, i) => (/# wrong: /.test(line) ? [i + 1] : []));
  const missed = wanted.filter((one) => !lines.has(one));
  const extra = [...lines].filter(([one]) => !wanted.includes(one)).map(([one, text]) => `line ${one}: ${text}`);
  tell(
    "python",
    what,
    !missed.length && !extra.length,
    [...missed.map((one) => `line ${one} is wrong and nobody says so: ${source[one - 1].trim()}`), ...extra].join("\n"),
  );
};
const python = async () => {
  const { python: ours } = JSON.parse(readFileSync(join(packages, "installed.json"), "utf8"));
  const folder = join(work, "py");
  mkdirSync(folder);
  cpSync(join(HERE, "types/strict.py"), join(folder, "strict.py"));
  const versions = [...new Set([ours.pythons[0], ours.pythons.at(-1)])];
  await Promise.all(
    versions.flatMap((version) => {
      const site = join(packages, "python", `${version}-newest`);
      const uvx = (tool, args) => run("uv", ["tool", "run", "-q", "--python", "3.14", ...tool, ...args], folder);
      return [
        (async () => {
          // An environment, as a customer has one: mypy says nothing about what is wrong inside packages of others.
          const env = join(folder, `env-${version}`);
          await run("uv", ["venv", "-q", "--python", "3.14", env], folder);
          const [inside] = globSync(["lib/python*/site-packages", "Lib/site-packages"], { cwd: env });
          writeFileSync(join(env, inside, "packages.pth"), `${site}\n`);
          const python = join(env, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
          const { text } = await uvx(
            ["--from", "mypy==2.5.0", "mypy"],
            [
              "--strict",
              "--python-executable",
              python,
              "--python-version",
              version,
              "--cache-dir",
              join(folder, `.mypy-${version}`),
              "strict.py",
            ],
          );
          const lines = new Map(
            [...text.matchAll(/^strict\.py:(\d+):.*error: (.*)$/gm)].map(([, line, said]) => [Number(line), said]),
          );
          if (!/^(Found \d+ errors? in 1 file|Success)/m.test(text))
            return tell("python", `mypy 2.5.0, Python ${version}`, false, text);
          compare(`mypy 2.5.0 --strict, Python ${version}`, lines);
        })(),
        (async () => {
          const file = join(folder, `pyright-${version}.json`);
          writeFileSync(
            file,
            JSON.stringify({
              include: ["strict.py"],
              extraPaths: [site],
              pythonVersion: version,
              typeCheckingMode: "strict",
              reportUnusedExpression: false,
            }),
          );
          const { out, text } = await uvx(
            ["--from", "pyright[nodejs]==1.1.414", "pyright"],
            ["-p", file, "--outputjson"],
          );
          let said;
          try {
            said = JSON.parse(out).generalDiagnostics;
          } catch {
            return tell("python", `pyright 1.1.414, Python ${version}`, false, text);
          }
          compare(
            `pyright 1.1.414 strict, Python ${version}`,
            new Map(
              said.filter(({ severity }) => severity === "error").map((one) => [one.range.start.line + 1, one.message]),
            ),
          );
        })(),
      ];
    }),
  );
};
try {
  await Promise.all([options.only !== "python" && typescript(), options.only !== "typescript" && python()]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (results.includes(false) || !results.length)
  fail(`${results.filter((ok) => !ok).length} of ${results.length} type checks failed`);
console.log(`types: all ${results.length} ok`);
