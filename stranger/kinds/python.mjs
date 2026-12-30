// The Python library, installed with pip into an environment of its own.
import { createHash } from "node:crypto";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WINDOWS = process.platform === "win32";

export const name = "novitora";
export const registry = "pypi";
// pip does not say that the registry answered with an error, only that it found no version.
export const asks = "https://pypi.org/simple/novitora/";
export const trouble =
  /(NewConnectionError|ConnectTimeoutError|ReadTimeoutError|NameResolutionError|ProtocolError|SSLError|ProxyError|HTTP error (5\d\d|429)|too many (5\d\d|429) error|No space left|Permission denied)/;
export const packedFiles = /\.(whl|tar\.gz)$/;
/** Written the way PyPI states it. */
export const checksum = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export const program = WINDOWS ? "python" : "python3";
export const settings = ({ registry: address }) => ({
  PIP_CONFIG_FILE: WINDOWS ? "nul" : "/dev/null",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  PIP_NO_CACHE_DIR: "1",
  PYTHONUTF8: "1",
  ...(address ? { PIP_INDEX_URL: address } : {}),
});

const CALL = `from novitora import Novitora
Novitora().account.get()
`;
const WEBHOOK = `import json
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

export default (tools) => {
  const { HERE, root, place, version, isFromFolder, runtime, run, fetched, only, example, firstError, invoice } = tools;
  const { Fault, NoFault } = tools;
  const venv = join(root, "venv");
  const python = join(venv, WINDOWS ? "Scripts/python.exe" : "bin/python");
  return {
    async addresses() {
      const page = await fetched(`https://pypi.org/pypi/${name}/${version}/json`);
      return page && Object.fromEntries(JSON.parse(page).urls.map(({ filename, url }) => [filename, url]));
    },
    async install() {
      const made = await run(runtime, ["-m", "venv", venv]);
      if (made.code !== 0) throw new NoFault("setup", `this Python makes no environment: ${firstError(made.all)}`);
      const done = await run(python, ["-m", "pip", "install", isFromFolder ? only(".whl") : `${name}==${version}`]);
      const asked = await run(python, [
        "-c",
        'import json, importlib.metadata as m; d = m.distribution("novitora"); print(json.dumps({"readme": d.metadata.get_payload() or d.metadata["Description"], "folder": str(d.locate_file("")), "version": d.version}))',
      ]);
      if (done.code === 0 && asked.code !== 0) throw new Fault("install", firstError(asked.all));
      const facts = asked.code === 0 ? JSON.parse(asked.out) : {};
      return {
        done,
        folder: facts.folder,
        number: () => facts.version,
        readme: () => facts.readme ?? "",
        line: `pip install ${name}`,
      };
    },
    async compare(folder) {
      const compared = await run(python, ["-I", join(HERE, "compare.py"), only(".whl"), folder]);
      if (compared.code !== 0) throw new Fault("compare", firstError(compared.all));
    },
    prepare(readme) {
      cpSync(invoice, join(place, "invoice.docx"));
      writeFileSync(join(place, "first.py"), example(readme, "Start", "python"));
      writeFileSync(join(place, "call.py"), CALL);
      writeFileSync(join(place, "webhook.py"), WEBHOOK);
    },
    call: (env) => run(python, ["call.py"], { env }),
    first: (env) => run(python, ["first.py"], { env }),
    webhook: () => run(python, ["webhook.py"]),
    result: () => join(place, "invoice.pdf"),
  };
};
