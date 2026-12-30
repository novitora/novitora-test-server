# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""A customer's program that makes its client before the server splits into processes, and uses it in each of them.

Used by driver.py, has no usage of its own. gunicorn takes `web`, Celery takes `queue`, a pool takes `take_through`.
"""

import json
import os

import novitora

client = novitora.Novitora(api_key=os.environ["PLACES_KEY"], base_url=os.environ["PLACES_ADDRESS"])
# Used once before the split, so that there is an open connection which no two processes may share.
if "PLACES_CALL_FIRST" in os.environ:
    client.account.get()
MADE_IN = os.getpid()


def take_through(given):
    """One scenario of the suite, or with `content` one small job whose result has to be its own."""
    run = given["run"]
    if os.getpid() == MADE_IN:
        raise RuntimeError("nothing has split here, so this shows nothing")
    did = {"saved": []}
    job = None
    try:
        if "message" in run:
            message = run["message"]
            how = {**message["with"], **({} if message.get("now") is None else {"now": message["now"]})}
            event = novitora.verify_webhook(message["body"].encode(), message["headers"], **how)
            return {"ends": "ok", "events": [{"id": event["id"], "type": event["type"]}], "process": os.getpid()}
        path = os.path.join(given["folder"], run["file"])
        job = client.run(run["tool"], {"file": novitora.from_path(path), "to": run["to"]})
        saved = novitora.save(client.download(job), os.path.join(given["folder"], run["save_to"]))
        did["saved"].append(os.path.relpath(saved, given["folder"]))
        return {"ends": "ok", "job": job["id"], "job_status": job["status"], **did, "process": os.getpid()}
    except novitora.NovitoraError as error:
        its = getattr(error, "job", None) or job or {}
        about = {name: getattr(error, name, None) for name in ("code", "status")}
        return {"ends": "error", "error": type(error).__name__, "is_ours": True, "message": str(error), "job": its.get("id"), **about, **did}


def web(environ, start_response):
    given = json.loads(environ["wsgi.input"].read(int(environ["CONTENT_LENGTH"])))
    start_response("200 OK", [("content-type", "application/json")])
    return [json.dumps(take_through(given)).encode()]


if "PLACES_QUEUE" in os.environ:
    import celery

    folder = os.environ["PLACES_QUEUE"]
    queue = celery.Celery("customer", broker="filesystem://", backend=f"file://{folder}/results")
    one = {"data_folder_in": f"{folder}/messages", "data_folder_out": f"{folder}/messages", "control_folder": f"{folder}/control"}
    queue.conf.update(broker_transport_options=one, worker_hijack_root_logger=False, broker_connection_retry_on_startup=True)
    queue.task(name="take_through")(take_through)
