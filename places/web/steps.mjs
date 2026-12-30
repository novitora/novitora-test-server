// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What a customer's page or function does with our library where there is no disk. Used by page.mjs and worker.mjs, has no
// usage of its own. It takes one scenario of the suite and gives back what drivers/node.mjs prints.
const known = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const toText = (bytes) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
};
const toBytes = (text) => Uint8Array.from(atob(text), (one) => one.charCodeAt(0));

/** `files` holds the files of the scenario as Base64; `saved` in the answer holds what was downloaded in the same way. */
export const takeThrough = async ({ Novitora, NovitoraError, verifyWebhook }, { base_url, key, run, files }) => {
  const saved = [];
  let job;
  let events;
  const input = () =>
    known({ file: files[run.file] && new File([toBytes(files[run.file])], run.file), to: run.to, ...run.options });
  const steps = {
    run: async (novitora) => {
      job = await novitora.run(run.tool, input());
    },
    save: async (novitora) => {
      const one = await novitora.download(job);
      saved.push({ name: one.name, bytes: toText(await one.bytes()) });
    },
    check_webhook: async () => {
      const { body, headers, with: how, now } = run.message;
      const event = await verifyWebhook(
        body,
        headers,
        known({
          secret: how.secret,
          publicKeys: how.public_keys,
          endpointId: how.endpoint_id,
          tolerance: how.tolerance,
          now: now ?? undefined,
        }),
      );
      events = [{ id: event.id, type: event.type }];
    },
  };
  try {
    // Checking a webhook needs no client, and so no key.
    const novitora = run.tool && new Novitora({ apiKey: key, baseURL: base_url });
    for (const step of run.do ?? (run.save_to ? ["run", "save"] : ["run"])) {
      if (!steps[step]) throw new Error(`this driver has no step "${step}"`);
      await steps[step](novitora);
    }
    return { ends: "ok", job: job?.id, job_status: job?.status, events, saved };
  } catch (error) {
    return {
      ends: "error",
      error: error?.name,
      is_ours: error instanceof NovitoraError,
      code: error?.code,
      status: error?.status,
      message: String(error?.message),
      job: error?.job?.id ?? job?.id,
      saved,
    };
  }
};
