// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Puts a result into the customer's own storage, when the start named a link for it (`deliver_to`). Only on this machine.

import { now, SPEED } from "./basics.mjs";
import { callOut, isOnThisMachine } from "./call-out.mjs";
import { cat } from "./catalogue.mjs";
import { err, Fail } from "./errors.mjs";
import { onlyHttps, startOf } from "./webhooks.mjs";
import { zip } from "./zip.mjs";

const PAUSES_MS = [5_000, 60_000];
const LIMIT_MS = 30_000;

export const newDelivery = (address) => ({
  status: "pending",
  host: new URL(address).host,
  content_type: null,
  size: null,
  attempt_count: 0,
  error: null,
  finished_at: null,
});

const NOT_YOURS = /^(host|connection|content-length|transfer-encoding|te|trailer|upgrade|expect|proxy-.*|user-agent)$/i;

/** What can be seen to go wrong before any work is done. */
export const goodStorage = (link, headers) => {
  const no = (message, param = "deliver_to") => {
    throw new Fail("invalid_option", message, param);
  };
  onlyHttps(link, "deliver_to");
  const { pathname, hostname, searchParams } = new URL(link);
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname))
    no("The link leads to no public address.");
  if (/(^|\.)novitora\.com$/.test(hostname)) no("This is an address of ours, not of your storage.");
  if (pathname.endsWith("/")) no("The link leads to a folder. Sign one for a file.");
  if (searchParams.has("sp") && !/[wc]/.test(searchParams.get("sp"))) no("The link may only read.");
  const [, y, mo, d, h, mi, s] =
    /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(searchParams.get("X-Amz-Date") ?? "") ?? [];
  if (y && Date.UTC(y, mo - 1, d, h, mi, s) + Number(searchParams.get("X-Amz-Expires")) * 1000 < Date.now())
    no("The link has ended already.");
  const names = Object.keys(headers).map((name) => name.toLowerCase());
  for (const [name, value] of Object.entries(headers))
    if (NOT_YOURS.test(name) || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[^\t\x20-\x7e]/.test(String(value)))
      no(`We cannot send the header "${name}".`, "deliver_headers");
  const missing = (searchParams.get("X-Amz-SignedHeaders") ?? "")
    .split(";")
    .find((name) => name && name !== "host" && name !== "content-type" && !names.includes(name));
  if (missing) no(`The link was signed with the header "${missing}". Send it too.`, "deliver_headers");
};

/** The storage's own word for it, never its whole answer: that repeats what was signed. */
const codeIn = (text) => /<Code>([A-Za-z]{1,60})<\/Code>/.exec(text)?.[1] ?? null;

/** Tries three times, then `done()`. The job succeeds either way: `delivery` says how it went. */
export const deliver = (j, files, done) => {
  const { delivery } = j;
  const bytes = files.length === 1 ? files[0].bytes : zip(files);
  const type = files.length === 1 ? cat.mime[files[0].format] || "application/octet-stream" : "application/zip";
  Object.assign(delivery, { content_type: type, size: bytes.length });
  const settle = (status, error = null) => {
    Object.assign(delivery, { status, error, finished_at: now() });
    done();
  };
  const refused = (code, message) => settle("failed", err(code, message, null, false));
  const named = Object.entries(j.body.deliver_headers ?? {}).find(
    ([name]) => name.toLowerCase() === "content-type",
  )?.[1];
  if (files.length > 1 && named && !/zip|octet-stream/.test(named))
    return refused(
      "delivery_type_mismatch",
      `The job made several files, so its result is a ZIP, and the link is for ${named}.`,
    );
  const once = async () => {
    delivery.attempt_count++;
    const sentTo = j.body.deliver_to;
    if (!isOnThisMachine(j.body.deliver_to))
      return refused("delivery_refused", "The link does not lead to a public address.");
    let answer = null;
    let text = "";
    try {
      answer = await callOut(j.body.deliver_to, {
        method: "PUT",
        body: bytes,
        headers: { "user-agent": "Novitora-Deliveries/1", "content-type": type, ...(j.body.deliver_headers ?? {}) },
        signal: AbortSignal.timeout(LIMIT_MS),
      });
      text = await startOf(answer, 10_000);
    } catch {
      // Tried again below.
    }
    if (j.status !== "delivering") return;
    const { status = null } = answer ?? {};
    const code = codeIn(text);
    if (status >= 200 && status < 300) return settle("delivered");
    // The whole file went out before, and now the storage says that something is there.
    if (status === 412 && delivery.attempt_count > 1)
      return refused("delivery_unconfirmed", "The whole file went out, but no answer came back, so it may be there.");
    // The same start came again meanwhile, with a newer link.
    if (status >= 400 && j.body.deliver_to !== sentTo) return once();
    if (code && /Expired/.test(code)) return refused("delivery_link_expired", `The link had ended: ${code}.`);
    if (status !== null && status < 500 && status !== 408 && status !== 429)
      return refused(
        "delivery_refused",
        `Your storage answered ${status}${code ? ` ${code}` : ""}${status < 400 ? ". We do not follow redirects" : ""}.`,
      );
    const pause = PAUSES_MS[delivery.attempt_count - 1];
    if (pause === undefined)
      return refused(
        "delivery_unreachable",
        `Your storage did not take the file in three tries${code ? `: ${code}` : ""}.`,
      );
    j.timer = setTimeout(once, pause / SPEED);
  };
  once();
};
