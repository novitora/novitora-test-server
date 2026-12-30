// The GitHub Action. GitHub's runner does no more than this: it unpacks the tag and starts one file with the inputs in its
// environment. Nothing is installed, so there is no installer whose trouble could be told from a fault.
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as js from "../javascript.mjs";

export const name = "novitora/novitora-convert-action";
export const registry = "github";
export const asks = "https://github.com/novitora/novitora-convert-action";
export const trouble = null;
export const packedFiles = /\.(tgz|tar\.gz)$/;
export const program = process.execPath;
export const isProgramInPath = true;
export const nameOfRuntime = js.nameOfRuntime;

export default (tools) => {
  const { root, place, version, only, partOf, unpack, example, invoice, Fault } = tools;
  const { script } = js.javascript(tools);
  const folder = join(root, "unpacked");
  let inputs;
  return {
    addresses: () => ({ [`v${version}.tar.gz`]: `https://codeload.github.com/${name}/tar.gz/refs/tags/v${version}` }),
    /** GitHub packs a tag anew for everybody who asks, so its archive has no checksum that stays. The files in it do. */
    async checksums() {
      await unpack(only(".tar.gz"), folder);
      return Object.fromEntries(
        ["action.yml", "dist/index.mjs"].map((file) => [file, js.sha512(partOf(folder, file))]),
      );
    },
    async install() {
      // What GitHub starts, and with which Node.js. Its own refusal of anything else shows only in a workflow.
      const runs =
        partOf(folder, "action.yml")
          .toString()
          .split(/^runs:/m)[1] ?? "";
      const [using, main] = ["using", "main"].map(
        (field) => runs.match(new RegExp(`^ +${field}: *["']?([^"'\\s]+)`, "m"))?.[1],
      );
      if (!["node20", "node24"].includes(using) || main !== "dist/index.mjs")
        throw new Fault(
          "install",
          `action.yml starts ${main ?? "no file"} with ${using ?? "nothing"}, not dist/index.mjs with a Node.js of GitHub's`,
        );
      return {
        done: { code: 0, all: "" },
        folder,
        // Its number is the tag, and no file holds it.
        number: () => version,
        readme: () => partOf(folder, "README.md").toString(),
        line: `uses: ${name}@v${version.split(".")[0]}`,
      };
    },
    prepare(readme) {
      mkdirSync(join(place, "docs"));
      cpSync(invoice, join(place, "docs/invoice.docx"));
      const lines = example(readme, "Usage", "yaml").split("\n");
      const input = (field) =>
        lines
          .find((line) => line.trim().startsWith(`${field}:`))
          ?.split(`${field}:`)[1]
          .trim();
      const defaults = Object.fromEntries(
        [
          ...readFileSync(join(folder, "action.yml"), "utf8").matchAll(
            /^ {2}([\w-]+):\n(?: {4}.*\n)*? {4}default: "?([^"\n]*)"?$/gm,
          ),
        ].map(([, field, text]) => [field, text]),
      );
      inputs = { ...defaults, files: input("files"), to: input("to"), again: "true" };
      if (!inputs.files || !inputs.to)
        throw new Fault("whole_job", "the README's first example names no files or no format");
    },
    first({ NOVITORA_API_KEY, NOVITORA_BASE_URL }) {
      const all = {
        ...inputs,
        "api-key": NOVITORA_API_KEY,
        ...(NOVITORA_BASE_URL ? { "base-url": NOVITORA_BASE_URL } : {}),
      };
      const env = Object.fromEntries(
        Object.entries(all).map(([field, text]) => [`INPUT_${field.toUpperCase()}`, text]),
      );
      return script(join(folder, "dist/index.mjs"), [], {
        env: { ...env, GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: place, GITHUB_ACTION_REF: `v${version}` },
      });
    },
    result: () => join(place, "novitora-output/invoice.pdf"),
  };
};
