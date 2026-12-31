# Novitora test server

A server that acts like the [Novitora API](https://novitora.com/docs/api) and makes mistakes on demand, and the list of
scenarios that every Novitora package has to survive: the libraries for Node.js and Python, the command line and the
GitHub Action.

It needs no account and no key, converts nothing, and talks to nobody.

## For your own tests

You need nothing from this page. The server comes ready to use:

| For                  | Get it                                                                                |
| -------------------- | ------------------------------------------------------------------------------------- |
| Node.js, Bun, Deno   | `npm install --save-dev @novitora/test-server`, then [its README](for-node/README.md) |
| pytest               | `pip install novitora-test-server`, then [its README](for-python/README.md)           |
| every other language | `docker run -p 127.0.0.1:8787:8787 ghcr.io/novitora/novitora-test-server`             |

[The docs](https://novitora.com/docs/api/test-server) show a unit test, a webhook, a bad day and a build at GitHub. The rest
of this page is for people who work on the server or on one of our packages.

## The server

Node.js 24 or newer. Nothing to install.

```sh
node server/main.mjs 8080        # port; a second number makes every job so many times faster
```

It prints its address and a key that works there, and nowhere else. Point any client to it:

```sh
export NOVITORA_BASE_URL=http://127.0.0.1:8080 NOVITORA_API_KEY=nvt_live_eu_demo
```

What a file does stands in its first line: `novitora-test: broken` fails, `slow` takes a while, `3-pages` has three
pages, `300000-bytes` gives a result of that size. An empty word is an ordinary file. The most is
5,000 pages, and 64 MB for all results of a job.

[docs/faults.md](docs/faults.md) lists the mistakes you can ask for: lost answers, broken downloads, silence, redirects,
web pages in the place of an answer, and more.

## The scenarios

```sh
node suite/prepare.mjs           # fetches the published packages into packages/
node suite/start.mjs             # takes all five clients through every scenario
```

The second command needs Docker. It runs in a container without a network, takes about four minutes and ends with 0 when
nothing is red but what stands in `known-red.json`.

| Option                |                                                             |
| --------------------- | ----------------------------------------------------------- |
| `--client node,cli`   | These clients: `node`, `python`, `asyncio`, `cli`, `action` |
| `--only lost,webhook` | The scenarios with one of these words in their name         |
| `--not more-than-4`   | Without the scenarios with one of these words in their name |
| `--short`             | The short list, a few seconds                               |
| `--told`              | With the log on, and a listener that throws at every event  |
| `--packages <folder>` | Other packages than those in `packages/`                    |
| `--server <folder>`   | Another test server than `server/`; the judge stays         |
| `--json`              | One line of JSON for each scenario                          |

`node suite/prepare.mjs --from <folder> --to <folder>` takes packed files instead of published ones: what `npm pack` and
`python -m build` make. The suite always tries what a customer gets, never a source folder.

**One scenario in full,** with every call and every file:

```sh
node suite/start.mjs --script show.mjs --client cli --only start-answer-lost-once
```

### It never talks to the real API

A driver takes a whole address, `http://127.0.0.1:<port>`, and refuses everything else. On Linux the suite refuses to run
where a network can be reached. On macOS and Windows it refuses while one of these three names leads anywhere but to the
computer itself, so block them first, in `/etc/hosts` or `C:\Windows\System32\drivers\etc\hosts`:

```
127.0.0.1 api.novitora.com upload.novitora.com novitorafiles.com
::1 api.novitora.com upload.novitora.com novitorafiles.com
```

Then start `node suite/run.mjs`, which takes the same options.

### In every place that we name

`places/places.json` lists what the packages run on, from Node.js on Windows to a Cloudflare Worker. These programs take the
packed files through the short list there, and the lists in the READMEs are written from the same file.

```sh
(cd places/tools && npm ci --ignore-scripts)
node places/packages.mjs <empty folder>        # the packed files, installed as a customer does; needs uv
node places/run.mjs <folder>                   # --list, --only bun,3.11, --for node
node places/examples.mjs <folder>              # every example of every page, unchanged
node places/types.mjs <folder>                 # the strictest TypeScript, mypy and pyright
node places/size.mjs <folder>                  # against the limits in places.json
```

On Linux each place is a container without a network. On macOS and Windows it is the machine itself: block the real API as
described above, install the other places, and name each Node.js in `PLACES_NODES`, as `.github/workflows/everywhere.yml`
does. `places/big-files.mjs` moves files of 1 GB and refuses one of 4 GB: run it on GitHub or in a virtual machine.

What the published packages still get wrong stands in `places/known-red.json`. With `PLACES_STRICT=1` that list does not count,
and with `PLACES_STRICT=node` not for that package: so one is tried before it goes out.

### What a scenario looks like

```json
{
  "id": "start-answer-lost-once",
  "title": "The answer to a start gets lost",
  "why": "The job runs and is paid, but its answer never arrives. The next try must not pay again.",
  "failed": { "client": "node", "version": "1.7.0", "break": "no-repeat-key" },
  "faults": [{ "call": "start", "do": "drop_answer" }],
  "run": { "tool": "convert", "file": "invoice.docx", "to": "pdf", "save_to": "out/" },
  "expect": { "ends": "ok", "starts": 2, "repeat_keys": 1, "jobs_paid": 1, "saved": "whole", "within_ms": 20000 }
}
```

They stand in `scenarios/`, in seven groups: money, time, files, attacks, webhooks, growing (what is newer than the
package) and folders (thousands of files at once). `needs` names what a client has to be able to do; `drivers/cannot.json` says which client cannot, and why.

**Every scenario was red once.** `failed` says with which version. `0.0.0-development` and `0.0.0.dev0` were builds before a
release, in which the fault was still there. With `break` it was a published package in which one rule was broken on
purpose. `breaks.json` has these breaks and the versions they are written for. That each of them is
noticed shows in two minutes:

```
node suite/prepare.mjs --for-breaks
node suite/start.mjs --script breaks.mjs
```

### A client of your own

A driver reads one scenario as one line of JSON, does what its `run` says, and writes one line of JSON back.
`drivers/node.mjs` is the shortest way to see how. It belongs into `CLIENTS` in `suite/one.mjs`.

### A published version, at the real API

`stranger/` is apart from all this: it installs a published version from its README, runs the first example at the real API
and breaks the line on the way. It needs a free test key: [stranger/README.md](stranger/README.md).

### Webhooks

`webhooks/messages.json` has signed messages for every language: real ones, changed ones, old ones, and what each of them
has to lead to. A message whose `now` is `null` is signed at that moment by `webhooks/sign.mjs`, so that the clock of the
computer is tried too. The secrets in it belong to nobody.

## The published packages, every hour

The scenarios say whether a package survives a bad day. They don't say whether it can still be installed this morning. So
[`check-published.yml`](.github/workflows/check-published.yml) installs the newest published version of each package every
hour, on a fresh machine, and uses it as a customer does, at the real API with a free test key. Once a day it does the
same on Windows and macOS, with the oldest and the newest Node.js and Python, on Bun, on Deno and in a Cloudflare Worker.

First it makes one call without any of our packages. When that fails too, no package is at fault. The results of the last
three days are one file, `published.json`, on the branch [`results`](../../tree/results).

## License

[MIT](LICENSE) for the code in this repository. The Novitora service, its API and its name are not part of it: see
[NOTICE](NOTICE).
