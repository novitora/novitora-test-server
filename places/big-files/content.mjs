// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What a big file of ours holds: each block of 4096 bytes begins with its own place in the file, so nothing can be missing,
// double or in the wrong order without being seen. It has no usage of its own.
export const MB = 1024 * 1024;
const BLOCK = 4096;
export const contentAt = (from, length) => {
  const bytes = Buffer.alloc(length);
  // The first block may have begun before `from`: then only the rest of its number belongs in here.
  for (let block = from - (from % BLOCK); block < from + length; block += BLOCK) {
    const place = Buffer.alloc(8);
    place.writeBigUInt64LE(BigInt(block) + 1n);
    const skipped = Math.max(0, from - block);
    if (skipped < 8) place.copy(bytes, block + skipped - from, skipped);
  }
  return bytes;
};
