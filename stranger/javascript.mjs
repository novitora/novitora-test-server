// What the packages for JavaScript share: how npm installs them, and how node, bun and deno start a file.
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** What npm says when the registry, the line to it or this machine is in the way. */
export const npmTrouble =
  /^npm (error|ERR!) code (E5\d\d|E429|ENOTFOUND|EAI_AGAIN|ECONN\w+|ENETUNREACH|EHOSTUNREACH|EPIPE|EPROTO|\w*TIMEDOUT|\w*TIMEOUT|\w*CERT\w*|\w*SIGNATURE|ENOSPC|EACCES|EPERM)$/m;

/** Written the way npm states it. */
export const sha512 = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

export const npmSettings = ({ home, registry }) => ({
  npm_config_userconfig: join(home, "npmrc"),
  npm_config_globalconfig: join(home, "npmrc-global"),
  npm_config_cache: join(home, "npm-cache"),
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  // npm can hold new versions back for some days. A stranger's machine may, this one must not.
  npm_config_min_release_age: "0",
  // Between two attempts npm waits 10 seconds and then a minute, for every file. That is longer than an install may take here.
  npm_config_fetch_retry_mintimeout: "1000",
  npm_config_fetch_retry_maxtimeout: "5000",
  ...(registry ? { npm_config_registry: registry } : {}),
});

/** node says v26.1.0, deno and Python say their name, bun says only a number. */
export const nameOfRuntime = (text) => text.replace(/^v/, "node ").replace(/^(?=\d)/, "bun ");

export const javascript = ({ run, runtime, NoFault }) => ({
  npm(args, options) {
    const node = dirname(realpathSync(process.execPath));
    const places = [
      join(node, "node_modules/npm/bin/npm-cli.js"),
      join(node, "../lib/node_modules/npm/bin/npm-cli.js"),
    ];
    const found = places.find((one) => existsSync(one));
    if (!found) throw new NoFault("setup", "this Node.js has no npm beside it");
    return run(process.execPath, [found, ...args], options);
  },
  /** Runs a JavaScript file with the runtime that was asked for. */
  script(file, args, options) {
    const name = basename(runtime).replace(/\.exe$/i, "");
    const before = name === "deno" ? ["run", "-A", "--node-modules-dir=manual"] : name === "bun" ? ["run"] : [];
    return run(runtime, [...before, file, ...args], options);
  },
});

/** Where npm's registry keeps the packed file of a version. */
export const npmAddresses = async ({ fetched, version }, name) => {
  const page = await fetched(`https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`);
  const url = page && JSON.parse(page).dist.tarball;
  // Named as `npm pack` names it, because that is the file that was signed. The registry leaves the scope out.
  return url && { [`${name.replace("@", "").replace("/", "-")}-${version}.tgz`]: url };
};

/** The number in an installed package, and whether its files are the packed ones. */
export const numberOf = ({ partOf }, folder) => JSON.parse(partOf(folder, "package.json")).version;
export const compareWithPacked = async ({ only, root, unpack, compareFolders }, folder) => {
  const ours = join(root, "ours");
  await unpack(only(".tgz"), ours);
  compareFolders(ours, folder);
};
