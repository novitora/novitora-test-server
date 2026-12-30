// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node server.mjs <port> <any number>
// Takes files of any size without keeping them, and tells what really arrived: GET /_arrived has each part with its place,
// size and hash. It speaks just enough of the API for one upload, one job and one download, and knows nothing else.
// The result is the beginning of the file that was sent, 100 MB at most. Its first answer breaks off in the middle.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { contentAt, MB } from "./content.mjs";

const PART = 50 * MB; // as the API does it with a file of this size
const LIMIT = 1024 * MB; // the API's own
let parts = [];
let size = 0;
const made = () => Math.min(size, 100 * MB);
let cuts = 0;
let ranges = [];
const address = `http://127.0.0.1:${process.argv[2]}`;
const taken = async (request) => {
  const hash = createHash("sha256");
  let bytes = 0;
  const head = [];
  for await (const chunk of request) {
    if (bytes < 65536) head.push(chunk);
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest("hex"), head: Buffer.concat(head) };
};
const job = () => ({
  id: "job_big",
  tool: "convert",
  status: "succeeded",
  output_count: 1,
  warnings: [],
  error: null,
  data: null,
  download_url: `${address}/result`,
  inputs: [{ id: "file_big", name: "big.bin", size }],
  outputs: [{ id: "file_result", name: "result.bin", label: null, size: made(), url: `${address}/result` }],
});
const file = (upload) => ({ id: "file_big", name: "big.bin", size, upload });
createServer(async (request, response) => {
  const json = (value, status = 200) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  const { pathname } = new URL(request.url, address);
  try {
    if (pathname === "/v1/tools") return json({ data: [] });
    if (pathname === "/_reset") {
      parts = [];
      size = 0;
      cuts = 0;
      ranges = [];
      return json({});
    }
    if (pathname === "/_arrived") return json({ parts, size, ranges });
    if (pathname.startsWith("/part/")) {
      const offset = Number(pathname.slice(6));
      const { bytes, sha256 } = await taken(request);
      parts.push({ offset, bytes, sha256 });
      return response.writeHead(200).end();
    }
    if (pathname === "/result") {
      const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
      ranges.push(from);
      const until = cuts++ === 0 ? Math.floor(made() / 2) : made();
      response.writeHead(from ? 206 : 200, {
        "content-type": "application/octet-stream",
        etag: '"big"',
        "content-length": String(made() - from),
        ...(from && { "content-range": `bytes ${from}-${made() - 1}/${made()}` }),
      });
      const pieces = function* () {
        for (let at = from; at < until; at += MB) yield contentAt(at, Math.min(MB, until - at));
      };
      if (until === made()) return await pipeline(Readable.from(pieces()), response);
      for (const piece of pieces())
        if (!response.write(piece)) await new Promise((next) => response.once("drain", next));
      return response.destroy();
    }
    const { bytes, head } = await taken(request);
    if (pathname === "/v1/files/start-upload") {
      const asked = JSON.parse(String(head));
      if (asked.size > LIMIT)
        return json(
          {
            error: {
              code: "file_too_large",
              message: `The file has ${asked.size} bytes. A file may have up to 1 GB.`,
              param: "size",
              retryable: false,
              docs_url: null,
              request_id: "req_big",
            },
          },
          413,
        );
      size = asked.size;
      const count = Math.ceil(size / PART);
      return json(
        file({
          headers: {},
          parts: Array.from({ length: count }, (_, i) => ({
            number: i + 1,
            offset: i * PART,
            size: Math.min(PART, size - i * PART),
            url: `${address}/part/${i * PART}`,
            received: false,
          })),
        }),
      );
    }
    if (pathname.startsWith("/v1/files/")) return json(file(null));
    // A file that came inside the start itself. Only a small one may, so this says how many bytes there were.
    if (request.method === "POST" && request.headers["content-type"]?.startsWith("multipart/")) {
      parts.push({ inside: bytes });
      size = bytes;
    }
    return json(job());
  } catch (error) {
    // The other side went away, or a mistake in here: then the log of this server says so.
    if (!request.destroyed && !response.destroyed) console.error(error);
    response.destroy();
  }
}).listen(Number(process.argv[2]), "127.0.0.1");
