// For the trial of the alarm: the newest Node library with one broken line, packed in a folder. Nothing is published.
//
//   node published/broken-build.mjs <folder to make>
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = await mkdtemp(join(tmpdir(), "broken-"));
const npm = (...args) =>
  execFileSync("npm", args, { cwd: folder, shell: process.platform === "win32", stdio: ["ignore", "pipe", "inherit"] });
npm("pack", "@novitora/sdk@latest", "--ignore-scripts", "--silent");
const [packed] = (await readdir(folder)).filter((name) => name.endsWith(".tgz"));
execFileSync("tar", ["-xzf", packed], { cwd: folder });
const about = JSON.parse(await readFile(join(folder, "package", "package.json"), "utf8"));
const files = new Set(JSON.stringify(about.exports).match(/\.\/[^"]+\.(?:js|mjs|cjs)/g));
for (const file of files)
  await writeFile(join(folder, "package", file), 'throw new Error("This build is broken on purpose.");\n');
execFileSync("tar", ["-czf", "broken.tgz", "package"], { cwd: folder });
await mkdir(process.argv[2], { recursive: true });
await copyFile(join(folder, "broken.tgz"), join(process.argv[2], packed));
await rm(folder, { recursive: true, force: true });
console.log(`${about.name} ${about.version}, broken in ${files.size} files`);
