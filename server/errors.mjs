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
export function near(w, list) {
  const far = (a, b) => {
    let p = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const q = [i];
      for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1]));
      p = q;
    }
    return p[b.length];
  };
  const best = list.map((x) => [far(w, x), x]).sort((a, b) => a[0] - b[0])[0];
  return best && best[0] <= 3 ? ` Did you mean "${best[1]}"?` : "";
}

export const address = (v) => {
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !/\s/.test(v) ? u : null;
  } catch {
    return null;
  }
};
