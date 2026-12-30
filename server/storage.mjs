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

/** What no customer can have us send: we set it ourselves, or it would change the request. */
const NOT_YOURS =
  /^(host|connection|keep-alive|content-.*|transfer-encoding|te|trailer|upgrade|expect|proxy-.*|user-agent|webhook-.*|forwarded|via|x-forwarded-.*|x-original-.*|x-rewrite-url|.*-ip|.*clientip|x-http-method|x-method-override|x-http-method-override)$/;
/** What an upload link is often signed with. */
const OF_THE_FILE = ["content-type", "content-disposition", "content-encoding", "content-language"];

/** Whether the time is over that an upload link was signed for, as far as the link itself says it. */
const hasEnded = (link) => {
  const { searchParams } = new URL(link);
  const [, y, mo, d, h, mi, s] =
    /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(searchParams.get("X-Amz-Date") ?? "") ?? [];
  if (!y) return false;
  return Date.UTC(y, mo - 1, d, h, mi, s) + Number(searchParams.get("X-Amz-Expires")) * 1000 < Date.now();
};

/** What can be seen to go wrong before any work is done. */
export const goodStorage = (link, headers) => {
  const no = (message, param = "deliver_to") => {
    throw new Fail("invalid_option", message, param);
  };
  const refused = (why) => no(`${why}. "deliver_to" takes an upload link that works over the internet.`);
  try {
    onlyHttps(link, "deliver_to");
  } catch {
    refused("The address must start with https://");
  }
  const { pathname, hostname, searchParams } = new URL(link);
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname))
    refused("The address points inside a private network");
  if (/(^|\.)novitora(files)?\.com$/.test(hostname)) refused("The address points at Novitora itself");
  if (pathname.endsWith("/")) no("The link leads to a folder. Sign one for a file.");
  if (searchParams.has("sp") && !/[wc]/.test(searchParams.get("sp"))) no("The link may only read.");
  if (hasEnded(link)) no("The link has ended already.");
  const names = Object.keys(headers).map((name) => name.toLowerCase());
  const about = (message) => no(message, "deliver_headers");
  if (names.length > 10) about('"deliver_headers" takes at most 10 headers.');
  for (const [name, value] of Object.entries(headers)) {
    const small = name.toLowerCase();
    if (!/^[\w!#$%&'*+.^`|~-]{1,100}$/.test(name)) about('A name in "deliver_headers" cannot be the name of a header.');
    if (NOT_YOURS.test(small) && !OF_THE_FILE.includes(small))
      about(`"deliver_headers" cannot hold "${small}": we set it ourselves, or it would change the request.`);
    if (typeof value !== "string" || value.length > 8192 || !/^[\x20-\x7e]*$/.test(value))
      about(`The header "${small}" in "deliver_headers" must be plain ASCII text in one line.`);
    if (names.indexOf(small) !== names.lastIndexOf(small)) about(`"deliver_headers" names "${small}" twice.`);
  }
  const missing = (searchParams.get("X-Amz-SignedHeaders") ?? "")
    .split(";")
    .find((name) => name && name !== "host" && name !== "content-type" && !names.includes(name));
  if (missing)
    about(
      `The upload link was signed with the header "${missing}". Send it in "deliver_headers", just as you signed it.`,
    );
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
  const linkEnded = () =>
    refused(
      "delivery_link_expired",
      "The upload link had ended when the result was ready, or it had been used before. Make a new one for each job, and let it live longer.",
    );
  const once = async () => {
    if (j.keyOff) return settle("skipped");
    if (hasEnded(j.body.deliver_to)) return linkEnded();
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
    if (j.keyOff) return settle("skipped");
    const { status = null } = answer ?? {};
    const code = codeIn(text);
    const answered =
      status === null ? "the connection broke" : `it answered ${[status, code].filter(Boolean).join(" ")}`;
    if (status >= 200 && status < 300) return settle("delivered");
    // The whole file went out before, and now the storage says that something is there.
    if (status === 412 && delivery.attempt_count > 1)
      return refused(
        "delivery_unconfirmed",
        "The whole result went out, but the storage never said that it has it. Check there first. If it is missing, take it from the job.",
      );
    // The same start came again meanwhile, with a newer link.
    if (status >= 400 && j.body.deliver_to !== sentTo) return once();
    if (code && /Expired/.test(code)) return linkEnded();
    if (status !== null && status < 500 && status !== 408 && status !== 429)
      return refused(
        "delivery_refused",
        status < 400
          ? `The upload link leads on to another address: ${answered}. Sign it for the storage's own address.`
          : `The storage refused the result: ${answered}. Check how the link was signed, and what it may do.`,
      );
    const pause = PAUSES_MS[delivery.attempt_count - 1];
    if (pause === undefined)
      return refused(
        "delivery_unreachable",
        `The storage did not take the result in ${PAUSES_MS.length + 1} tries. The last time ${answered}. Take it from the job instead.`,
      );
    j.timer = setTimeout(once, pause / SPEED);
  };
  once();
};
