# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
from __future__ import annotations

import http.client
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from types import TracebackType
from typing import Any, Literal
from urllib.parse import urlsplit

from ._version import __version__

_IMAGE = "ghcr.io/novitora/novitora-test-server"
_PORT_IN_CONTAINER = 8787
_OLDEST_NODE = (22, 21)
_ANSWER_SECONDS = 10

Using = Literal["node", "docker"]


class NoRuntimeError(RuntimeError):
    """Neither Node.js nor Docker is there to run the test server."""


class TestServer:
    """A running test server. ``start_test_server()`` and the fixture ``novitora_server`` give you one."""

    __test__ = False  # pytest would take a class of this name for a list of tests

    def __init__(self, process: subprocess.Popen[str], url: str, key: str, webhook_secret: str) -> None:
        self._process = process
        #: For ``base_url``.
        self.url = url
        #: For ``api_key``. Made up: it works nowhere else.
        self.key = key
        #: What this server signs webhooks with.
        self.webhook_secret = webhook_secret

    @property
    def jobs(self) -> list[dict[str, Any]]:
        """Every job so far: ``tool``, ``status``, ``paid``, ``credits``, ``idempotency_key``, ``error_code``."""
        return self._ask("GET", "/_jobs")

    @property
    def calls(self) -> list[dict[str, Any]]:
        """Every call so far: ``method``, ``path``, ``status``, ``ended``, ``idempotency_key`` and more."""
        return self._ask("GET", "/_calls")

    def fail(self, tool: str, code: str, *, times: float = 1, at: Literal["start", "job"] | None = None) -> None:
        """The next job of this tool fails with this code.

        A code that the tool never gives is refused, with a list of those it can give. ``at="start"`` refuses the start
        itself, before there is a job; ``insufficient_credits`` comes that way when you name no ``at``.
        """
        self.fault({"do": "fail_job", "tool": tool, "code": code, "times": times, **({"at": at} if at else {})})

    def lose_answer(self, tool: str, *, times: float = 1) -> None:
        """The next start of this tool works, the job runs and is paid, and the answer gets lost on its way."""
        self.fault({"do": "lose_answer", "tool": tool, "times": times})

    def slow(self, tool: str, seconds: float, *, times: float = 1) -> None:
        """The next job of this tool takes so many seconds."""
        self.fault({"do": "slow_job", "tool": tool, "seconds": seconds, "times": times})

    def limit(self, *, seconds: float = 1, times: float = 1) -> None:
        """The next call hears 429 and "come back in so many seconds"."""
        self.fault({"do": "limit", "seconds": seconds, "times": times})

    def webhook_late(self, seconds: float, *, times: float = 1) -> None:
        """The next webhook comes so many seconds late."""
        self.fault({"do": "webhook_late", "seconds": seconds, "times": times})

    def webhook_twice(self, *, times: float = 1) -> None:
        """The next webhook comes twice, as the same event."""
        self.fault({"do": "webhook_twice", "times": times})

    def webhooks_swapped(self, *, times: float = 1) -> None:
        """The next two webhooks change places."""
        self.fault({"do": "webhook_order", "times": times})

    def fault(self, fault: dict[str, Any]) -> None:
        """Any other mistake, such as a download that breaks off. The list is in the repository, in docs/faults.md.

        ``times`` says for how many, and ``math.inf`` means for all from now on.
        """
        if fault.get("times") == math.inf:
            fault = {**fault, "times": 0}
        self._ask("POST", "/_faults", fault)

    def reset(self) -> None:
        """Forgets all jobs, calls and mistakes."""
        self._ask("POST", "/_reset")

    def stop(self) -> None:
        if self._process.stdin:
            self._process.stdin.close()  # the server ends with it, also when this program is killed
        try:
            self._process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait()
        if self._process.stdout:
            self._process.stdout.close()

    def __enter__(self) -> TestServer:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> None:
        self.stop()

    def _ask(self, method: str, path: str, body: object = None) -> Any:
        if self._process.poll() is not None:
            raise RuntimeError("This test server was stopped.")
        # Straight to this machine: no proxy, and nothing that a test has put in the place of an HTTP library.
        connection = http.client.HTTPConnection(urlsplit(self.url).netloc, timeout=_ANSWER_SECONDS)
        try:
            connection.request(method, path, None if body is None else json.dumps(body))
            answer = connection.getresponse()
            said = json.loads(answer.read())
        finally:
            connection.close()
        if answer.status != 200:
            raise ValueError(said["error"]["message"])
        return said


def _node() -> str | None:
    """Node.js, when it is there and new enough."""
    node = shutil.which("node")
    if node is None:
        return None
    try:
        said = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=20, check=False).stdout  # noqa: S603
    except (OSError, subprocess.TimeoutExpired):
        return None
    version = re.match(r"v(\d+)\.(\d+)\.", said)
    return node if version and (int(version[1]), int(version[2])) >= _OLDEST_NODE else None


def _tag(version: str) -> str:
    """The container's number for this package: a trial is 1.0.0rc1 for Python and 1.0.0-rc.1 everywhere else."""
    return re.sub(r"rc(\d+)$", r"-rc.\1", version)


def start_test_server(*, speed: float = 20, using: Using | None = None) -> TestServer:
    """Starts the Novitora API on this machine. It needs no key and no network, and calls nobody outside this machine.

    It runs in Node.js when that is there, otherwise in Docker.

    :param speed: How many times faster than at the API time runs: jobs, repeats of webhooks, links that end.
    :param using: ``"node"`` or ``"docker"``, to choose yourself.
    """
    node = _node() if using in (None, "node") else None
    docker = shutil.which("docker") if using in (None, "docker") and node is None else None
    if node:
        return _start([node, str(Path(__file__).with_name("node") / "cli.mjs"), "--port", "0"], speed)
    if docker:
        image = os.environ.get("NOVITORA_TEST_SERVER_IMAGE", f"{_IMAGE}:{_tag(__version__)}")
        run = [docker, "run", "--rm", "--interactive", "--no-healthcheck"]
        if sys.platform == "linux":
            # On the network of this machine, so that a webhook to 127.0.0.1 gets there. Docker Desktop has another one.
            server = _start([*run, "--network", "host", image, "--port", "0"], speed)
            try:
                server.reset()
                return server
            except OSError:
                server.stop()
        name = f"novitora-test-server-{os.getpid()}-{os.urandom(4).hex()}"
        published = ["--name", name, "--publish", f"127.0.0.1::{_PORT_IN_CONTAINER}"]
        server = _start([*run, *published, image, "--port", str(_PORT_IN_CONTAINER), "--container"], speed)
        where = subprocess.run(  # noqa: S603
            [docker, "port", name, f"{_PORT_IN_CONTAINER}/tcp"], capture_output=True, text=True, timeout=20, check=True
        ).stdout.splitlines()[0]
        server.url = f"http://{where}"
        return server
    wanted = {"node": "Node.js", "docker": "Docker"}.get(using or "", "Node.js or Docker")
    raise NoRuntimeError(
        f"The Novitora test server needs {wanted}, and it is not here. Install Node.js "
        f"{'.'.join(map(str, _OLDEST_NODE))} or later from https://nodejs.org, or start Docker."
    )


def _start(command: list[str], speed: float) -> TestServer:
    # Its last words go to the terminal: when Docker cannot find the image, that is the only place where it says so.
    process = subprocess.Popen(  # noqa: S603
        [*command, "--speed", str(speed), "--json"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    line = process.stdout.readline() if process.stdout else ""
    if not line:
        process.wait()
        raise RuntimeError(f"The test server did not start. This was the command: {' '.join(command)}")
    said = json.loads(line)
    return TestServer(process, said["url"], said["key"], said["webhook_secret"])
