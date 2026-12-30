// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import { spec } from "./catalogue.mjs";

export const STATUS_OF = {};
for (const [n, r] of Object.entries(spec.components.responses))
  if (/^E\d/.test(n)) for (const m of r.description.matchAll(/`([a-z_]+)`: /g)) STATUS_OF[m[1]] ??= +n.slice(1);
export const RETRY = new Set([
  "rate_limited",
  "queue_full",
  "download_limit_reached",
  "upload_limit_reached",
  "unpaid_limit_reached",
  "internal_error",
  "temporarily_unavailable",
  "waited_too_long",
  "access_ended",
  "job_not_finished",
]);
export const err = (code, message, param = null, retryable = RETRY.has(code)) => ({
  code,
  message,
  param,
  retryable,
  docs_url: `https://novitora.com/docs/api/errors/${code}`,
  request_id: null,
});
export class Fail extends Error {
  constructor(code, message, param, headers = {}) {
    super(message);
    this.body = err(code, message, param);
    this.status = STATUS_OF[code] || 422;
    this.headers =
      this.status === 401
        ? {
            "WWW-Authenticate":
              code === "pass_expired"
                ? "Bearer"
                : 'Bearer resource_metadata="https://api.novitora.com/.well-known/oauth-protected-resource"',
            ...headers,
          }
        : headers;
  }
}
/** What people call an option of ours who have not read about it. The nearest name would lead them astray. */
const OUR_NAME_FOR = {
  angle: "rotate",
  channels: "audio_channels",
  denoise: "remove_noise",
  format: "to",
  from: "from_format",
  max_size: "max_bytes",
  owner_password: "edit_password",
  rotation: "rotate",
  sizes: "icon_size",
  target_size: "max_bytes",
  url: "file",
  user_password: "open_password",
};
const lettersApart = (a, b) => {
  let above = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const line = [i];
    for (let j = 1; j <= b.length; j++)
      line[j] = Math.min(above[j] + 1, line[j - 1] + 1, above[j - 1] + (a[i - 1] !== b[j - 1]));
    above = line;
  }
  return above[b.length];
};
/** One letter may differ in a short name, two from six letters on, three from nine. */
const mayDiffer = ({ length }) => (length < 6 ? Math.min(1, length - 1) : Math.min(3, Math.floor(length / 3)));
export function near(word, list) {
  const ours = OUR_NAME_FOR[word.toLowerCase()];
  const [apart, best] = list.includes(ours)
    ? [0, ours]
    : (list
        .map((name) => [lettersApart(word.toLowerCase(), name.toLowerCase()), name])
        .sort((a, b) => a[0] - b[0])[0] ?? [Infinity]);
  return apart <= mayDiffer(word) ? ` Did you mean "${best}"?` : "";
}

export const address = (v) => {
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !/\s/.test(v) ? u : null;
  } catch {
    return null;
  }
};
