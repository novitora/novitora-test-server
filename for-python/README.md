# Novitora test server for Python

The [Novitora API](https://novitora.com/docs/api) on your own machine, for your tests. It needs no key, no network and no
money, and it makes mistakes when you ask for them: a locked PDF, an answer that gets lost, a webhook that comes twice.

## Install

```sh
pip install novitora-test-server
```

Python 3.11 or later. The server runs in Node.js 22.21 or later when that is there, and otherwise in Docker.

## A test with pytest

The fixture `novitora_server` is there by itself. Each test finds it empty.

```python
from novitora import File, Novitora


def test_an_invoice_becomes_a_pdf(novitora_server):
    client = Novitora(api_key=novitora_server.key, base_url=novitora_server.url)

    invoice = File(b"the bytes of a Word file", "invoice.docx")
    job = client.run("convert", {"file": invoice, "to": "pdf"})

    assert job["outputs"][0]["name"] == "invoice.pdf"
    assert len(novitora_server.jobs) == 1
```

Without pytest: `with start_test_server() as server:`, from `novitora_test_server`.

## A bad day

```python
import pytest
from novitora import File, JobFailedError, Novitora

report = File(b"the bytes of a PDF", "report.pdf")


def test_a_locked_pdf(novitora_server):
    client = Novitora(api_key=novitora_server.key, base_url=novitora_server.url)

    novitora_server.fail("compress-pdf", "password_required")
    with pytest.raises(JobFailedError) as failed:
        client.run("compress-pdf", {"file": report})
    assert failed.value.code == "password_required"


def test_a_lost_answer_is_not_paid_twice(novitora_server):
    client = Novitora(api_key=novitora_server.key, base_url=novitora_server.url)

    novitora_server.lose_answer("compress-pdf")
    client.run("compress-pdf", {"file": report})

    assert len([call for call in novitora_server.calls if call["method"] == "POST"]) == 2
    assert len([job for job in novitora_server.jobs if job["paid"]]) == 1
```

| You write                                              | What happens                                               |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| `novitora_server.fail("convert", "password_required")` | The next job of this tool fails with this code             |
| `novitora_server.lose_answer("convert")`               | The next start works and is paid, and its answer gets lost |
| `novitora_server.slow("convert", 20)`                  | The next job takes 20 seconds                              |
| `novitora_server.limit()`                              | The next call hears `429` and "come back in a second"      |
| `novitora_server.webhook_late(5)`                      | The next webhook comes 5 seconds late                      |
| `novitora_server.webhook_twice()`                      | The next webhook comes twice                               |
| `novitora_server.webhooks_swapped()`                   | The next two webhooks change places                        |

`times=3` makes it three times, `times=math.inf` always. A code that a tool never gives is refused, with a list of those
it can give, so a slip in a test doesn't stay hidden.

`novitora_server.jobs` and `novitora_server.calls` tell afterwards what came in: how many jobs would have been paid, what
they would have cost, and with which repeat key each was started. Webhooks come signed, and
`novitora_server.webhook_secret` is the secret that checks them.

## What it does not do

**It converts nothing.** Every result is a small example of its format, the same one each time. It opens, so a program
that reads the result goes on. Whether your own file converts well shows only the real API: a free
[test key](https://novitora.com/docs/api) runs real jobs with our sample files.

- A link to another machine is not opened. It counts as a file with that name.
- A camera's raw file (`arw`, `cr2`, `dng`, `nef`, `orf`, `raf`, `rw2`) has no example: that result does not open.
- Time runs 20 times faster, so a job takes a twentieth of a second. `start_test_server(speed=1)` makes it as slow as the
  real one.
- It counts no calls a minute. `novitora_server.limit()` shows you what a limit looks like.
- It answers this machine only and calls nobody outside it.

Everything else is meant to be as at the real API. Once a week we send both the same calls and compare the answers. Does
something differ? Please [tell us](https://github.com/novitora/novitora-test-server/issues).

## License

MIT
