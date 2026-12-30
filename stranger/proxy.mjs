// A bad line between a package and the real API, on this machine: the first answer to a start gets lost, and the first
// download breaks off in the middle. Everything else passes through as it is. It talks to two hosts only, over HTTPS.
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";

const API = "api.novitora.com";
const FILES = "novitorafiles.com";
/** Headers that belong to one connection, not to the answer. */
const OWN = new Set(["connection", "keep-alive", "transfer-encoding", "host", "accept-encoding"]);

const passed = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !OWN.has(name)));

/**
 * Starts the proxy. `seen` tells afterwards what happened:
 * - `starts`: how often a job was started, `jobs`: the ids that the API gave
 * - `cuts`: how many downloads were cut, `size` and `sha256`: the whole file as the API has it
 * - `trouble`: what the API or the way to it did wrong by itself, or null, and `limit`: it said that this was too much
 */
export const startProxy = async () => {
  const seen = {
    starts: 0,
    jobs: new Set(),
    cuts: 0,
    size: 0,
    sha256: null,
    trouble: null,
    limit: false,
  };
  let address = "";
  let isOver = false;
  const running = new Set();

  const server = http.createServer((request, response) => {
    const toFiles = request.url.startsWith(`/-/${FILES}/`);
    const host = toFiles ? FILES : API;
    const path = toFiles ? request.url.slice(`/-/${FILES}`.length) : request.url;
    const isStart = request.method === "POST" && /^\/v1\/tools\/[\w-]+(\?|$)/.test(path);
    const isDownload = request.method === "GET" && (toFiles || /\/content(\?|$)/.test(path));
    if (isStart) seen.starts++;
    const loseAnswer = isStart && seen.starts === 1;

    const headers = { ...passed(request.headers), host, "accept-encoding": "identity" };
    /** Only while the package still listens: when it hangs up first, that is its own doing. */
    const broke = (why) => {
      if (!response.destroyed && !isOver) seen.trouble ??= why;
      response.destroy();
    };
    // Longer than the API lets a call wait, and shorter than the package may take in all.
    const upstream = https.request({ host, path, method: request.method, headers, timeout: 90_000 }, (answer) => {
      const parts = [];
      answer.on("data", (part) => parts.push(part));
      answer.on("error", (error) => broke(`the answer of the API broke off: ${error.code ?? error.message}`));
      answer.on("end", () => {
        let body = Buffer.concat(parts);
        if (answer.statusCode >= 500) seen.trouble ??= `the API answered ${answer.statusCode}`;
        if (answer.statusCode === 429) seen.limit = true;
        if (/json/.test(answer.headers["content-type"] ?? "")) {
          let facts;
          try {
            facts = JSON.parse(body);
          } catch {
            broke("the API answered with half a JSON");
            return;
          }
          if (isStart && answer.statusCode < 300) seen.jobs.add(facts.id);
          // The same file with the same options went well a moment ago.
          if (seen.jobs.has(facts.id) && ["failed", "canceled"].includes(facts.status))
            seen.trouble ??= "the API did not finish the job";
          // The link to the result has to lead through here too.
          body = Buffer.from(body.toString().replaceAll(`https://${FILES}/`, `${address}/-/${FILES}/`));
        }
        if (loseAnswer) {
          response.destroy();
          return;
        }
        response.writeHead(answer.statusCode, { ...passed(answer.headers), "content-length": body.length });
        if (isDownload && answer.statusCode === 200 && seen.cuts === 0 && body.length > 1) {
          seen.cuts++;
          seen.size = body.length;
          seen.sha256 = createHash("sha256").update(body).digest("hex");
          response.write(body.subarray(0, body.length >> 1), () => setTimeout(() => response.destroy(), 100));
          return;
        }
        response.end(body);
      });
    });
    running.add(upstream);
    upstream.on("close", () => running.delete(upstream));
    upstream.on("timeout", () => {
      broke("the API was silent for 90 seconds");
      upstream.destroy();
    });
    upstream.on("error", (error) => broke(`no way to the API: ${error.code ?? error.message}`));
    request.on("aborted", () => upstream.destroy());
    request.pipe(upstream);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${server.address().port}`;
  const stop = () => {
    isOver = true;
    for (const upstream of running) upstream.destroy();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { address, seen, stop };
};
