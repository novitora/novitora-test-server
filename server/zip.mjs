// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import zlib from "node:zlib";

export function zip(files) {
  const parts = [];
  const dir = [];
  let at = 0;
  for (const f of files) {
    const n = Buffer.from(f.name);
    const h = Buffer.alloc(30);
    const c = Buffer.alloc(46);
    const k = zlib.crc32(f.bytes);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(k, 14);
    h.writeUInt32LE(f.size, 18);
    h.writeUInt32LE(f.size, 22);
    h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(k, 16);
    c.writeUInt32LE(f.size, 20);
    c.writeUInt32LE(f.size, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(at, 42);
    parts.push(h, n, f.bytes);
    dir.push(c, n);
    at += 30 + n.length + f.size;
  }
  const d = Buffer.concat(dir);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(files.length, 8);
  e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(d.length, 12);
  e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
