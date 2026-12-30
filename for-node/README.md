# Novitora test server

The [Novitora API](https://novitora.com/docs/api) on your own machine, for your tests. It needs no key, no network and no
money, and it makes mistakes when you ask for them: a locked PDF, an answer that gets lost, a webhook that comes twice.

## Install

```sh
npm install --save-dev @novitora/test-server
```

Node.js 22.21 or later. It has no dependencies.

## A test

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { Novitora } from "@novitora/sdk";
import { startTestServer } from "@novitora/test-server";

test("an invoice becomes a PDF", async () => {
  await using server = await startTestServer();
  const novitora = new Novitora({ apiKey: server.key, baseURL: server.url });

  const invoice = new File(["the bytes of a Word file"], "invoice.docx");
  const job = await novitora.run("convert", { file: invoice, to: "pdf" });

  assert.equal(job.outputs[0].name, "invoice.pdf");
  assert.equal(server.jobs.length, 1);
});
```

`await using` stops the server at the end of the test. It needs Node.js 24. On Node.js 22 write
`const server = await startTestServer()`, and call `await server.stop()` at the end. It works in Vitest, Jest and every other
test runner too, and several servers can run side by side.

## A bad day

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { JobFailedError, Novitora } from "@novitora/sdk";
import { startTestServer } from "@novitora/test-server";

test("a locked PDF", async () => {
  await using server = await startTestServer();
  const novitora = new Novitora({ apiKey: server.key, baseURL: server.url });
  const report = new File(["the bytes of a PDF"], "report.pdf");

  server.fail("compress-pdf", "password_required");
  await assert.rejects(novitora.run("compress-pdf", { file: report }), (error) => {
    return error instanceof JobFailedError && error.code === "password_required";
  });
});

test("a lost answer is not paid twice", async () => {
  await using server = await startTestServer();
  const novitora = new Novitora({ apiKey: server.key, baseURL: server.url });
  const report = new File(["the bytes of a PDF"], "report.pdf");

  server.loseAnswer("compress-pdf");
  await novitora.run("compress-pdf", { file: report });

  assert.equal(server.calls.filter(({ method }) => method === "POST").length, 2);
  assert.equal(server.jobs.filter(({ paid }) => paid).length, 1);
});
```

| You write                                     | What happens                                               |
| --------------------------------------------- | ---------------------------------------------------------- |
| `server.fail("convert", "password_required")` | The next job of this tool fails with this code             |
| `server.loseAnswer("convert")`                | The next start works and is paid, and its answer gets lost |
| `server.slow("convert", 20)`                  | The next job takes 20 seconds                              |
| `server.limit()`                              | The next call hears `429` and "come back in a second"      |
| `server.webhookLate(5)`                       | The next webhook comes 5 seconds late                      |
| `server.webhookTwice()`                       | The next webhook comes twice                               |
| `server.webhooksSwapped()`                    | The next two webhooks change places                        |

`{ times: 3 }` as the last value makes it three times, `{ times: Infinity }` always. A code that a tool never gives is
refused, with a list of those it can give, so a slip in a test doesn't stay hidden.

`server.jobs` and `server.calls` tell afterwards what came in: how many jobs would have been paid, what they would have
cost, and with which repeat key each was started. `server.reset()` forgets everything.

## Webhooks

They come signed, as from the real API. `server.webhookSecret` is the secret that checks them.

```js
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { Novitora, verifyWebhook } from "@novitora/sdk";
import { startTestServer } from "@novitora/test-server";

test("an order is marked as done once, also when the webhook comes twice", async () => {
  await using server = await startTestServer();
  const novitora = new Novitora({ apiKey: server.key, baseURL: server.url });

  let calls = 0;
  const done = new Map();
  const shop = createServer(async (request, response) => {
    const body = (await request.toArray()).join("");
    const event = await verifyWebhook(body, request.headers, { secret: server.webhookSecret });
    done.set(event.id, event.data.reference);
    response.end();
    if (++calls === 2) shop.emit("both");
  }).listen(0);
  await once(shop, "listening");

  server.webhookTwice();
  await novitora.start("convert", {
    file: new File(["the bytes of a Word file"], "invoice.docx"),
    to: "pdf",
    reference: "order-1042",
    webhook_url: `http://localhost:${shop.address().port}/novitora`,
  });
  await once(shop, "both");
  shop.close();

  assert.deepEqual([...done.values()], ["order-1042"]);
});
```

## In a build at GitHub

There is nothing to set up: no secret and no service. The test starts the server itself.

```yaml
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npm test
```

## What it does not do

**It converts nothing.** Every result is a small example of its format, the same one each time. It opens, so a program
that reads the result goes on. Whether your own file converts well shows only the real API: a free
[test key](https://novitora.com/docs/api) runs real jobs with our sample files.

- A link to another machine is not opened. It counts as a file with that name.
- A camera's raw file (`arw`, `cr2`, `dng`, `nef`, `orf`, `raf`, `rw2`) has no example: that result does not open.
- Time runs 20 times faster, so a job takes a twentieth of a second, and a webhook that you refused comes again soon.
  `startTestServer({ speed: 1 })` makes it as slow as the real one.
- It counts no calls a minute. `server.limit()` shows you what a limit looks like.
- It answers this machine only and calls nobody outside it.

Everything else is meant to be as at the real API: the tools and their options, prices, errors, repeat keys, batches,
passes and test keys. Once a week we send both the same calls and compare the answers. Does something differ? Please
[tell us](https://github.com/novitora/novitora-test-server/issues).

## Other languages

- **Python:** [`novitora-test-server`](https://pypi.org/project/novitora-test-server/) has a fixture for pytest.
- **All others:** the container, with the same mistakes through one address.

```sh
docker run -p 127.0.0.1:8787:8787 ghcr.io/novitora/novitora-test-server
curl http://localhost:8787/_faults -d '{ "do": "fail_job", "tool": "convert", "code": "password_required" }'
```

Keep the `127.0.0.1`. Without it Docker opens the port to your whole network, and the server calls back to your computer.

Every other mistake, such as a download that breaks off in the middle, is in
[docs/faults.md](https://github.com/novitora/novitora-test-server/blob/main/docs/faults.md). In JavaScript
`server.fault({ … })` takes the same.

## License

MIT
