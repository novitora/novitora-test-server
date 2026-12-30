// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Puts an answer on the wire, whole or as a fault wants it. Every request first gets its whole answer in memory: only so
// can it be cut after any byte, or change its size.
import { setTimeout as sleep } from "node:timers/promises";

/** Takes the place of the real answer while a request is worked on. */
export class Kept {
  status = 200;
  headers = {};
  body = Buffer.alloc(0);
  headersSent = false;
  setHeader(name, value) {
    this.headers[name.toLowerCase()] = String(value);
  }
  writeHead(status, headers = {}) {
    this.status = status;
    for (const [name, value] of Object.entries(headers)) if (value !== undefined) this.setHeader(name, value);
    this.headersSent = true;
    return this;
  }
  end(body) {
    if (body !== undefined) this.body = Buffer.isBuffer(body) ? body : Buffer.from(body);
    this.headersSent = true;
    return this;
  }
}

const EMPTY = Buffer.from(" ".repeat(65536));

/** Resolves to what became of the answer: "answered", "dropped", "cut", "unanswered". */
export async function send(res, answer, fault) {
  const { status, body } = answer;
  const size = answer.headers["content-length"] ?? (status === 204 || status === 304 ? null : body.length);
  const headers = { ...answer.headers, ...(size === null ? {} : { "content-length": String(size) }) };
  const gone = new Promise((resolve) => res.once("close", resolve));
  const hasLeft = () => res.destroyed || res.socket?.destroyed !== false;
  switch (fault?.do) {
    case "drop_answer":
    case "drop_request":
      res.socket?.destroy();
      return "dropped";
    case "silence":
      await gone;
      return "unanswered";
    case "late":
      await sleep(fault.ms ?? 1000);
      break;
    case "slow": {
      const { bytes = 1, every_ms: every = 1000, from_byte: from = 0 } = fault;
      res.writeHead(status, headers);
      res.flushHeaders();
      if (from) res.write(body.subarray(0, from));
      for (let at = from; at < body.length && !hasLeft(); at += bytes) {
        res.write(body.subarray(at, at + bytes));
        await Promise.race([sleep(every), gone]);
      }
      res.end();
      return "answered";
    }
    case "cut": {
      const { after_bytes: after, from_the_end: left, size: says = "known" } = fault;
      const until = after ?? (left === undefined ? body.length >> 1 : Math.max(0, body.length - left));
      const { socket } = res;
      if (says === "unknown") {
        // Without a size and without chunks the end of the connection is the end of the answer: nothing says that it is cut.
        const { "content-length": _, ...others } = headers;
        const lines = Object.entries({ ...others, connection: "close" }).map(([name, value]) => `${name}: ${value}`);
        socket.write(`HTTP/1.1 ${status} OK\r\n${lines.join("\r\n")}\r\n\r\n`);
        socket.write(body.subarray(0, until));
        socket.end();
        return "cut";
      }
      if (says === "chunks") delete headers["content-length"];
      res.writeHead(status, headers);
      res.flushHeaders();
      await new Promise((resolve) => res.write(until ? body.subarray(0, until) : "", resolve));
      // What was written has to be read before the connection breaks: a busy program that has read nothing yet asks for all of it again.
      await sleep(until ? 300 : 20);
      socket.destroy();
      return "cut";
    }
    case "wrong_size": {
      const { by = 10 } = fault;
      res.strictContentLength = false;
      res.writeHead(status, { ...headers, "content-length": String(Math.max(0, body.length + by)) });
      res.write(body);
      res.socket?.end();
      return "cut";
    }
    case "endless": {
      const { "content-length": _, ...others } = headers;
      res.writeHead(status, others);
      res.write(fault.first ?? body.subarray(0, -1));
      while (!hasLeft()) {
        if (!res.write(EMPTY)) await Promise.race([new Promise((resolve) => res.once("drain", resolve)), gone]);
        await sleep(5);
      }
      return "unanswered";
    }
  }
  res.writeHead(status, headers);
  res.end(res.req.method === "HEAD" ? undefined : body);
  return "answered";
}
