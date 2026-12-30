// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// CommonJS, so that `require` and `import` get the same one, also in test programs that know no `import`.
const { join } = require("node:path");
const { MessageChannel, receiveMessageOnPort, Worker } = require("node:worker_threads");

const KEY = "nvt_live_eu_demo";
const LONGEST_ANSWER_MS = 10_000;

/** What the server does not know, it refuses: a word that is spelled wrong must not do nothing. */
const withTimes = ({ times = 1, ...others } = {}) => ({ ...others, times });

class TestServer {
  #worker;
  #port;
  #done;
  #isStopped = false;

  constructor(worker, port, done, { port: number, webhookSecret }) {
    this.#worker = worker;
    this.#port = port;
    this.#done = done;
    this.url = `http://127.0.0.1:${number}`;
    this.key = KEY;
    this.webhookSecret = webhookSecret;
  }

  /** Asks the thread and waits for its answer, so that a mistake is in place before the next line runs. */
  #ask(method, path, body) {
    if (this.#isStopped) throw new Error("This test server was stopped.");
    Atomics.store(this.#done, 0, 0);
    this.#port.postMessage({ method, path, body });
    if (Atomics.wait(this.#done, 0, 0, LONGEST_ANSWER_MS) === "timed-out")
      throw new Error("The test server does not answer.");
    const { value, error } = receiveMessageOnPort(this.#port).message;
    if (error !== undefined) throw new Error(error);
    return value;
  }

  get jobs() {
    return this.#ask("GET", "/_jobs");
  }
  get calls() {
    return this.#ask("GET", "/_calls");
  }

  fault(fault) {
    const isForAll = fault?.times === Number.POSITIVE_INFINITY; // which JSON cannot say
    this.#ask("POST", "/_faults", isForAll ? { ...fault, times: 0 } : fault);
  }
  fail(tool, code, { at, ...options } = {}) {
    this.fault({ do: "fail_job", tool, code, ...withTimes(options), ...(at && { at }) });
  }
  loseAnswer(tool, options) {
    this.fault({ do: "lose_answer", tool, ...withTimes(options) });
  }
  slow(tool, seconds, options) {
    this.fault({ do: "slow_job", tool, seconds, ...withTimes(options) });
  }
  limit({ seconds = 1, ...options } = {}) {
    this.fault({ do: "limit", seconds, ...withTimes(options) });
  }
  webhookLate(seconds, options) {
    this.fault({ do: "webhook_late", seconds, ...withTimes(options) });
  }
  webhookTwice(options) {
    this.fault({ do: "webhook_twice", ...withTimes(options) });
  }
  webhooksSwapped(options) {
    this.fault({ do: "webhook_order", ...withTimes(options) });
  }

  reset() {
    this.#ask("POST", "/_reset");
  }
  async stop() {
    this.#isStopped = true;
    this.#port.close();
    await this.#worker.terminate();
  }
  [Symbol.asyncDispose]() {
    return this.stop();
  }
}

const startTestServer = async ({ port = 0, speed, ...others } = {}) => {
  const [unknown] = Object.keys(others);
  if (unknown) throw new TypeError(`startTestServer() takes "port" and "speed", not "${unknown}".`);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new TypeError('"port" is a number from 0 to 65535.');
  if (speed !== undefined && !(speed > 0 && speed <= 10_000))
    throw new TypeError('"speed" is a number above 0, up to 10000.');
  const { port1, port2 } = new MessageChannel();
  const done = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(join(__dirname, "worker.mjs"), {
    workerData: { port: port2, done, options: { port, ...(speed && { speed }) } },
    transferList: [port2],
    // Nothing of the program around it: no loader, no proxy, no key.
    env: {},
    execArgv: [],
  });
  const { value, error } = await new Promise((resolve, reject) => {
    worker.once("error", reject);
    port1.once("message", resolve);
  });
  if (error !== undefined) {
    await worker.terminate();
    throw new Error(`The test server did not start: ${error}`);
  }
  worker.removeAllListeners("error");
  worker.on("error", (reason) => console.error("The Novitora test server broke:", reason));
  // A test that forgets to stop it ends all the same.
  worker.unref();
  port1.unref();
  return new TestServer(worker, port1, done, value);
};

module.exports = { startTestServer };
