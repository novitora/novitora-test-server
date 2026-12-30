# AGENTS.md

A server that acts like the Novitora API and makes mistakes on demand (`server/`), and the scenarios that every Novitora
package has to survive (`scenarios/`, `drivers/`, `suite/`). Plain Node.js, no dependency at run time.

## Commands

- `npm ci --ignore-scripts`, then `npm run lint` and `npm test` (the list, the guards, the server; seconds, no packages).
- `node suite/prepare.mjs` fetches the published packages into `packages/`. Then, each in a container without a network:
  - `node suite/start.mjs` all clients and scenarios, `--short` the short list, `--client` and `--only` a part of it
  - `node suite/start.mjs --script show.mjs --client <client> --only <id>` one run in full: start here when one is red
  - `node suite/prepare.mjs --for-breaks`, then `node suite/start.mjs --script breaks.mjs`: every break of `breaks.json` is
    noticed
  - `node suite/start.mjs --script options.mjs` every option of the command line and input of the Action has a scenario
- `node server/api/update.mjs` asks the live API, without a key, what it says about itself, and renews the copies in
  `server/api/`. Look at the difference before you commit it.

## Rules

- **Never the real API.** A driver takes `http://127.0.0.1:<port>` and nothing else, before it loads a package, and the
  suite refuses to run where something else can be reached: anything on Linux, the real API on macOS and Windows. Never add a way around it, not for a debug run either.
  The one exception is `stranger/`, a program of its own that tries a published version at the real API. It shares no code
  with the rest and runs neither in `npm test` nor in the CI.
- **No real key,** here or in a scenario; `stranger/` reads a free test key from its environment. The keys, secrets and signatures in this repository belong to nobody.
- **The server is reached from this machine only,** and no web page of another machine gets an answer.
- **Only what the API says:** the server knows the API from the answers in `server/api/`. What none of them says stands in
  `server/api/own.json`, written by hand. Never edit the copies.
- **A new scenario has a `title` and a `why`** in plain words that make sense alone, without the scenario beside it.
- **A new scenario is red first.** Break a published package in `breaks.json`, or name the version that fails, and write
  it into `failed`. Read why it is red: a wrong address or a crash of the driver counts for nothing.
- **A check that is not known is a mistake,** never skipped (`suite/judge.mjs`). The same holds for the fields of a fault.
- **What a client cannot do** stands in `drivers/cannot.json` with its reason, and every run prints how much was left out.
- **What a package gets wrong** stands in `known-red.json` with its reason, until a release puts it right. Then the line
  goes: the run says when a scenario has become green.
- **What a customer gets:** drivers load a packed package, never a source folder. They import nothing but `node:` modules
  or the standard library of their language.
- **Time:** a client goes through all of its scenarios in less than five minutes. Measure pauses with room to spare: a
  busy computer is slower, never faster.
- Conventional Commits. No ticket numbers, names of people or internal addresses in code, commits or branches.

## Layout

`server/main.mjs` start, journal, reset, who may ask · `server/requests.mjs` every address · `server/faults.mjs` and
`server/send.mjs` the mistakes · `server/api/` what the live API says · `drivers/` one for each client · `suite/one.mjs`
one scenario with one client · `suite/judge.mjs` what `expect` understands · `suite/guard.mjs` what keeps it on this
machine · `suite/prepare.mjs` the packages · `webhooks/` signed messages, made by `make.mjs` · `stranger/` a published version, installed and used from its README · `tests/` tests of all this ·
`docs/faults.md` the mistakes in words.

## Ownership, licence and attribution

Published by **Uptraff Ltd** (`https://novitora.com`, company number 16153901, London, UK). The MIT licence covers the
code and the documentation in this repository; keep the notice in `LICENSE` in every copy. It does not cover the Novitora
service, its API, the contents of `novitora.com` or the Novitora name and logos: see `NOTICE`.
