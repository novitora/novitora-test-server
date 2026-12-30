// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/packages.mjs <empty folder> [--only node,cli,python,action] [--node <version|file.tgz>]
//                                 [--python <version|file.whl>] [--cli <version|file.tgz>] [--action <tag|folder>]
//                                 [--pythons 3.11,3.15]
// Puts our packages into a folder the way a customer gets them: the packed file, installed. Never our source folder.
// Without a version it takes the newest published one. This is the only part that needs the internet: everything after it
// runs without. It writes installed.json, which tells the other programs what there is.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fail, flags, HERE, places } from "./lib.mjs";

const { rest, options } = flags(process.argv.slice(2), ["only", "node", "python", "cli", "action", "pythons"]);
if (rest.length !== 1) fail("name one folder: node places/packages.mjs <empty folder>");
const ALL = ["node", "cli", "python", "action"];
const wanted = options.only ? options.only.split(",") : ALL;
for (const one of wanted) if (!ALL.includes(one)) fail(`there is no package "${one}"`);
const out = resolve(rest[0]);
if (existsSync(out) && readdirSync(out).length) fail(`${out} is not empty`);
mkdirSync(join(out, "files"), { recursive: true });

const windows = process.platform === "win32";
const run = (program, args, cwd = out) =>
  promisify(execFile)(program, args, { cwd, maxBuffer: 1 << 26, shell: windows && program === "npm" }).then(
    ({ stdout }) => stdout.trim(),
    (error) => fail(`${program} ${args.join(" ")}\n${error.stderr || error.message}`),
  );
const isFile = (given, ending) => given?.endsWith(ending) && resolve(given);

const packed = async (name, given) => {
  if (isFile(given, ".tgz")) {
    cpSync(resolve(given), join(out, "files", `${name.replace("@novitora/", "novitora-")}.tgz`));
    return join(out, "files", `${name.replace("@novitora/", "novitora-")}.tgz`);
  }
  const [{ filename }] = JSON.parse(
    await run("npm", ["pack", "--json", `${name}@${given ?? "latest"}`], join(out, "files")),
  );
  return join(out, "files", filename);
};

/** One of our npm packages, installed alone. Its scripts don't run: ours have none, and a package that needs one is wrong. */
const installed = async (folder, name, given) => {
  const file = await packed(name, given);
  mkdirSync(join(out, folder));
  writeFileSync(join(out, folder, "package.json"), '{ "name": "customer", "private": true, "type": "module" }\n');
  await run(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", file],
    join(out, folder),
  );
  const { version } = JSON.parse(readFileSync(join(out, folder, "node_modules", name, "package.json"), "utf8"));
  return { version, file };
};

/** The wheel with what it needs, once for each Python: its newest packages, and the oldest that we allow. */
const wheel = async () => {
  let file = isFile(options.python, ".whl");
  if (!file) {
    const { info, urls } = await (
      await fetch(`https://pypi.org/pypi/novitora/${options.python ? `${options.python}/` : ""}json`)
    ).json();
    const found =
      urls.find(({ packagetype }) => packagetype === "bdist_wheel") ?? fail(`no wheel of novitora ${info.version}`);
    writeFileSync(join(out, "files", found.filename), Buffer.from(await (await fetch(found.url)).arrayBuffer()));
    file = join(out, "files", found.filename);
  }
  const [, version] = /^novitora-(.+?)-py3/.exec(basename(file)) ?? fail(`${file} is not named as a wheel`);
  const metadata = await run("uv", [
    "run",
    "-q",
    "--no-project",
    "python",
    "-I",
    "-c",
    "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(z.read(next(n for n in z.namelist() if n.endswith('.dist-info/METADATA'))).decode().split('\\n\\n')[0])",
    file,
  ]);
  const least =
    /^Requires-Python: >=(\d+\.\d+)/m.exec(metadata)?.[1] ?? fail("the wheel does not say which Python it needs");
  // uv takes the oldest only of what is named here, so the packages that ours needs are named too.
  const needs = [...metadata.matchAll(/^Requires-Dist: (.+)$/gm)].map(([, one]) =>
    one.replace(/;?\s*(and )?extra == '[^']+'/, "").trim(),
  );
  const allowed = (options.pythons?.split(",") ?? places.python.versions).filter(
    (one) => Number(one.slice(2)) >= Number(least.slice(2)),
  );
  if (!allowed.length) fail(`nothing would be tried: the wheel needs Python ${least} or newer`);
  const sets = allowed.flatMap((python) => [
    { python, set: "newest", more: [] },
    { python, set: "oldest", more: needs },
  ]);
  if (process.platform === "linux")
    for (const python of allowed.filter((one) => places.images["python-alpine"][one]))
      sets.push({ python, set: "alpine-newest", more: ["--python-platform", "x86_64-unknown-linux-musl"] });
  await Promise.all(
    sets.map(({ python, set, more }) =>
      run("uv", [
        "pip",
        "install",
        "-q",
        "--target",
        join(out, "python", `${python}-${set}`),
        "--python-version",
        python,
        "--resolution",
        set === "oldest" ? "lowest-direct" : "highest",
        "--only-binary",
        ":all:",
        `${file}[public-keys,socks]`,
        ...more,
      ]),
    ),
  );
  // The servers that split into processes, for the newest Python. Windows cannot split a process.
  if (!windows)
    await run("uv", [
      "pip",
      "install",
      "-q",
      "--target",
      join(out, "python", "servers"),
      "--python-version",
      allowed.at(-1),
      "--only-binary",
      ":all:",
      "-r",
      join(HERE, "tools", "python.txt"),
    ]);
  // The oldest set has to be older than the newest, or it tries nothing of its own.
  for (const python of allowed) {
    const has = (name) =>
      readdirSync(join(out, "python", `${python}-${name}`)).filter((one) =>
        /^(httpx2|anyio|certifi)-.*dist-info$/.test(one),
      );
    if (has("oldest").some((one) => has("newest").includes(one)))
      fail(`on Python ${python} the oldest set is not old: ${has("oldest")}`);
  }
  return { version, file, least, pythons: allowed };
};

/** The Action as a workflow gets it: action.yml and the one file it runs. */
const action = async () => {
  const to = join(out, "action");
  if (options.action && existsSync(options.action)) {
    for (const name of ["action.yml", "README.md", "dist"])
      cpSync(join(options.action, name), join(to, name), { recursive: true });
    return { version: "folder" };
  }
  const tag = options.action ?? "v1";
  await run("git", [
    "-c",
    "advice.detachedHead=false",
    "clone",
    "-q",
    "--depth",
    "1",
    "--branch",
    tag,
    "https://github.com/novitora/novitora-convert-action",
    to,
  ]);
  return { version: tag };
};

const make = {
  node: () => installed("node", "@novitora/sdk", options.node),
  cli: () => installed("cli", "novitora", options.cli),
  python: () => wheel(),
  action: () => action(),
};
const found = Object.fromEntries(await Promise.all(wanted.map(async (one) => [one, await make[one]()])));
writeFileSync(join(out, "installed.json"), `${JSON.stringify(found, null, 2)}\n`);
const shown = Object.entries(found).map(([name, one]) =>
  name === "python" ? `python ${one.version} for ${one.pythons.join(", ")}` : `${name} ${one.version}`,
);
console.log(`packages: ${shown.join(", ")}`);
