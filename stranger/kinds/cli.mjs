// The command line, installed with npm for the whole machine and started with npx.
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as js from "../javascript.mjs";

export const name = "novitora";
export const registry = "npm";
export const asks = "https://registry.npmjs.org/novitora";
export const trouble = js.npmTrouble;
export const packedFiles = /\.(tgz|tar\.gz)$/;
export const checksum = js.sha512;
export const program = process.execPath;
export const isProgramInPath = true;
export const settings = js.npmSettings;
export const nameOfRuntime = js.nameOfRuntime;

export default (tools) => {
  const { root, place, version, isFromFolder, only, partOf, example, invoice, Fault, WINDOWS } = tools;
  const { npm, script } = js.javascript(tools);
  const spec = () => (isFromFolder ? only(".tgz") : `${name}@${version}`);
  let args;
  let command;
  return {
    addresses: () => js.npmAddresses(tools, name),
    async install() {
      const prefix = join(root, "global");
      mkdirSync(prefix, { recursive: true });
      const done = await npm(["install", "--global", "--prefix", prefix, spec()]);
      const folder = join(prefix, WINDOWS ? "" : "lib", "node_modules/novitora");
      return {
        done,
        folder,
        number: () => js.numberOf(tools, folder),
        readme: () => partOf(folder, "README.md").toString(),
        line: "npm install --global novitora",
      };
    },
    compare: (folder) => js.compareWithPacked(tools, folder),
    prepare(readme, folder) {
      cpSync(invoice, join(place, "report.docx"));
      // Signing in with a browser comes first there. A machine has its key in NOVITORA_API_KEY instead, as the README says.
      const line = example(readme, "Start", "sh").match(/^npx novitora (convert .+)$/m)?.[1];
      if (!line) throw new Fault("whole_job", "the README has no line that starts with npx novitora convert");
      // `--again`: the same file with the same options is the same job for 24 hours, and this key takes only our samples.
      args = [...line.split(" "), "--again"];
      const file = JSON.parse(partOf(folder, "package.json")).bin?.novitora;
      if (!file) throw new Fault("install", "the package brings no command called novitora");
      partOf(folder, file);
      command = join(folder, file);
    },
    call: (env) => script(command, ["tools", "convert"], { env }),
    // npx fetches the package once more, but not on the bad day: there the proxy stands before the API alone.
    isFetchedAgain: true,
    first: (env) =>
      env.NOVITORA_BASE_URL
        ? script(command, args, { env })
        : npm(["exec", "--yes", "--package", spec(), "--", "novitora", ...args], { env }),
    result: () => join(place, "report.pdf"),
  };
};
