# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""Usage: python driver.py <gunicorn|celery|pool> <folder with gunicorn and Celery> [--many | any other word]

Takes our library through one scenario of the suite inside of a program that splits into processes. It reads the scenario
as one line of JSON and prints the same line as drivers/python.py; suite/run.mjs starts it with --with. With --many it
sends 24 jobs into three processes at once, and looks that nobody got the answer of another one.
"""

import concurrent.futures
import contextlib
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

how, tools = sys.argv[1:3]
MANY = "--many" in sys.argv
PROCESSES = 3
HERE = os.path.dirname(os.path.abspath(__file__))
given = json.loads(sys.stdin.read())
if not re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{0,4}", given["base_url"], re.ASCII) or given.get("client"):
    sys.exit("This driver takes a whole address of this machine, and no other settings.")
home = tempfile.mkdtemp(prefix="tmp")
os.environ.update(PLACES_KEY=given["api_key"], PLACES_ADDRESS=given["base_url"])
if "message" not in given.get("run", {}):  # to check a webhook nobody calls the API
    os.environ["PLACES_CALL_FIRST"] = "yes"
paths = [HERE, *os.environ.get("PYTHONPATH", "").split(os.pathsep), tools]
os.environ["PYTHONPATH"] = os.pathsep.join(path for path in paths if path)
sys.path[:0] = [path for path in paths if path and path not in sys.path]


def start(*command):
    """A server of its own group, which goes when this program goes. What it says goes into a file."""
    with open(os.path.join(home, "said.txt"), "w") as said:
        return subprocess.Popen([sys.executable, "-m", *command], stdout=said, stderr=said, start_new_session=True)


def said():
    with open(os.path.join(home, "said.txt")) as file:
        return file.read()[-3000:]


def gunicorn():
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    # /dev/shm is where gunicorn's own signs of life belong; a folder on a slow disk can block it.
    server = start("gunicorn", "--preload", "-w", str(PROCESSES), "-b", f"127.0.0.1:{port}", "--worker-tmp-dir", home, "app:web")

    def ask(one):
        for _ in range(200):
            try:
                request = urllib.request.Request(f"http://127.0.0.1:{port}/", json.dumps(one).encode())
                with urllib.request.urlopen(request, timeout=60) as answer:
                    return json.loads(answer.read())
            except urllib.error.HTTPError:
                break
            except urllib.error.URLError as error:
                if not isinstance(error.reason, ConnectionRefusedError) or server.poll() is not None:
                    break
                time.sleep(0.05)
        raise RuntimeError(f"gunicorn gave no answer: {said()}")

    return server, ask


def celery():
    for name in ("messages", "control", "results"):
        os.mkdir(os.path.join(home, name))
    os.environ["PLACES_QUEUE"] = home
    server = start("celery", "-A", "app:queue", "worker", "-P", "prefork", "-c", str(PROCESSES), "--without-gossip", "--without-mingle", "--without-heartbeat", "-l", "warning")
    # This side only hands work over, so it needs no client of ours.
    from celery import Celery

    queue = Celery("customer", broker="filesystem://", backend=f"file://{home}/results")
    queue.conf.broker_transport_options = {name: f"{home}/{folder}" for name, folder in (("data_folder_in", "messages"), ("data_folder_out", "messages"), ("control_folder", "control"))}

    def ask(one):
        try:
            return queue.send_task("take_through", [one]).get(timeout=25, interval=0.05)
        except Exception as error:
            raise RuntimeError(f"Celery gave no answer: {error!r} {said()}") from error

    return server, ask


def pool():
    import multiprocessing

    import app

    processes = multiprocessing.get_context("fork").Pool(PROCESSES)
    return None, lambda one: processes.apply_async(app.take_through, [one]).get(timeout=25)


def many(ask):
    """24 jobs, each with a file of its own. The test server puts the name of the file into the result."""
    folder = tempfile.mkdtemp(prefix="tmp")
    names = [f"file-{number}.docx" for number in range(24)]
    for number, name in enumerate(names):
        with open(os.path.join(folder, name), "w") as file:
            file.write(f"novitora-test: {1000 + number}-bytes")
    ones = [{"folder": folder, "run": {"tool": "convert", "file": name, "to": "pdf", "save_to": f"out-{number}/"}} for number, name in enumerate(names)]
    with concurrent.futures.ThreadPoolExecutor(len(ones)) as threads:
        answers = list(threads.map(ask, ones))
    wrong = [answer for answer in answers if answer["ends"] != "ok"]
    sizes = [os.path.getsize(os.path.join(folder, answer["saved"][0])) for answer in answers if answer["ends"] == "ok"]
    if not wrong and sizes != [1000 + number for number in range(24)]:
        wrong = [f"somebody has the result of another one: {sizes}"]
    if len({answer.get("job") for answer in answers}) != len(ones):
        wrong.append("two of them have the same job")
    if len({answer.get("process") for answer in answers}) < 2:
        wrong.append("only one process did all of the work")
    return {"ends": "error" if wrong else "ok", "wrong": wrong[:3], "processes": len({answer.get("process") for answer in answers})}


server, ask = {"gunicorn": gunicorn, "celery": celery, "pool": pool}[how]()
try:
    began = time.perf_counter()
    result = many(ask) if MANY else ask({"folder": os.getcwd(), "run": given["run"]})
    print(json.dumps({**result, "ms": round((time.perf_counter() - began) * 1000)}), flush=True)
finally:
    if server:
        with contextlib.suppress(ProcessLookupError):  # one that did not start is gone already
            os.killpg(server.pid, signal.SIGKILL)
os._exit(0)
