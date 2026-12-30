// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import { DAY, lasting, sha } from "./basics.mjs";

import { Fail } from "./errors.mjs";

// A signature and its times are left out only where the whole set stands there; every other difference is a different request.
export const SETS = [
  // [does the set stand there?, what is left out]
  [(q) => q.has("x-amz-signature"), /^x-amz-/],
  [(q) => q.has("x-goog-signature"), /^x-goog-/],
  [
    (q) =>
      q.has("signature") &&
      (q.has("expires") || q.has("policy")) &&
      ["awsaccesskeyid", "googleaccessid", "key-pair-id"].some((k) => q.has(k)),
    /^(signature|expires|policy|awsaccesskeyid|googleaccessid|key-pair-id|x-amz-security-token)$/,
  ],
  [(q) => ["sig", "se", "sv"].every((k) => q.has(k)), /^(sig|se|st|ske|skt)$/],
  [(q) => ["ex", "is", "hm"].every((k) => q.has(k)), /^(ex|is|hm)$/],
];
export function plainLink(v) {
  try {
    const u = new URL(v);
    const names = [...u.searchParams.keys()];
    const q = new Set(names.map((k) => k.toLowerCase()));
    for (const [there, out] of SETS)
      if (there(q)) for (const k of names) if (out.test(k.toLowerCase())) u.searchParams.delete(k);
    return u.href;
  } catch {
    return v;
  }
}
export const same = (v) =>
  Buffer.isBuffer(v?.bytes)
    ? `bytes:${sha(v.bytes)}${v.name}`
    : typeof v === "string" && /^data:/i.test(v)
      ? `bytes:${sha(Buffer.from(v.slice(v.indexOf(",") + 1), "base64"))}` // the bytes count, not the type
      : typeof v === "string" && /^https?:/.test(v)
        ? plainLink(v)
        : v;
export function print(what, x, props, takes = new Set()) {
  const o = {};
  for (const k of Object.keys(x).sort())
    if (
      k !== "webhook_url" &&
      (k !== "headers" || what === "hook") &&
      JSON.stringify(x[k]) !== JSON.stringify(props?.[k]?.default)
    )
      o[k] =
        takes.has(k) || k === "deliver_to" || (k === "url" && what === "file")
          ? Array.isArray(x[k])
            ? x[k].map(same)
            : same(x[k])
          : x[k];
  return sha(what + JSON.stringify(o, (k, v) => (k === "deliver_to" ? plainLink(v) : v)));
}
// Gives back the thing an earlier, same request made; or null, and then remembers what make() makes.
export function once(c, ik, where, p, usable, make) {
  if (!ik) return [make(), false];
  if (ik.length > 255 || /[^\x20-\x7e]/.test(ik))
    throw new Fail("invalid_option", "Idempotency-Key takes up to 255 plain characters (ASCII).", "Idempotency-Key");
  ik = `${where} ${ik}`;
  const old = c.idem.get(ik);
  if (old && (old.thing.gone ? Date.now() - old.thing.goneAt < lasting(DAY) : usable(old.thing, old.at))) {
    // the key lives as long as what it made, and after a delete 24 hours more, for every request
    if (old.thing.gone)
      throw new Fail(
        "already_deleted",
        `This key made ${old.thing.id}, and that has been deleted. A late repeat does not do the work again. For new work use a new key.`,
        "Idempotency-Key",
      );
    if (old.print !== p)
      throw new Fail(
        "idempotency_key_reused",
        `This key already made ${old.thing.id} from a different request. If this is the same work, read ${old.thing.id}. Use a new key only for new work.`,
        "Idempotency-Key",
      );
    return [old.thing, true];
  }
  const thing = make();
  c.idem.set(ik, { print: p, thing, at: Date.now() });
  return [thing, false];
}
