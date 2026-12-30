# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""Read by mypy and pyright only, each at its strictest. `wrong()` marks a line that has to be an error for both of them:
types.mjs counts them. That is what an editor shows for a slip."""

from __future__ import annotations

from novitora import APIError, AsyncNovitora, FileInput, Novitora, from_path, has_ended, save, types, verify_webhook


def check(client: Novitora, file: FileInput, width: int) -> None:
    job = client.run("convert", {"file": file, "to": "pdf", "width": width}, idempotency_key="order-1", max_wait=60)
    ended: bool = has_ended(job)
    client.run("a-tool-of-2028", {"anything": 1})
    client.run("compress-pdf", {"file": file, "levl": "strong"})["id"]  # wrong: a misspelt field
    client.run("convert", {"file": file, "to": "pdf"}, idempotencykey="order-1")  # wrong: a misspelt setting of the call
    Novitora(apikey="nvt_live_eu_x")  # wrong: a misspelt setting of the client
    client.wait(client.start("merge-pdf", {"file": file}))  # wrong: a field of another tool
    data = client.run("file-info", {"file": from_path("invoice.docx")})["data"]
    pages: int | None = data["page_count"] if data else None
    batch: types.Batch = client.batches.run("convert", {"files": [file], "to": "pdf"})
    save(client.download(batch), "out.zip")
    for one in client.jobs.list(status="failed"):
        print(one["id"], one["error"], ended, pages)
    try:
        event = verify_webhook(b"", {}, secret="whsec_")
        print(event["id"], event["type"])
    except APIError as error:
        print(error.status, error.code, error.request_id)


async def check_async(client: AsyncNovitora, file: FileInput) -> bytes:
    job = await client.run("convert", {"file": file, "to": "pdf"})
    (await client.run("compress-pdf", {"file": file, "levl": "strong"}))["id"]  # wrong: a misspelt field
    async for one in client.jobs.list(status="failed"):
        print(one["id"])
    result = await client.download(job)
    return await result.bytes()
