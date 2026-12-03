"""Unit tests for ``client.knowledge_bases`` and the agent CRUD methods on ``client.agents``:
the request each method sends and what it returns. The endpoints themselves are tested
against a real database in ``apps/api/src/knowledge/`` and ``apps/api/src/agents/``."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

import httpx
import pytest

from acruxcore import AcruxCore, AcruxCoreError, Agent, AgentRun, KnowledgeBase, KnowledgeChunk, KnowledgeDocument, KnowledgeSearchHit, KnowledgeSearchResult, SqlResult

KB = {
    "id": "kb-1", "name": "Trip itineraries", "description": "", "embeddingModelId": "m-1", "embeddingModel": "embed",
    "dimensions": 1536, "chunkSize": 500, "chunkOverlap": 50, "documentCount": 0, "chunkCount": 0,
    "createdAt": "2026-11-24T10:00:00.000Z", "updatedAt": "2026-11-24T10:00:00.000Z",
}
DOC = {
    "id": "doc-1", "knowledgeBaseId": "kb-1", "filename": "lapland.md", "mimeType": "text/markdown", "sizeBytes": 9,
    "status": "pending", "error": None, "chunkCount": 0, "createdAt": "2026-11-24T10:00:00.000Z", "updatedAt": "2026-11-24T10:00:00.000Z",
}
AGENT = {
    "id": "ag-1", "name": "Trip planner", "description": "", "promptId": "p-1", "promptName": "trip-planner", "promptAlias": "production",
    "modelId": "m-1", "model": "gpt-4o-mini", "maxSteps": 8,
    "knowledgeBases": [{"id": "kb-1", "name": "Trip itineraries", "toolName": "search_trip_itineraries", "topK": 3}],
    "tools": [{"name": "get_city_weather", "executorType": "http", "versionNumber": 1}], "warnings": [],
    "createdAt": "2026-11-24T10:00:00.000Z", "updatedAt": "2026-11-24T10:00:00.000Z",
}


class Recorder:
    """An httpx transport that answers from a queue and keeps every request."""

    def __init__(self, *responses: httpx.Response) -> None:
        self.responses = list(responses)
        self.requests: List[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.requests.append(request)
        return self.responses.pop(0)

    def body(self, i: int = 0) -> Dict[str, Any]:
        return json.loads(self.requests[i].content)


def make_client(rec: Recorder) -> AcruxCore:
    return AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=httpx.MockTransport(rec), retry_interval=1, max_retries=0)


def ok(body: Any, status: int = 200) -> httpx.Response:
    return httpx.Response(status, json=body)


async def test_knowledge_base_crud_calls_the_routes_and_returns_dataclasses():
    rec = Recorder(ok(KB, 201), ok({"data": [KB]}), ok(KB), ok({**KB, "description": "Trips"}), httpx.Response(204))
    async with make_client(rec) as client:
        kb = await client.knowledge_bases.create("Trip itineraries", embedding_model_id="m-1", chunk_size=400)
        assert isinstance(kb, KnowledgeBase) and kb.embedding_model_id == "m-1" and kb.dimensions == 1536
        assert (rec.requests[0].method, str(rec.requests[0].url)) == ("POST", "http://localhost:3000/api/v1/knowledge-bases")
        assert rec.body(0) == {"name": "Trip itineraries", "embeddingModelId": "m-1", "chunkSize": 400}

        assert [k.id for k in await client.knowledge_bases.list()] == ["kb-1"]
        assert (await client.knowledge_bases.get("kb-1")).name == "Trip itineraries"
        assert str(rec.requests[2].url) == "http://localhost:3000/api/v1/knowledge-bases/kb-1"

        assert (await client.knowledge_bases.update("kb-1", description="Trips")).description == "Trips"
        assert rec.requests[3].method == "PATCH" and rec.body(3) == {"description": "Trips"}

        await client.knowledge_bases.delete("kb-1")
        assert (rec.requests[4].method, str(rec.requests[4].url)) == ("DELETE", "http://localhost:3000/api/v1/knowledge-bases/kb-1")


async def test_add_text_sends_json_and_returns_documents():
    rec = Recorder(ok({"data": [DOC]}, 201))
    async with make_client(rec) as client:
        docs = await client.knowledge_bases.add_text("kb-1", "lapland.md", "# Lapland")
    assert [d.id for d in docs] == ["doc-1"] and isinstance(docs[0], KnowledgeDocument) and docs[0].status == "pending"
    assert str(rec.requests[0].url) == "http://localhost:3000/api/v1/knowledge-bases/kb-1/documents"
    assert rec.body() == {"filename": "lapland.md", "text": "# Lapland"}


async def test_upload_files_sends_paths_and_bytes_as_multipart_files(tmp_path: Path):
    pdf = tmp_path / "guide.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    rec = Recorder(ok({"data": [DOC, {**DOC, "id": "doc-2", "filename": "guide.pdf"}]}, 201))
    async with make_client(rec) as client:
        docs = await client.knowledge_bases.upload_files("kb-1", [pdf, ("lapland.md", b"# Lapland")])

    assert [d.filename for d in docs] == ["lapland.md", "guide.pdf"]
    req = rec.requests[0]
    assert req.headers["content-type"].startswith("multipart/form-data; boundary=")
    assert req.headers["authorization"] == "Bearer test-key"
    raw = req.content
    assert b'name="files"; filename="guide.pdf"' in raw and b"%PDF-1.4 fake" in raw
    assert b'name="files"; filename="lapland.md"' in raw and b"# Lapland" in raw


async def test_documents_list_delete_and_reprocess():
    rec = Recorder(ok({"data": [DOC]}), httpx.Response(204), ok(DOC))
    async with make_client(rec) as client:
        assert [d.id for d in await client.knowledge_bases.list_documents("kb-1")] == ["doc-1"]
        await client.knowledge_bases.delete_document("kb-1", "doc-1")
        assert (await client.knowledge_bases.reprocess_document("kb-1", "doc-1")).status == "pending"
    assert (rec.requests[1].method, str(rec.requests[1].url)) == ("DELETE", "http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1")
    assert (rec.requests[2].method, str(rec.requests[2].url)) == ("POST", "http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/reprocess")


async def test_search_returns_scored_hits():
    hit = {"chunkId": "c-1", "documentId": "doc-1", "filename": "lapland.md", "content": "Season: winter", "score": 0.61}
    rec = Recorder(ok({"data": [hit]}))
    async with make_client(rec) as client:
        hits = await client.knowledge_bases.search("kb-1", "winter trip", top_k=3)
    assert hits == [KnowledgeSearchHit(chunk_id="c-1", document_id="doc-1", filename="lapland.md", content="Season: winter", score=0.61)]
    assert rec.body() == {"query": "winter trip", "topK": 3}


BASE = "http://localhost:3000/api/v1/knowledge-bases/kb-1"
HIT = {"chunkId": "c-1", "documentId": "doc-1", "filename": "a.md", "content": "x", "score": 0.5, "rerankScore": 0.9, "decision": 0.8}


async def test_create_takes_kind_and_chunk_strategy_and_a_tables_base_has_no_model():
    rec = Recorder(ok(KB, 201), ok({**KB, "kind": "tables", "embeddingModelId": None, "embeddingModel": None, "dimensions": None, "chunkStrategy": "recursive"}, 201))
    async with make_client(rec) as client:
        await client.knowledge_bases.create("Docs", embedding_model_id="m-1", chunk_strategy="markdown")
        tables = await client.knowledge_bases.create("Cities", kind="tables")
    assert rec.body(0) == {"name": "Docs", "embeddingModelId": "m-1", "chunkStrategy": "markdown"}
    assert rec.body(1) == {"name": "Cities", "kind": "tables"}
    assert tables.kind == "tables" and tables.embedding_model_id is None and tables.dimensions is None


async def test_old_payloads_without_the_new_fields_still_parse():
    kb = KnowledgeBase.from_dict(KB)
    assert (kb.kind, kb.chunk_strategy, kb.reingesting) == ("documents", "recursive", 0)
    doc = KnowledgeDocument.from_dict(DOC)
    assert (doc.content_hash, doc.search_uses_previous_version, doc.table_name, doc.columns, doc.row_count, doc.text) == ("", False, None, None, None, None)
    assert KnowledgeSearchHit.from_dict({"chunkId": "c", "score": 1}).rerank_score is None


async def test_update_sends_chunk_strategy_and_reads_reingesting():
    rec = Recorder(ok({**KB, "chunkStrategy": "fixed", "reingesting": 2}))
    async with make_client(rec) as client:
        kb = await client.knowledge_bases.update("kb-1", chunk_strategy="fixed")
    assert rec.body() == {"chunkStrategy": "fixed"} and kb.reingesting == 2 and kb.chunk_strategy == "fixed"


async def test_get_update_document_and_chunks():
    chunk = {"id": "c-1", "position": 0, "content": "hi", "tokenCount": 1, "edited": False}
    rec = Recorder(
        ok({**DOC, "text": "hello", "contentHash": "h"}), ok({**DOC, "searchUsesPreviousVersion": True}),
        ok({"data": [chunk]}), ok({**chunk, "content": "fixed", "edited": True}), httpx.Response(204),
    )
    async with make_client(rec) as client:
        got = await client.knowledge_bases.get_document("kb-1", "doc-1")
        assert got.text == "hello" and got.content_hash == "h"
        assert (rec.requests[0].method, str(rec.requests[0].url)) == ("GET", f"{BASE}/documents/doc-1")
        upd = await client.knowledge_bases.update_document("kb-1", "doc-1", text="new")
        assert upd.search_uses_previous_version and rec.requests[1].method == "PATCH" and rec.body(1) == {"text": "new"}
        assert await client.knowledge_bases.list_chunks("kb-1", "doc-1") == [KnowledgeChunk("c-1", 0, "hi", 1, False)]
        assert str(rec.requests[2].url) == f"{BASE}/documents/doc-1/chunks"
        edited = await client.knowledge_bases.update_chunk("kb-1", "doc-1", "c-1", "fixed")
        assert edited.edited and rec.requests[3].method == "PATCH" and rec.body(3) == {"content": "fixed"}
        assert str(rec.requests[3].url) == f"{BASE}/documents/doc-1/chunks/c-1"
        await client.knowledge_bases.delete_chunk("kb-1", "doc-1", "c-1")
        assert (rec.requests[4].method, str(rec.requests[4].url)) == ("DELETE", f"{BASE}/documents/doc-1/chunks/c-1")


async def test_row_methods_send_expected_hash_and_list_rows_pages():
    page = {"columns": [{"name": "city", "type": "VARCHAR"}], "rows": [["Oulu"]], "rowCount": 1, "truncated": False, "contentHash": "h1"}
    rec = Recorder(ok(page), ok(page), ok({**DOC, "contentHash": "h2"}, 201), ok({**DOC, "contentHash": "h3"}), ok({**DOC, "contentHash": "h4"}))
    rows = f"{BASE}/documents/doc-1/rows"
    async with make_client(rec) as client:
        res = await client.knowledge_bases.list_rows("kb-1", "doc-1", limit=10, offset=20)
        assert res == SqlResult(columns=page["columns"], rows=[["Oulu"]], row_count=1, truncated=False, content_hash="h1")
        assert (rec.requests[0].method, str(rec.requests[0].url)) == ("GET", f"{rows}?limit=10&offset=20")
        await client.knowledge_bases.list_rows("kb-1", "doc-1")
        assert str(rec.requests[1].url) == rows
        assert (await client.knowledge_bases.add_row("kb-1", "doc-1", {"city": "Espoo"}, "h1")).content_hash == "h2"
        assert rec.requests[2].method == "POST" and rec.body(2) == {"values": {"city": "Espoo"}, "expectedHash": "h1"}
        await client.knowledge_bases.update_row("kb-1", "doc-1", 3, {"city": "X"}, "h2")
        assert (rec.requests[3].method, str(rec.requests[3].url)) == ("PATCH", f"{rows}/3")
        assert rec.body(3) == {"values": {"city": "X"}, "expectedHash": "h2"}
        assert (await client.knowledge_bases.delete_row("kb-1", "doc-1", 3, "h3 /x")).content_hash == "h4"
        assert (rec.requests[4].method, str(rec.requests[4].url)) == ("DELETE", f"{rows}/3?expectedHash=h3%20%2Fx")


async def test_query_posts_sql_and_returns_a_result():
    result = {"columns": [{"name": "n", "type": "BIGINT"}], "rows": [[3]], "rowCount": 1, "truncated": False}
    rec = Recorder(ok(result))
    async with make_client(rec) as client:
        res = await client.knowledge_bases.query("kb-1", "SELECT 3 AS n")
    assert isinstance(res, SqlResult) and res.rows == [[3]] and res.content_hash is None
    assert (rec.requests[0].method, str(rec.requests[0].url)) == ("POST", f"{BASE}/query")
    assert rec.body() == {"sql": "SELECT 3 AS n"}


async def test_search_sends_rerank_and_decider_and_search_detailed_returns_dropped_and_stages():
    dropped = {**HIT, "chunkId": "c-2", "decision": 0.1}
    stages = {"rerank": {"ok": True}, "decide": {"ok": False, "error": "down"}}
    rec = Recorder(ok({"data": [HIT], "dropped": [dropped], "stages": stages}), ok({"data": [HIT], "dropped": [dropped], "stages": stages}), ok({"data": []}))
    kw = dict(top_k=4, rerank_model_id="m-rr", decider_model_id="m-9", decider_threshold=0.6)
    async with make_client(rec) as client:
        hits = await client.knowledge_bases.search("kb-1", "q", **kw)
        assert [h.rerank_score for h in hits] == [0.9] and hits[0].decision == 0.8
        assert rec.body(0) == {"query": "q", "topK": 4, "rerankModelId": "m-rr", "deciderModelId": "m-9", "deciderThreshold": 0.6}
        res = await client.knowledge_bases.search_detailed("kb-1", "q", **kw)
        assert isinstance(res, KnowledgeSearchResult) and res.dropped[0].decision == 0.1 and res.stages == stages
        empty = await client.knowledge_bases.search_detailed("kb-1", "q")
        assert empty == KnowledgeSearchResult(hits=[], dropped=[], stages={})


async def test_upload_files_types_docx_csv_and_xlsx():
    rec = Recorder(ok({"data": [DOC]}, 201))
    async with make_client(rec) as client:
        await client.knowledge_bases.upload_files("kb-1", [("a.docx", b"PK"), ("b.csv", b"x\n1"), ("c.xlsx", b"PK")])
    raw = rec.requests[0].content
    assert b"wordprocessingml.document" in raw and b"Content-Type: text/csv" in raw and b"spreadsheetml.sheet" in raw


async def test_agent_knowledge_bases_carry_rerank_and_decider_settings():
    kb = {
        "id": "kb-1", "name": "T", "toolName": "search_t", "topK": 3, "rerankModelId": "m-rr", "rerankModel": "jina-v3",
        "deciderModelId": "m-9", "deciderModel": "judge", "deciderThreshold": 0.7,
    }
    rec = Recorder(ok({**AGENT, "knowledgeBases": [kb]}, 201), ok(AGENT), ok(AGENT))
    ref = {"knowledge_base_id": "kb-1", "top_k": 3, "rerank_model_id": "m-rr", "decider_model_id": "m-9", "decider_threshold": 0.7}
    async with make_client(rec) as client:
        agent = await client.agents.create("a", prompt_id="p-1", knowledge_bases=[ref])
        assert rec.body(0)["knowledgeBases"] == [{"knowledgeBaseId": "kb-1", "topK": 3, "rerankModelId": "m-rr", "deciderModelId": "m-9", "deciderThreshold": 0.7}]
        k = agent.knowledge_bases[0]
        assert (k.rerank_model_id, k.rerank_model, k.decider_model_id, k.decider_model, k.decider_threshold) == ("m-rr", "jina-v3", "m-9", "judge", 0.7)
        assert (await client.agents.get("ag-1")).knowledge_bases[0].decider_threshold == 0.5
        await client.agents.update("ag-1", knowledge_bases=[{"knowledge_base_id": "kb-1", "rerank_model_id": None}])
    assert rec.body(2)["knowledgeBases"] == [{"knowledgeBaseId": "kb-1", "rerankModelId": None}]


async def test_api_errors_raise_with_status_and_code():
    rec = Recorder(ok({"error": {"code": "EMBEDDING_PROBE_FAILED", "message": "Could not embed with this model"}}, 400))
    async with make_client(rec) as client:
        with pytest.raises(AcruxCoreError) as info:
            await client.knowledge_bases.create("x", embedding_model_id="chat-model")
    assert info.value.status_code == 400
    assert "Could not embed" in str(info.value)


async def test_agent_crud_and_runs():
    run = {"id": "run-1", "agentId": "ag-1", "status": "succeeded", "output": "Lapland."}
    rec = Recorder(
        ok(AGENT, 201), ok({"data": [AGENT]}), ok(AGENT), ok({**AGENT, "maxSteps": 4}), httpx.Response(204),
        ok({"data": [run], "total": 1, "page": 2, "limit": 10}), ok(run),
    )
    async with make_client(rec) as client:
        agent = await client.agents.create(
            "Trip planner", prompt_id="p-1", model_id="m-1", knowledge_bases=[{"knowledge_base_id": "kb-1", "top_k": 3}]
        )
        assert isinstance(agent, Agent) and agent.knowledge_bases[0].tool_name == "search_trip_itineraries"
        assert agent.tools[0]["name"] == "get_city_weather"
        assert rec.body(0) == {"name": "Trip planner", "promptId": "p-1", "modelId": "m-1", "knowledgeBases": [{"knowledgeBaseId": "kb-1", "topK": 3}]}

        assert [a.id for a in await client.agents.list()] == ["ag-1"]
        assert (await client.agents.get("ag-1")).prompt_alias == "production"
        assert (await client.agents.update("ag-1", max_steps=4)).max_steps == 4
        assert rec.requests[3].method == "PATCH" and rec.body(3) == {"maxSteps": 4}
        await client.agents.delete("ag-1")
        assert (rec.requests[4].method, str(rec.requests[4].url)) == ("DELETE", "http://localhost:3000/api/v1/agents/ag-1")

        page = await client.agents.list_runs("ag-1", page=2, limit=10)
        assert str(rec.requests[5].url) == "http://localhost:3000/api/v1/agents/ag-1/runs?page=2&limit=10"
        assert page.total == 1 and isinstance(page.data[0], AgentRun) and page.data[0].output == "Lapland."
        assert (await client.agents.get_run("ag-1", "run-1")).id == "run-1"
        assert str(rec.requests[6].url) == "http://localhost:3000/api/v1/agents/ag-1/runs/run-1"


async def test_update_agent_can_clear_the_model_override():
    rec = Recorder(ok({**AGENT, "modelId": None, "model": None}))
    async with make_client(rec) as client:
        agent = await client.agents.update("ag-1", model_id=None)
    assert agent.model_id is None
    assert rec.body() == {"modelId": None}


def test_sync_client_exposes_knowledge_bases_and_agents_including_streaming():
    from acruxcore import AcruxCoreSync

    frames = (
        'event: run.started\ndata: {"type": "run.started", "runId": "run-1"}\n\n'
        'event: run.completed\ndata: {"type": "run.completed", "run": {"id": "run-1", "agentId": "ag-1", "status": "succeeded", "output": "Lapland."}}\n\n'
    )
    rec = Recorder(
        ok(KB, 201),
        ok({"data": [{"chunkId": "c-1", "documentId": "doc-1", "filename": "lapland.md", "content": "winter", "score": 0.6}]}),
        ok(AGENT, 201),
        httpx.Response(200, headers={"content-type": "text/event-stream"}, content=frames.encode()),
    )
    with AcruxCoreSync("test-key", "http://localhost:3000/api/v1", transport=httpx.MockTransport(rec), max_retries=0) as hub:
        assert hub.knowledge_bases.create("Trip itineraries", embedding_model_id="m-1").id == "kb-1"
        assert hub.knowledge_bases.search("kb-1", "winter")[0].score == 0.6
        assert hub.agents.create("Trip planner", prompt_id="p-1").id == "ag-1"
        events = list(hub.agents.stream("Trip planner", message="winter?"))
    assert [e.type for e in events] == ["run.started", "run.completed"]
    assert events[-1].run is not None and events[-1].run.output == "Lapland."


async def test_a_crawled_page_keeps_its_needs_content_status_source_and_url():
    page = {**DOC, "id": "doc-9", "status": "needs_content", "source": "sitemap", "sourceUrl": "https://example.com/pricing", "fetchedAt": "2026-12-01T10:00:00.000Z"}
    hit = {"chunkId": "c-1", "documentId": "doc-9", "filename": "pricing", "sourceUrl": "https://example.com/pricing", "content": "x", "score": 0.5}
    rec = Recorder(ok({"data": [page]}), ok({"data": [hit]}))
    async with make_client(rec) as client:
        [doc] = await client.knowledge_bases.list_documents("kb-1")
        [found] = await client.knowledge_bases.search("kb-1", "price")
    assert (doc.status, doc.source, doc.source_url, doc.fetched_at) == ("needs_content", "sitemap", "https://example.com/pricing", "2026-12-01T10:00:00.000Z")
    assert found.source_url == "https://example.com/pricing"


async def test_upload_files_reads_files_off_the_event_loop(tmp_path: Path):
    # A FIFO's read blocks until a writer arrives. The writer is a thread that waits
    # 0.3 s, so a read on the event loop would freeze every other task for that long.
    import asyncio
    import os
    import threading

    fifo = tmp_path / "slow.md"
    os.mkfifo(fifo)

    def writer() -> None:
        import time

        time.sleep(0.3)
        with open(fifo, "wb") as f:
            f.write(b"# Slow disk")

    ticks = 0

    async def ticker() -> None:
        nonlocal ticks
        while True:
            await asyncio.sleep(0.01)
            ticks += 1

    rec = Recorder(ok({"data": [{**DOC, "filename": "slow.md"}]}, 201))
    threading.Thread(target=writer, daemon=True).start()
    tick_task = asyncio.create_task(ticker())
    async with make_client(rec) as client:
        docs = await client.knowledge_bases.upload_files("kb-1", [fifo])
    tick_task.cancel()
    assert [d.filename for d in docs] == ["slow.md"]
    assert b"# Slow disk" in rec.requests[0].content
    assert ticks >= 10, f"the event loop was blocked while the file was read ({ticks} ticks in ~0.3 s)"


#: The shipped web nginx caps every /api/ body at 11 MB and answers a bigger one with HTML.
PROXY_LIMIT = 11 * 1024 * 1024
MB = 1024 * 1024
NGINX_413 = "<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>nginx</center></body></html>"


class BodyLimitProxy:
    """Plays nginx in front of the API: refuses a body over 11 MB with an HTML 413, and
    otherwise stores one document per multipart file part."""

    def __init__(self) -> None:
        self.sizes: List[int] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        import re

        body = request.read()
        self.sizes.append(len(body))
        if len(body) > PROXY_LIMIT:
            return httpx.Response(413, headers={"content-type": "text/html"}, text=NGINX_413)
        names = re.findall(rb'name="files"; filename="([^"]+)"', body)
        return ok({"data": [{**DOC, "id": f"d-{i}", "filename": n.decode()} for i, n in enumerate(names)]}, 201)


def proxied(proxy: BodyLimitProxy) -> AcruxCore:
    return AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=httpx.MockTransport(proxy), retry_interval=1, max_retries=0)


async def test_upload_files_sends_requests_that_fit_the_proxy_and_merges_the_documents():
    proxy = BodyLimitProxy()
    async with proxied(proxy) as client:
        docs = await client.knowledge_bases.upload_files("kb-1", [("a.txt", b"A" * 5 * MB), ("b.txt", b"B" * 5 * MB), ("c.txt", b"C" * 5 * MB)])
    assert [d.filename for d in docs] == ["a.txt", "b.txt", "c.txt"]
    assert len(proxy.sizes) > 1 and all(size <= PROXY_LIMIT for size in proxy.sizes)


async def test_upload_files_sends_a_10_mb_file_on_its_own():
    proxy = BodyLimitProxy()
    async with proxied(proxy) as client:
        docs = await client.knowledge_bases.upload_files("kb-1", [("s.txt", b"s"), ("big.txt", b"B" * 10 * MB), ("t.txt", b"t")])
    assert [d.filename for d in docs] == ["s.txt", "big.txt", "t.txt"]
    assert len(proxy.sizes) == 3


async def test_a_proxys_html_413_is_explained():
    async with proxied(BodyLimitProxy()) as client:
        with pytest.raises(AcruxCoreError) as info:
            await client.knowledge_bases.upload_files("kb-1", [("huge.txt", b"H" * 12 * MB)])
    assert (info.value.code, info.value.status_code) == ("API_ERROR", 413)
    assert "too large" in str(info.value)
