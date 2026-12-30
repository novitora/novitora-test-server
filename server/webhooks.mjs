// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import crypto from "node:crypto";
import http from "node:http";
import { stopped, whichStopped } from "./accounts.mjs";
import { DAY, has, iso, later, newId, nextNumber, now, SPEED, sleep } from "./basics.mjs";
import { callOut, isOnThisMachine } from "./call-out.mjs";
import { tools } from "./catalogue.mjs";
import { clean } from "./check-body.mjs";
import { address, Fail, near } from "./errors.mjs";
import { showJob } from "./jobs.mjs";
import { planForEvent } from "./on-purpose.mjs";
import { input, showBatch } from "./requests.mjs";

export const onlyHttps = (v, p) => {
  if (!v) return;
  const u = address(v);
  if (!u || u.username || u.password || (u.protocol !== "https:" && !isOnThisMachine(u)))
    throw new Fail(
      "invalid_option",
      `"${p}" must be a full address that starts with https://, without a name and password in it.`,
      p,
    );
}; // http only to this machine, for trying
/** The first three are what a webhook hears when it names none. */
export const JOB_EVENTS = ["job.succeeded", "job.failed", "job.canceled"];
export const EVENTS = [...JOB_EVENTS, "batch.finished", "batch.canceled"];
export const TRIES = [5, 60, 300, 1800, 7200, 21600, 43200];
export const TEST_TRIES = 2;
export const nextAt = new Map(); // the first try is at once, so a test key has three
export const turn = async (host) => {
  const at = Math.max(Date.now(), nextAt.get(host) || 0);
  nextAt.set(host, at + 50);
  if (at > Date.now()) await sleep(at - Date.now());
}; // one host gets at most 20 calls a second from all teams together: links, webhooks and token addresses alike
export const sign = (secret, id, ts, body) =>
  "v1," +
  crypto
    .createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${id}.${ts}.${body}`)
    .digest("base64");
// The second signature is made with a key pair: whoever checks it needs nothing secret. A fixed pair here, so that every start of this server has the same one.
export const PAIR = crypto.createPrivateKey({
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    crypto.createHash("sha256").update("the test server, nothing secret").digest(),
  ]),
  format: "der",
  type: "pkcs8",
});
export const PUBLIC_KEYS = [
  `whpk_${crypto.createPublicKey(PAIR).export({ format: "der", type: "spki" }).subarray(-32).toString("base64")}`,
];
export const signAll = (secrets, endpoint, id, ts, body) =>
  [
    ...secrets.map((s) => sign(s, id, ts, body)),
    "v2a," +
      crypto
        .sign(null, crypto.createHash("sha256").update(`${endpoint}.${id}.${ts}.${body}`).digest(), PAIR)
        .toString("base64"),
  ].join(" ");

// Signing in at the receiver's server, beside the signature
export const NEEDS = {
  none: [],
  basic: ["username", "password"],
  bearer: ["token"],
  api_key: ["header", "key"],
  oauth: ["token_url", "client_id", "client_secret"],
};
export const ALSO = { oauth: ["scope", "audience", "resource"] };
export const authHeader = (x) => (x.type === "none" ? null : x.type === "api_key" ? x.header : "Authorization");
export const showAuth = (x) => ({
  type: x.type,
  username: x.username ?? null,
  header: x.header ?? null,
  token_url: x.token_url ?? null,
  client_id: x.client_id ?? null,
  scope: x.scope ?? null,
  audience: x.audience ?? null,
  resource: x.resource ?? null,
});
export const cannotSignIn = (why, text = null, asked = 0) => {
  throw Object.assign(new Error(`We could not sign in: the token address ${why}.`), { signIn: true, text, asked });
};
// The start of what a server wrote back, for a person to read. An error page can repeat what we sent, so everything secret is blanked out first, however it is written, and only then it is cut
export const plain = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export const behind = (url, path) => {
  const u = new URL(url);
  const q = u.search.slice(1);
  const p = path && u.pathname.length > 1 ? u.pathname : "";
  return [
    ...(p ? [p + u.search, p, ...p.split("/").filter((s) => s.length > 15)].flatMap((s) => [s, plain(s)]) : []),
    ...(q ? [q, ...q.split(/[&=]/), ...u.searchParams.values()] : []),
  ];
}; // Zapier, Make and Slack put their secret into the path
export const written = (s) => [
  s,
  encodeURIComponent(s),
  new URLSearchParams({ x: s }).toString().slice(2),
  JSON.stringify(s).slice(1, -1),
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  Buffer.from(s).toString("base64"),
];
export const sent = (h, url, token) => {
  const x = h?.auth || {};
  return [
    x.password,
    x.token,
    x.key,
    x.client_secret,
    token,
    h?.token?.value,
    x.type === "basic" && Buffer.from(`${x.username}:${x.password}`).toString("base64"),
    ...[...behind(url, url !== h?.auth?.token_url), ...Object.values(h?.headers || {})].filter((s) => s.length > 3),
  ]
    .filter(Boolean)
    .flatMap(written)
    .sort((a, b) => b.length - a.length);
}; // shorter ones hide nothing, and would blank out half the text
export const readable = (t, h, url, token) => {
  for (const s of sent(h, url, token)) t = t.split(s).join("…");
  t = t
    .replace(/\b(basic|bearer)\s+[\w.~+/=-]{6,}/gi, "$1 …")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 500);
  return t && !t.includes("\ufffd") ? t : null;
};
/** The start of an answer, so that one without an end fills no memory. `all` has what came also when it breaks off. */
export const startOf = async (r, most, all = []) => {
  let n = 0;
  for await (const c of r.body || []) {
    all.push(c);
    if ((n += c.length) > most) break;
  }
  return Buffer.concat(all).toString("utf8");
};
export const words = async (r) => {
  const kind = r.headers.get("content-type");
  if (kind && !/^\s*(text\/|[\w.+-]+\/([\w.-]+\+)?(json|xml)\b)/i.test(kind)) {
    r.body?.cancel().catch(() => {});
    return "";
  }
  const all = [];
  try {
    await startOf(r, 16384, all);
  } catch {
    /* what came is enough */
  }
  return Buffer.concat(all).subarray(0, 16384).toString("utf8");
}; // only text, JSON or XML, and never more than 16 KB
export async function getToken(h, keep) {
  // OAuth 2.0 client credentials: the id and secret in the header first, the way every server must take it; once 400 or 401, in the body, and that is remembered for this sign-in
  const o = h.auth;
  const enc = (s) => new URLSearchParams({ x: s }).toString().slice(2);
  for (const inBody of "idInBody" in h ? [h.idInBody] : [false, true]) {
    const q = new URLSearchParams({
      grant_type: "client_credentials",
      ...Object.fromEntries(ALSO.oauth.filter((k) => o[k]).map((k) => [k, o[k]])),
      ...(inBody && { client_id: o.client_id, client_secret: o.client_secret }),
    });
    let r;
    let text;
    let x = null;
    await turn(new URL(o.token_url).host);
    try {
      r = await callOut(o.token_url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
        body: q.toString(),
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": "Novitora-Webhooks/1",
          ...(inBody
            ? {}
            : {
                authorization: `Basic ${Buffer.from(`${enc(o.client_id)}:${enc(o.client_secret)}`).toString("base64")}`,
              }),
        },
      });
      if (r.status !== 200) text = await words(r);
      else {
        text = await startOf(r, 65536);
        if (Buffer.byteLength(text) <= 65536)
          try {
            x = JSON.parse(text);
          } catch {
            /* no JSON: the message below says so */
          }
      }
    } catch (e) {
      cannotSignIn(e.name === "TimeoutError" ? "did not answer within 10 seconds" : "could not be reached");
    }
    if (/^[\x21-\x7e]+$/.test(x?.access_token ?? "")) {
      const life = /^\d+$/.test(String(x.expires_in ?? "")) ? Math.min(+x.expires_in, DAY) : 600;
      if (keep && h.auth === o) h.idInBody = inBody;
      return { value: x.access_token, until: Date.now() + (life - Math.min(60, life / 5)) * 1000 };
    }
    let said = null;
    try {
      said = JSON.parse(text)?.error;
    } catch {
      /* then only the number */
    }
    if (![400, 401].includes(r.status) || inBody || "idInBody" in h)
      cannotSignIn(
        `answered ${r.status}${typeof said === "string" && r.status !== 200 ? ` (${said.replace(/[^\x20-\x7e]/g, "").slice(0, 60)})` : r.status === 200 ? ' without an "access_token"' : ""}`,
        r.status === 200 ? null : text,
        mayWait(r),
      );
  }
}
export async function signIn(h, fresh) {
  // what goes into the headers, and whether the token was one we had kept
  const x = h?.auth;
  const as = (v) => ({ head: { Authorization: v } });
  if (!x || x.type === "none") return { head: {} };
  if (x.type === "api_key") return { head: { [x.header]: x.key } };
  if (x.type === "basic") return as(`Basic ${Buffer.from(`${x.username}:${x.password}`).toString("base64")}`);
  if (x.type === "bearer") return as(`Bearer ${x.token}`);
  if (!fresh && h.token?.until > Date.now())
    return { ...as(`Bearer ${h.token.value}`), token: h.token.value, kept: true };
  const token = fresh
    ? await getToken(h, false)
    : await (h.fetching ??= getToken(h, true)
        .then((t) => {
          if (h.auth === x) h.token = t;
          return t;
        })
        .finally(() => {
          if (h.auth === x) h.fetching = null;
        }));
  return { ...as(`Bearer ${token.value}`), token: token.value }; // one fetch at a time for one webhook
}
export const mayWait = (r) => {
  const s = r.headers.get("retry-after");
  const n = /^\d+$/.test(s || "") ? +s : (Date.parse(s) - Date.now()) / 1000;
  return [429, 503].includes(r.status) && n > 0 ? Math.min(n, 43200) : 0;
};
export async function callOnce(d, fresh = false, limit = 15000) {
  // one call, and what came of it. The 15 seconds begin when the token is there, and so does the time we show
  const h = d.hook;
  const owner = h || d.j.c.maker || d.j.c;
  const t0 = Date.now();
  const body = JSON.stringify({ ...d.event, data: d.sample || (d.j.counts ? showBatch(d.j) : showJob(d.j)) });
  const keys = h ? [h.secret, ...h.olds.filter((o) => o.until > t0).map((o) => o.secret)] : [owner.secret];
  let http_status = null;
  let error = null;
  let response_text = null;
  let asked = 0;
  let took = 0;
  let used = {};
  const post = async () => {
    used = await signIn(h, fresh);
    const from = Date.now();
    const ts = Math.floor(from / 1000);
    try {
      return await callOut(d.url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(limit),
        body,
        headers: {
          ...(h?.headers || {}),
          ...used.head,
          "content-type": "application/json",
          "user-agent": "Novitora-Webhooks/1",
          "webhook-id": d.event.id,
          "webhook-timestamp": String(ts),
          "webhook-signature": signAll(keys, h ? h.id : owner.endpoint, d.event.id, ts, body),
        },
      });
    } finally {
      took = (Date.now() - from) / 1000;
    }
  };
  try {
    let r = await post();
    if (r.status === 401 && used.kept) {
      h.token = null;
      r = await post();
    }
    http_status = r.status;
    asked = mayWait(r);
    if (r.ok) r.body?.cancel().catch(() => {});
    else {
      error =
        `Your server answered ${r.status} ${http.STATUS_CODES[r.status] || ""}`.trim() +
        (r.status < 400 ? ". We do not follow redirects." : ".");
      response_text = readable(await words(r), h, d.url, used.token);
    }
  } catch (e) {
    // a new token only when the old one was one we had kept
    error = e.signIn
      ? e.message
      : e.name === "TimeoutError"
        ? `No answer within ${limit / 1000} seconds.`
        : "Could not connect.";
    if (e.signIn) {
      asked = e.asked;
      took = 0;
      response_text = e.text ? readable(e.text, h, h.auth.token_url) : null;
    }
  }
  return {
    asked,
    seen: { sent_at: iso(t0), http_status, error_message: error, response_text, duration_seconds: took },
  };
}
export const hears = (h, j) => (h.by ? h.by === j.by : !h.person || h.person === j.person); // an app's webhook: that app's jobs; a personal key's: what this person started; a team key's: all
export const say = (a, j, event, hook, url) => {
  const d = {
    n: nextNumber(),
    id: newId("dlv"),
    event,
    j,
    hook,
    url,
    status: "pending",
    attempts: [],
    tries: 0,
    turn: 0,
    next: now(),
    created: now(),
  };
  a.deliveries.unshift(d);
  const plan = planForEvent();
  if (plan) goWrong(a, d, plan);
  else attempt(a, d);
  return d;
};
/** The event that waits until the next one has gone out before it. */
let held = null;
const HELD_MS = 5000;
const letGo = () => {
  if (!held) return null;
  const { a, d, timer } = held;
  clearTimeout(timer);
  held = null;
  return attempt(a, d);
};
const goWrong = async (a, d, { word, ms, isFirst }) => {
  if (word === "webhook_late") {
    d.next = iso(Date.now() + ms);
    d.timer = setTimeout(() => attempt(a, d), ms);
  } else if (word === "webhook_twice") {
    await attempt(a, d);
    if (d.status === "delivered") d.attempts.unshift((await callOnce(d)).seen);
  } else if (isFirst) {
    held = { a, d, timer: setTimeout(letGo, HELD_MS) }; // no second one came
  } else {
    await attempt(a, d);
    await letGo();
  }
};
export function tellBatch(batch) {
  const a = batch.c.a;
  const event = (batch.event = { id: newId("evt"), type: `batch.${batch.status}`, timestamp: batch.finished });
  if (!batch.keyOff) for (const address of batch.hooks) say(a, batch, event, null, address);
  for (const h of a.hooks.values())
    if (h.enabled && fitting(h, event.type, batch.tool) && hears(h, batch)) say(a, batch, event, h, h.url);
}
export function tell(j) {
  if (j.batch && !j.hooks.length) return; // a batch tells once, at its end
  const a = j.c.a;
  const event = (j.event = { id: newId("evt"), type: `job.${j.status}`, timestamp: j.finished });
  if (!j.keyOff) for (const u of j.hooks) say(a, j, event, null, u); // nobody calls the address of a key that lost its access
  if (j.batch) return;
  for (const h of a.hooks.values())
    if (h.enabled && fitting(h, event.type, j.tool) && hears(h, j)) say(a, j, event, h, h.url);
}
export const fitting = (h, type, tool) => h.events.includes(type) && (!h.tools || h.tools.includes(tool));
export const fails = new Map(); // a webhook, or for one team the whole host of a job's own webhook_url -> failures in a row, and until when it rests
export const forget = () => {
  clearTimeout(held?.timer);
  held = null;
  fails.clear();
  nextAt.clear();
};
export const placeOf = (a, d) => (d.hook ? `webhook ${d.hook.id}` : `host ${a.id} ${new URL(d.url).host}`);
export function stopTries(a, h, why, which = () => true) {
  for (const d of a.deliveries)
    if (d.hook === h && d.status === "pending" && !d.sample && which(d)) {
      clearTimeout(d.timer);
      d.ended = true;
      if (!d.busy) d.turn++;
      d.status = "failed";
      d.next = null;
      d.why = why;
    }
} // a call that is on its way may still arrive
export const FOR_GOOD = {
  person_lost_access: "It told about the jobs of a person who has left the team or may no longer make keys",
  app_disconnected: "It told about the jobs of an app that was disconnected",
};
export function off(a, h, why) {
  h.enabled = false;
  h.why = why;
  stopTries(a, h, "The webhook was switched off.");
}
export function startCounting(h) {
  fails.delete(`webhook ${h.id}`);
  h.badSince = null;
  h.lost = 0;
}
export function giveUp(a, d) {
  const h = d.hook;
  d.status = "failed";
  d.next = null;
  if (h?.enabled && ++h.lost >= 2 && h.badSince && Date.now() - h.badSince >= (5 * DAY * 1000) / SPEED)
    off(a, h, "failing");
} // every try failed for five days, and at least two events were given up
export async function attempt(a, d) {
  if (d.hook) d.url = d.hook.url;
  const mine = d.turn;
  const h = d.hook;
  const place = placeOf(a, d);
  const rest = fails.get(place);
  const stop = (why = null) => {
    d.status = "failed";
    d.next = null;
    d.paced = false;
    d.why = why;
  };
  if (d.j.gone || (h && (h.gone || !h.enabled)))
    return stop(h?.gone ? "The webhook was removed." : "The webhook was switched off.");
  if (stopped(a, h || d.j)) return stop(`We have stopped this ${whichStopped(a)}.`);
  if (Date.now() - Date.parse(d.created) > (DAY * 1000) / SPEED && !d.byHand) {
    d.paced = false;
    d.why = "Its 24 hours were over.";
    return giveUp(a, d);
  }
  if (!d.byHand && rest?.until > Date.now()) {
    d.paced = false;
    d.next = iso(rest.until);
    d.timer = setTimeout(() => attempt(a, d), rest.until - Date.now());
    return;
  } // by hand it goes at once
  if (!d.paced) {
    await turn(new URL(d.url).host);
    if (mine !== d.turn) return;
    d.paced = true;
    return attempt(a, d);
  }
  d.paced = false; // while it waited its turn, the address may have changed or gone to rest
  const trial = !!rest?.until;
  if (trial) rest.until = Date.now() + 20000; // the rest is over: this one call tries the address, the others wait for how it ends
  d.busy = true;
  const { seen, asked } = await callOnce(d);
  d.busy = false;
  d.attempts.unshift(seen);
  if (d.byHand) d.byHand = false;
  else d.tries++;
  d.next = null; // sending again by hand uses up none of the automatic tries
  if (mine !== d.turn) return;
  const s = seen.http_status;
  const ok = s >= 200 && s < 300;
  const alive = s !== null && s < 500; // it was sent again by hand meanwhile
  if (ok || (trial && !h && alive)) fails.delete(place);
  else {
    const f = fails.get(place) || { n: 0, busy: 0, until: 0 };
    const pause = Date.now() + 600000 / SPEED;
    if (s === 409 && h) f.busy++;
    if (s === 429 || (!h && alive) || (s === 409 && f.busy < 100)) {
      if (trial) f.until = pause;
    } else {
      if (s !== 409) f.n++;
      f.until = f.n >= 20 || f.busy >= 100 ? pause : 0;
    }
    fails.set(place, f);
  } // 20 in a row without success: 10 minutes of rest, then one try. 429 says "not now" and never counts; 409 only from the 100th in a row
  if (ok) {
    d.status = "delivered";
    if (h) {
      h.badSince = null;
      h.lost = 0;
    }
    return;
  }
  if (h) h.badSince ??= Date.now();
  const over = s === 410 && (!h || h.url === d.url);
  if (over && h) off(a, h, "gone"); // from an address it has left meanwhile, 410 says nothing about the new one
  if (d.ended || over) return stop(over ? null : d.why);
  const wait = TRIES.slice(0, a.test ? TEST_TRIES : TRIES.length)[Math.max(0, d.tries - 1)];
  if (!wait) return giveUp(a, d);
  const pause = Math.max(wait * (1 + Math.random() / 10), asked);
  d.next = later(pause);
  d.timer = setTimeout(() => attempt(a, d), (pause * 1000) / SPEED); // up to a tenth later, so calls do not come all at once
}
export const showHook = (h, secret) => ({
  id: h.id,
  url: h.url,
  events: h.events,
  tools: h.tools || [],
  auth: showAuth(h.auth),
  header_names: Object.keys(h.headers),
  owner: h.app ? "app" : h.person ? "person" : "team",
  url_set_by: h.setter,
  enabled: h.enabled,
  disabled_reason: h.why,
  secret: secret ? h.secret : null,
  old_secret_until: h.olds.some((o) => o.until > Date.now()) ? iso(Math.max(...h.olds.map((o) => o.until))) : null,
  created_at: h.created,
});
export const showDelivery = (d) => ({
  id: d.id,
  event_id: d.event.id,
  event_type: d.event.type,
  job_id: d.sample || d.j.counts ? null : d.j.id,
  batch_id: d.j?.counts ? d.j.id : null,
  webhook_id: d.hook?.id ?? null,
  host: new URL(d.url).host,
  status: d.status,
  attempts: d.attempts.slice(0, 20),
  attempt_count: d.attempts.length,
  error_message: d.why ?? null,
  next_attempt_at: d.next,
  created_at: d.created,
});
export const NOT_YOURS =
  /^(host|connection|content-.*|transfer-encoding|te|trailer|upgrade|expect|proxy-.*|user-agent|webhook-.*|forwarded|via|x-forwarded-.*|x-original-.*|x-rewrite-url|.*-ip|.*clientip|x-http-method|x-method-override|x-http-method-override)$/i;
export function goodHeaders(h, most, at = "headers") {
  const names = new Set();
  for (const [n, v] of Object.entries(h || {})) {
    const param = at === "headers" ? `headers.${n}` : at;
    if (names.has(n.toLowerCase())) throw new Fail("invalid_option", `The header "${n}" stands there twice.`, param);
    names.add(n.toLowerCase());
    if (NOT_YOURS.test(n) || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(n))
      throw new Fail("invalid_option", `We cannot send the header "${n}".`, param);
    if (typeof v !== "string" || v.length > most || /[^\t\x20-\x7e]/.test(v))
      throw new Fail(
        "invalid_option",
        `The value of the header "${n}" must be plain text (ASCII) in one line, up to ${most} characters.`,
        param,
      );
  }
}
export function goodAuth(v) {
  if (typeof v === "string")
    try {
      v = JSON.parse(v);
    } catch {
      /* the next line says it */
    }
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Fail("invalid_option", '"auth" must be a JSON object.', "auth");
  const bad = (code, m, k) => {
    throw new Fail(code, m, `auth.${k}`);
  };
  let x;
  try {
    x = clean(input("WebhookAuthInput"), v, '"auth"');
  } catch (e) {
    if (e.body?.param) e.body.param = `auth.${e.body.param}`;
    throw e;
  }
  for (const k of NEEDS[x.type])
    if (!(k in x)) bad("missing_option", `"auth" with the type "${x.type}" needs "${k}".`, k);
  for (const k of Object.keys(x)) {
    if (k !== "type" && ![...NEEDS[x.type], ...(ALSO[x.type] || [])].includes(k))
      bad("invalid_option", `"${k}" does not belong to the type "${x.type}". Leave it out.`, k);
    if (/[\u0000-\u001f\u007f]/.test(x[k])) bad("invalid_option", `"${k}" cannot hold a line break.`, k);
    if (["token", "key"].includes(k) && /[^\x20-\x7e]/.test(x[k]))
      bad("invalid_option", `"${k}" must be plain text (ASCII).`, k);
  }
  if (x.username?.includes(":"))
    bad("invalid_option", '"username" cannot hold a colon: it ends there in such a sign-in.', "username");
  if (/^bearer\s/i.test(x.token || "")) bad("invalid_option", "Leave out the word Bearer. We write it.", "token");
  if (x.header) goodHeaders({ [x.header]: x.key }, 8192, "auth.header");
  onlyHttps(x.token_url, "auth.token_url");
  return x;
}
export function apart(auth, headers) {
  const n = authHeader(auth);
  const twice = n && Object.keys(headers).find((k) => k.toLowerCase() === n.toLowerCase());
  if (twice)
    throw new Fail(
      "invalid_option",
      `"auth" sends the header "${n}" already. Leave it out of "headers".`,
      `headers.${twice}`,
    );
}
export function hookInput(name, b, who, how) {
  // "auth" has rules of its own, so it is checked apart
  const s = input(name);
  const { auth, ...rest } = b && typeof b === "object" && !Array.isArray(b) ? b : {};
  const x = clean(
    { ...s, properties: Object.fromEntries(Object.entries(s.properties).filter(([k]) => k !== "auth")) },
    b && typeof b === "object" && !Array.isArray(b) ? rest : b,
    who,
    how,
  );
  if (auth != null && auth !== "") x.auth = goodAuth(auth);
  goodHook(x);
  return x;
}
export function goodHook(x) {
  onlyHttps(x.url, "url");
  goodHeaders(x.headers, 2048);
  for (const e of x.events || [])
    if (!EVENTS.includes(e))
      throw new Fail(
        "invalid_option",
        `"events" has a value we do not know: "${e}". Use: ${EVENTS.join(", ")}.`,
        "events",
      );
  for (const n of x.tools || [])
    if (!has(tools, n))
      throw new Fail("invalid_option", `There is no tool "${n}".${near(n, Object.keys(tools))}`, "tools");
}
