# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""The fixture. pytest finds it by itself once the package is installed."""

from __future__ import annotations

from collections.abc import Iterator

import pytest

from ._server import TestServer, start_test_server


@pytest.fixture(scope="session")
def _novitora_server_process() -> Iterator[TestServer]:  # pyright: ignore[reportUnusedFunction]
    with start_test_server() as server:
        yield server


@pytest.fixture
def novitora_server(_novitora_server_process: TestServer) -> TestServer:
    """The Novitora API on this machine. Every test finds it empty: no jobs, no calls, no mistakes left from before."""
    _novitora_server_process.reset()
    return _novitora_server_process
