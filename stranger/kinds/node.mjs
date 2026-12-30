// The Node.js library, installed with npm.
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as js from "../javascript.mjs";

export const name = "@novitora/sdk";
export const registry = "npm";
export const asks = "https://registry.npmjs.org/novitora";
export const trouble = js.npmTrouble;
export const packedFiles = /\.(tgz|tar\.gz)$/;
export const checksum = js.sha512;
export const program = process.execPath;
export const isProgramInPath = true;
export const settings = js.npmSettings;
export const nameOfRuntime = js.nameOfRuntime;

const CALL = `import { Novitora } from "@novitora/sdk/node";
await new Novitora().account.get();
`;
const WEBHOOK = `import { readFileSync } from "node:fs";
import { verifyWebhook, WebhookVerificationError } from "@novitora/sdk";
const { secret, headers, good, changed } = JSON.parse(readFileSync("webhook.json", "utf8"));
const event = await verifyWebhook(good, headers, { secret });
if (event.type !== "job.succeeded") throw new Error("the event came out wrong");
const refused = await verifyWebhook(changed, headers, { secret }).then(() => false, (error) => error instanceof WebhookVerificationError);
if (!refused) throw new Error("a changed message passed as a real one");
`;

export default (tools) => {
  const { place, version, isFromFolder, only, partOf, example, invoice } = tools;
  const { npm, script } = js.javascript(tools);
  return {
    addresses: () => js.npmAddresses(tools, name),
    async install() {
      writeFileSync(join(place, "package.json"), '{ "name": "me", "private": true, "type": "module" }');
      const done = await npm(["install", isFromFolder ? only(".tgz") : `${name}@${version}`]);
      const folder = join(place, "node_modules/@novitora/sdk");
      return {
        done,
        folder,
        number: () => js.numberOf(tools, folder),
        readme: () => partOf(folder, "README.md").toString(),
        line: `npm install ${name}`,
      };
    },
    compare: (folder) => js.compareWithPacked(tools, folder),
    prepare(readme) {
      cpSync(invoice, join(place, "invoice.docx"));
      writeFileSync(join(place, "first.js"), example(readme, "Start", "ts|js"));
      writeFileSync(join(place, "call.js"), CALL);
      writeFileSync(join(place, "webhook.js"), WEBHOOK);
    },
    call: (env) => script("call.js", [], { env }),
    first: (env) => script("first.js", [], { env }),
    webhook: () => script("webhook.js", []),
    result: () => join(place, "invoice.pdf"),
  };
};
