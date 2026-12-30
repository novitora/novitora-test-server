// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/// <reference lib="esnext.disposable" />

/** For how many this mistake is: 1 when it is left out, `Infinity` for all from now on. */
export interface Times {
  times?: number;
}

/** One job that was started, as the test server saw it. */
export interface TestJob {
  id: string;
  tool: string;
  status: "queued" | "running" | "delivering" | "succeeded" | "failed" | "canceled";
  options: Record<string, unknown>;
  /** Whether the real API would have charged it. */
  paid: boolean;
  credits: number;
  /** The key it was started with: a second start with the same one makes no second job. */
  idempotency_key: string | null;
  reference: string | null;
  batch_id: string | null;
  error_code: string | null;
  inputs: { name: string; size: number | null }[];
  outputs: { name: string; size: number }[];
}

/** One call that came in. */
export interface TestCall {
  method: string;
  path: string;
  status: number | null;
  /** What became of the answer. */
  ended: "open" | "answered" | "dropped" | "cut" | "unanswered";
  idempotency_key: string | null;
  request_id: string;
  body_size: number;
  /** Milliseconds since the server started or was reset. */
  at_ms: number;
}

export interface TestServer extends AsyncDisposable {
  /** For `baseURL`: `http://127.0.0.1:<port>`. */
  readonly url: string;
  /** For `apiKey`. Made up: it works nowhere else. */
  readonly key: string;
  /** What this server signs webhooks with. */
  readonly webhookSecret: string;
  /** Every job so far, the first one first. */
  readonly jobs: TestJob[];
  /** Every call so far, the first one first. */
  readonly calls: TestCall[];

  /**
   * The next job of this tool fails with this code. A code that the tool never gives is refused, with a list of those it
   * can give. `at: "start"` refuses the start itself, before there is a job; that is also how `insufficient_credits`
   * comes when you name no `at`.
   */
  fail(tool: string, code: string, options?: Times & { at?: "start" | "job" }): void;
  /** The next start of this tool works, the job runs and is paid, and the answer gets lost on its way. */
  loseAnswer(tool: string, options?: Times): void;
  /** The next job of this tool takes so many seconds. */
  slow(tool: string, seconds: number, options?: Times): void;
  /** The next call hears 429 and "come back in so many seconds", 1 when it is left out. */
  limit(options?: Times & { seconds?: number }): void;
  /** The next webhook comes so many seconds late. */
  webhookLate(seconds: number, options?: Times): void;
  /** The next webhook comes twice, as the same event. */
  webhookTwice(options?: Times): void;
  /** The next two webhooks change places. */
  webhooksSwapped(options?: Times): void;
  /** Any other mistake, such as a download that breaks off. The list is in the repository, in docs/faults.md. */
  fault(fault: { do: string; [field: string]: unknown }): void;

  /** Forgets all jobs, calls and mistakes. */
  reset(): void;
  stop(): Promise<void>;
}

export interface TestServerOptions {
  /** Any free one when it is left out. */
  port?: number;
  /** How many times faster than at the API time runs: jobs, repeats of webhooks, links that end. 20 when it is left out. */
  speed?: number;
}

/** Starts the Novitora API on this machine. It needs no key and no network, and calls nobody outside this machine. */
export function startTestServer(options?: TestServerOptions): Promise<TestServer>;
