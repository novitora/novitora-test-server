# Mistakes on demand

Tell the server which call goes wrong, and how. It then answers as the API would, except for that one call.

```sh
node server/main.mjs 8080
curl -s http://127.0.0.1:8080/_faults -d '{"call": "start", "do": "drop_answer"}'
```

The next job is made and paid, and the connection breaks before its answer arrives. A client that sends the call again
with the same `Idempotency-Key` gets that job; one without a key pays twice.

## In one word

For the tests of a program that uses the API. In Node.js `server.fail("convert", "password_required")` and the others
send these, and `server.fault({ … })` sends anything on this page.

| `do`            | What happens                                                            | Takes                                                                    |
| --------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `fail_job`      | The next job of this tool fails with this code                          | `tool`, `code`; `at`: `"start"` refuses the start, before there is a job |
| `slow_job`      | The next job of this tool takes so long, in real seconds                | `tool`, `seconds` (10)                                                   |
| `lose_answer`   | The next start of this tool works and is paid, and its answer gets lost | `tool`                                                                   |
| `limit`         | The next call hears 429 with a `Retry-After`                            | `seconds` (1)                                                            |
| `webhook_late`  | The next event comes so much later                                      | `seconds` (5)                                                            |
| `webhook_twice` | The next event comes twice, with the same id                            |                                                                          |
| `webhook_order` | The next two events change places                                       |                                                                          |

`times` says for how many, 1 when it is left out and 0 for all that follow. The same word sent again waits behind the
first one. A code that the tool never gives is refused, with a list of those it can give.

## The addresses for a test

| Address         | What it does                                                                              |
| --------------- | ----------------------------------------------------------------------------------------- |
| `POST /_faults` | Adds one fault, or a list of them                                                         |
| `GET /_jobs`    | Every job: whether it would have been paid, what it would have cost, its repeat key       |
| `GET /_calls`   | Every call without its headers, and what became of the answer                             |
| `GET /_journal` | Every call with its headers, its time and what became of it, and every job with its files |
| `POST /_reset`  | Forgets calls, faults, jobs and files                                                     |

### A key that stops working

A key can be switched off while a program runs, and a team can be stopped. Both are a `POST` without a body, with the key
in the address:

| Address                          | What it does                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `/_website/make/<name>`          | Makes the key `nvt_live_eu_<name>`                                                           |
| `/_website/off/<key>`            | Switches it off: calls get 401, and its waiting jobs fail with `access_ended`                |
| `/_website/on/<key>`             | Switches it on again. `?scopes=read` gives it these rights                                   |
| `/_website/change/<key>`         | Gives it a new text, which is in the answer. The old one gets 401, and its waiting jobs fail |
| `/_website/over/<key>`           | It has reached its end: calls get 401, and what it started goes on                           |
| `/_website/ends/<key>?at=<time>` | It ends at that time, such as `2030-01-31T12:00:00Z`                                         |
| `/_switch/stop/<key>`            | Stops the team of this key: calls get 403 `account_blocked`                                  |
| `/_switch/let-in/<key>`          | Lets the team in again                                                                       |

## What every other fault takes

| Field    | Meaning                                                                                               | When left out |
| -------- | ----------------------------------------------------------------------------------------------------- | ------------- |
| `call`   | Which calls: a kind from the next list, or a method and a path with stars, such as `"GET /v1/jobs/*"` | `any`         |
| `nth`    | The first call it is about, counted from the moment the fault was sent                                | 1             |
| `times`  | How many calls in a row; 0 is all that follow                                                         | 1             |
| `for_ms` | Instead of `times`: for so long after the first one                                                   |               |
| `before` | `true`: before any work is done. Otherwise the work is done, and only the answer goes wrong           | `false`       |
| `do`     | What goes wrong                                                                                       | needed        |

The kinds of `call`: `any`, `start`, `read`, `list`, `cancel`, `delete`, `upload`, `import`, `start_upload`, `part`,
`read_file`, `download`, `start_batch`, `read_batch`, `account`, `tools`.

## What can go wrong

| `do`              | What happens                                                  | Takes                                                                           |
| ----------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `status`          | An error answer                                               | `status` (500), `code`, `message`, `headers`, `text` for a body that is no JSON |
| `come_back_later` | 429 with a `Retry-After`                                      | `seconds`, or `date_in_seconds` for a date, or `header` for any text; `status`  |
| `expired_link`    | 404, as for a link that has run out                           |                                                                                 |
| `drop_answer`     | The work is done, and the connection breaks before the answer |                                                                                 |
| `drop_request`    | The connection breaks before the work begins                  |                                                                                 |
| `silence`         | No answer, and the connection stays open                      |                                                                                 |
| `late`            | The answer comes later                                        | `ms` (1000)                                                                     |
| `slow`            | The answer comes piece by piece                               | `bytes` (1), `every_ms` (1000), `from_byte` (0)                                 |
| `cut`             | The answer stops in the middle                                | `after_bytes` or `from_the_end`; `size`: `known`, `chunks` or `unknown`         |
| `wrong_size`      | `Content-Length` is not what comes                            | `by` (10)                                                                       |
| `other_bytes`     | One byte of the answer is another one                         | `at`                                                                            |
| `arrives_changed` | One byte of what the client sent is another one               | `at`                                                                            |
| `swap_parts`      | The first two parts of this upload are put together swapped   | for `start_upload`, and a file of three parts or more                           |
| `ignore_range`    | The whole file, where a part was asked for                    |                                                                                 |
| `answer_at_once`  | No waiting, although `?wait=` asked for it                    |                                                                                 |
| `web_page`        | 200 with the sign-in page of a network                        | `text`                                                                          |
| `redirect`        | The answer leads elsewhere                                    | `to`, `status` (302)                                                            |
| `broken_json`     | Half of the JSON                                              | `text` for any other body                                                       |
| `endless`         | The answer never ends                                         | `first`                                                                         |
| `change_answer`   | The answer has other values or headers                        | `set`: `{"outputs.0.size": 5}`, `headers`; `null` takes a header away           |
| `only_a_part`     | 206 with the rest of a file, although all of it was asked for | `from_byte` (1)                                                                 |
| `pack`            | All of it is packed with gzip, although nobody asked for that | `damaged`: one byte is another one (`false`)                                    |

A field that a fault does not know is refused, so a slip never looks like a client that copes.
