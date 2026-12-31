# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""The driver of the Python library, with and without asyncio.

Reads one scenario as one line of JSON, does what its `run` says, and writes one line of JSON back:

    PYTHONPATH=<folder with the package> python drivers/python.py [--asyncio]
"""

import asyncio
import hashlib
import inspect
import json
import os
import pickle
import re
import sys
import time
import traceback

given = json.loads(sys.stdin.read())
ends = (given.get("client") or {}).get("base_url_ends", "")
# What a scenario puts behind the address begins with / or ?, so the address itself is over by then.
if not re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{0,4}", given["base_url"], re.ASCII) or not re.fullmatch(
    r"([/?][\w/?=]*)?", ends, re.ASCII
):
    print(f"This driver takes a whole address of this machine, and not {given['base_url'] + ends!r}.", file=sys.stderr)
    sys.exit(2)

import novitora  # noqa: E402  (nothing of the library is loaded before the address is known to be right)

run = given.get("run", {})
settings = given.get("client", {})
ASYNC = "--asyncio" in sys.argv
ALL_TOLD = os.environ.get("NOVITORA_SUITE_TOLD") == "1"
told = []


def on_event(event):
    """What the library says about its work, for a scenario that looks at it. With `--told` every scenario has it, and a
    function that raises."""
    told.append(event)
    if ALL_TOLD:
        raise ValueError("A function of the caller that raises.")


def number(value):
    return float(value) if isinstance(value, str) else value


def known(**values):
    return {name: value for name, value in values.items() if value is not None}


request_options = known(
    idempotency_key=run.get("repeat_key"), timeout=number(run.get("timeout_s")), retries=run.get("retries")
)
wait_options = {**request_options, **known(max_wait=number(run.get("max_wait_s")))}


def file(one):
    """A file on the disk, a link, or an id: as the scenario names it."""
    if not isinstance(one, str):
        return one
    return one if re.match(r"https?:|file_|job_|data:", one) else novitora.from_path(one)


def fields():
    more = {field: file(one) for field, one in run.get("more_files", {}).items()}
    files = [file(one) for one in run["files"]] if "files" in run else None
    return {**known(file=file(run["file"]) if "file" in run else None, files=files, to=run.get("to")), **more, **run.get("options", {})}


async def got(value):
    """What a call gives, whether or not it has to be awaited."""
    return await value if inspect.isawaitable(value) else value


async def each(pages):
    if hasattr(pages, "__aiter__"):
        return [one async for one in pages]
    return list(pages)


class Doing:
    def __init__(self, client):
        self.client = client
        self.job = None
        self.did = {"saved": []}

    async def keep(self, source, options=None):
        path = await got(novitora.save(self.client.download(source, **(options or {})), run["save_to"]))
        self.did["saved"].append(os.path.relpath(path))

    async def run(self):
        self.job = await got(self.client.run(run["tool"], fields(), **wait_options))

    async def run_twice(self):
        """A queue that hands out the same work twice."""

        async def once():
            if ASYNC:
                return await self.client.run(run["tool"], fields(), **wait_options)
            return await asyncio.to_thread(self.client.run, run["tool"], fields(), **wait_options)

        both = await asyncio.gather(once(), once())
        self.did["same_job"] = both[0]["id"] == both[1]["id"]
        self.job = both[0]

    async def start(self):
        self.job = await got(self.client.start(run["tool"], fields(), **request_options))

    async def wait(self):
        self.job = await got(self.client.wait(self.job["id"] if run.get("by_id") else self.job, **wait_options))

    async def save(self):
        await self.keep(self.job["id"] if run.get("by_id") else self.job, request_options)

    async def bytes(self):
        data = await got(self.client.download(self.job, **request_options).bytes())
        self.did["sha256"] = hashlib.sha256(data).hexdigest()

    async def outputs(self):
        for one in await each(self.client.jobs.outputs(self.job["id"])):
            await self.keep(one)

    async def batch(self, options=wait_options):
        jobs = [{**one, "file": file(one["file"])} for one in run.get("jobs", [])]
        self.job = await got(self.client.batches.run(run["tool"], {"jobs": jobs} if jobs else fields(), **options))
        self.did["counts"] = self.job["counts"]

    async def get(self):
        self.job = await got(self.client.jobs.get(run["id"] if "id" in run else self.job["id"]))

    async def cancel(self):
        self.job = await got(self.client.jobs.cancel(self.job["id"]))

    async def delete(self):
        await got(self.client.jobs.delete(self.job["id"]))

    async def account(self):
        self.did["value"] = await got(self.client.account.get())

    async def tools(self):
        self.did["value"] = await got(self.client.tools.get(run["tool"]))

    async def list(self):
        self.did["value"] = len(await each(self.client.jobs.list(**run.get("query", {}))))

    async def upload(self):
        run["file"] = await got(self.client.files.upload(novitora.from_path(run["file"]), **request_options))

    async def print(self):
        print(repr(self.client), str(self.client), vars(self.client), file=sys.stderr)

    async def check_webhook(self):
        message = run["message"]
        how = {name: value for name, value in message["with"].items() if name != "tolerance"}
        options = {**how, **known(tolerance=number(message["with"].get("tolerance")), now=number(message.get("now")))}
        for _ in range(message.get("times", 1)):
            event = novitora.verify_webhook(message["body"].encode(), message["headers"], **options)
            self.did.setdefault("events", []).append({"id": event["id"], "type": event["type"]})

    async def handle_webhook(self):
        message, how = run["message"], run["handler"]
        ran = 0

        def begin():
            nonlocal ran
            ran += 1
            return ran

        def end(time_it_ran):
            if time_it_ran <= how.get("fails", 0):
                raise ValueError("the work failed on purpose")

        def work(_data):
            mine = begin()
            time.sleep(how.get("takes_ms", 0) / 1000)
            end(mine)

        async def work_async(_data):
            mine = begin()
            await asyncio.sleep(how.get("takes_ms", 0) / 1000)
            end(mine)

        handlers = {type: work_async if ASYNC else work for type in how.get("types", ["job.succeeded"])}
        body = (message["body"] + how.get("body_ends", "")).encode()
        if how.get("body_was_read"):
            body = json.loads(body)
        call = (body, message["headers"], handlers)
        secret = how.get("secret", message["with"]["secret"])

        async def send():
            if ASYNC:
                return (await novitora.handle_webhook_async(*call, secret=secret)).status
            return (await asyncio.to_thread(novitora.handle_webhook, *call, secret=secret)).status

        self.did["statuses"] = [
            sorted(await asyncio.gather(*(send() for _ in range(copies)))) for copies in run["deliver"]
        ]
        self.did["ran"] = ran

    async def go_on(self, error):
        """What the guide tells people to do with such an error."""
        if error.batch:
            self.job = await got(self.client.batches.wait(error.batch))
        elif error.job:
            self.job = await got(self.client.wait(error.job))
        elif "batch" in run.get("do", []):
            await self.batch({"idempotency_key": error.idempotency_key})
        else:
            self.job = await got(self.client.run(run["tool"], fields(), idempotency_key=error.idempotency_key))
        if "save_to" in run:
            await self.keep(self.job)


def tell(error):
    def named(name, inside=None):
        value = getattr(error, name, None)
        return value.get(inside) if inside and value else value

    return {
        "error": type(error).__name__,
        "is_ours": isinstance(error, novitora.NovitoraError),
        **{name: named(name) for name in ("code", "status", "param", "request_id", "retry_after")},
        "message": str(error),
        "job": named("job", "id"),
        "batch": named("batch", "id"),
        "repeat_key": named("idempotency_key"),
    }


def show_everything(error):
    """What a program that reports errors sends away: every local variable on the way."""
    report = traceback.TracebackException.from_exception(error, capture_locals=True)
    # The variables of this driver are no fault of the library: it was handed the key.
    report.stack = traceback.StackSummary.from_list([frame for frame in report.stack if frame.filename != __file__])
    print("".join(report.format()), file=sys.stderr)


async def main():
    if run.get("log"):
        import logging

        logging.basicConfig(level=logging.DEBUG, stream=sys.stderr)
    began = time.perf_counter()
    doing = Doing(None)
    try:
        options = known(
            api_key=settings.get("api_key", given["api_key"]),
            base_url=given["base_url"] + ends,
            timeout=number(settings.get("timeout_s")),
            retries=settings.get("retries"),
            on_event=on_event if run.get("listens") or ALL_TOLD else None,
        )
        doing.client = (novitora.AsyncNovitora if ASYNC else novitora.Novitora)(**options)
        for step in run.get("do") or (["run", "save"] if "save_to" in run else ["run"]):
            work = getattr(doing, step)()
            await (asyncio.wait_for(work, run["stop_after_ms"] / 1000) if ASYNC and "stop_after_ms" in run else work)
        result = {"ends": "ok"}
    except Exception as error:
        result = {"ends": "error", **tell(error)}
        if run.get("print_error"):
            show_everything(error)
        if run.get("send_error"):
            result["came_back"] = tell(pickle.loads(pickle.dumps(error))) == tell(error)
        if run.get("go_on"):
            try:
                await doing.go_on(error)
                result["went_on"] = "ok"
            except Exception as second:
                result["went_on"] = tell(second)
    job = doing.job or {}
    more = {"job": result.get("job") or job.get("id"), "job_status": job.get("status")}
    print(json.dumps({**result, **more, **doing.did, **({"told": told} if told else {}), "ms": round((time.perf_counter() - began) * 1000)}), flush=True)
    os._exit(0)


asyncio.run(main())
