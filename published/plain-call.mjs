// One conversion with nothing of ours but the API itself: no package, only what Node.js brings.
// When this fails too, no package is at fault. Used by run.mjs.
import { randomUUID } from "node:crypto";

const SAMPLE = "https://novitora.com/samples/invoice.docx";
const ENDED = new Set(["succeeded", "failed", "canceled"]);

/** Resolves to `null` when the API works, else to `{ reason, error }`. Never throws. */
export async function plainCall({ key, api = "https://api.novitora.com", within = 180_000 }) {
  const signal = AbortSignal.timeout(within);
  const headers = { Authorization: `Bearer ${key}` };
  const ask = async (path, options = {}) => {
    const answer = await fetch(new URL(path, api), { ...options, headers: { ...headers, ...options.headers }, signal });
    if (answer.ok) return answer;
    const code = await answer.json().then(
      (body) => String(body?.error?.code),
      () => "no reason",
    );
    throw Object.assign(new Error(`${answer.status} ${code}`), { reason: answer.status === 429 ? "limit" : "api" });
  };
  try {
    let job = await ask("/v1/tools/convert?wait=30", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ file: SAMPLE, to: "pdf" }),
    }).then((answer) => answer.json());
    while (!ENDED.has(job.status)) {
      const answer = await ask(`/v1/jobs/${encodeURIComponent(job.id)}?wait=30`);
      job = await answer.json();
      if (!ENDED.has(job.status)) await new Promise((done) => setTimeout(done, 1000));
    }
    if (job.status !== "succeeded")
      return { reason: "api", error: `the job ended as ${job.status}: ${job.error?.code}` };
    const result = await ask(`/v1/jobs/${encodeURIComponent(job.id)}/content`);
    const bytes = Buffer.from(await result.arrayBuffer());
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return { reason: "api", error: "the result is no PDF" };
    return null;
  } catch (error) {
    return { reason: error.reason ?? "api", error: `${error.name}: ${error.cause?.code ?? error.message}` };
  }
}
