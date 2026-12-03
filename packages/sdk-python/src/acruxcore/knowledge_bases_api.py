"""``client.knowledge_bases`` — hosted knowledge bases: documents and tables, editing, search, SQL."""

from __future__ import annotations

import asyncio
import mimetypes
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Sequence, Tuple, Union
from urllib.parse import quote

import httpx

if TYPE_CHECKING:  # avoids a circular import at runtime
    from .client import AcruxCore

#: Most file bytes sent in one upload request. The shipped web nginx refuses a body over
#: 11 MB with an HTML 413 (``client_max_body_size 11m``); 10 MB of files plus the multipart
#: envelope stays under it. A single file of up to the API's 10 MB limit is sent alone.
MAX_UPLOAD_REQUEST_BYTES = 10 * 1024 * 1024

#: Most files the API takes in one upload request (its ``MAX_FILES_PER_UPLOAD``).
MAX_FILES_PER_UPLOAD_REQUEST = 20

#: One file for :meth:`KnowledgeBasesNamespace.upload_files`: a path, or ``(filename, bytes)``.
UploadFile = Union[str, Path, Tuple[str, bytes]]


#: Types the stdlib may not know (``mimetypes`` reads the OS table), so they are fixed here.
_CONTENT_TYPES = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".csv": "text/csv",
    ".md": "text/markdown",
}


#: One multipart part: ``("files", (filename, bytes, content type))``.
_Part = Tuple[str, Tuple[str, bytes, str]]


def _read_upload_parts(files: Sequence[UploadFile]) -> List[_Part]:
    """Reads each path (a blocking disk read) and pairs every file with its content type.

    :param files: Paths, or ``(filename, bytes)`` pairs.
    :returns: The multipart parts, in order.
    :raises OSError: When a path cannot be read.
    """
    parts: List[_Part] = []
    for f in files:
        if isinstance(f, tuple):
            filename, data = f
        else:
            path = Path(f)
            filename, data = path.name, path.read_bytes()
        parts.append(("files", (filename, data, _content_type(filename))))
    return parts


def _upload_batches(parts: List[_Part]) -> List[List[_Part]]:
    """Splits ``parts`` in order into requests of at most :data:`MAX_UPLOAD_REQUEST_BYTES`
    of file bytes and :data:`MAX_FILES_PER_UPLOAD_REQUEST` files. A file bigger than the
    byte budget gets a request of its own, and the API answers it.

    :returns: The batches. No parts make one empty batch, so the API still answers an
        empty upload with its own 400.
    """
    batches: List[List[_Part]] = []
    batch_bytes = 0
    for part in parts:
        size = len(part[1][1])
        if not batches or len(batches[-1]) >= MAX_FILES_PER_UPLOAD_REQUEST or batch_bytes + size > MAX_UPLOAD_REQUEST_BYTES:
            batches.append([part])
            batch_bytes = size
        else:
            batches[-1].append(part)
            batch_bytes += size
    return batches or [[]]


def _encode_multipart(parts: List[_Part]) -> Tuple[bytes, str]:
    """Builds one multipart body from ``parts``. It copies every file's bytes, so run it
    in a worker thread.

    httpx builds the body and its boundary; the bytes then go through the client's normal
    retrying request with the returned Content-Type.

    :returns: The body and its ``multipart/form-data; boundary=…`` Content-Type.
    """
    encoded = httpx.Request("POST", "http://multipart.invalid", files=parts)
    return encoded.read(), encoded.headers["content-type"]


def _content_type(filename: str) -> str:
    """The multipart type for ``filename``: a fixed table for the supported extensions,
    else the stdlib's guess, else ``application/octet-stream``."""
    known = _CONTENT_TYPES.get(Path(filename).suffix.lower())
    return known or mimetypes.guess_type(filename)[0] or "application/octet-stream"


@dataclass
class KnowledgeBase:
    """A hosted knowledge base. ``dimensions`` is fixed by its embedding model."""

    id: str
    name: str
    description: str
    #: ``None`` for a tables base, which has no embedding model.
    embedding_model_id: Optional[str]
    #: The embedding model's public name; ``None`` for a tables base.
    embedding_model: Optional[str]
    #: ``None`` for a tables base.
    dimensions: Optional[int]
    chunk_size: int
    chunk_overlap: int
    document_count: int = 0
    chunk_count: int = 0
    #: ``documents`` (searched by meaning) or ``tables`` (queried with SQL).
    kind: str = "documents"
    #: ``recursive``, ``fixed``, ``markdown`` or ``semantic``.
    chunk_strategy: str = "recursive"
    #: Set by :meth:`KnowledgeBasesNamespace.update`: documents queued to be chunked again.
    reingesting: int = 0
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "KnowledgeBase":
        """Builds a knowledge base from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            name=d.get("name", ""),
            description=d.get("description", ""),
            embedding_model_id=d.get("embeddingModelId"),
            embedding_model=d.get("embeddingModel"),
            dimensions=d.get("dimensions"),
            chunk_size=d.get("chunkSize", 0),
            chunk_overlap=d.get("chunkOverlap", 0),
            document_count=d.get("documentCount", 0),
            chunk_count=d.get("chunkCount", 0),
            kind=d.get("kind", "documents"),
            chunk_strategy=d.get("chunkStrategy", "recursive"),
            reingesting=d.get("reingesting", 0),
            created_at=d.get("createdAt"),
            updated_at=d.get("updatedAt"),
        )


@dataclass
class KnowledgeDocument:
    """One stored document; its text is never returned. ``status`` goes ``pending`` →
    ``processing`` → ``ready``, or ``failed`` with ``error`` set. ``needs_content`` is a
    website page the crawler could not read (usually built with JavaScript): push its
    text with its ``source_url`` to fill it. A poller waiting for a settled document stops
    on ``ready``, ``failed`` or ``needs_content``."""

    id: str
    knowledge_base_id: str
    filename: str
    status: str
    mime_type: str = ""
    size_bytes: int = 0
    error: Optional[str] = None
    chunk_count: int = 0
    #: SHA-256 of the stored text. For a table, pass it back as ``expected_hash`` when editing rows.
    content_hash: str = ""
    #: True when the text changed after the chunks search uses were built.
    search_uses_previous_version: bool = False
    #: Tables bases: the SQL table this file is; ``None`` for a documents base.
    table_name: Optional[str] = None
    #: Tables bases: ``[{"name", "type"}]``; ``None`` for a documents base.
    columns: Optional[List[Dict[str, str]]] = None
    #: Tables bases: data rows, header excluded; ``None`` for a documents base.
    row_count: Optional[int] = None
    #: Full text; set only by :meth:`KnowledgeBasesNamespace.get_document`.
    text: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    #: ``upload`` (a file or pasted text), ``sitemap`` (read by the crawler) or ``push`` (text sent for a URL).
    source: str = "upload"
    #: The web page this document is; ``None`` for an upload.
    source_url: Optional[str] = None
    #: When the crawler last fetched the page or found it unchanged; ``None`` otherwise.
    fetched_at: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "KnowledgeDocument":
        """Builds a document from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            knowledge_base_id=d.get("knowledgeBaseId", ""),
            filename=d.get("filename", ""),
            status=d.get("status", ""),
            mime_type=d.get("mimeType", ""),
            size_bytes=d.get("sizeBytes", 0),
            error=d.get("error"),
            chunk_count=d.get("chunkCount", 0),
            content_hash=d.get("contentHash", ""),
            search_uses_previous_version=d.get("searchUsesPreviousVersion", False),
            table_name=d.get("tableName"),
            columns=d.get("columns"),
            row_count=d.get("rowCount"),
            text=d.get("text"),
            created_at=d.get("createdAt"),
            updated_at=d.get("updatedAt"),
            source=d.get("source", "upload"),
            source_url=d.get("sourceUrl"),
            fetched_at=d.get("fetchedAt"),
        )


@dataclass
class KnowledgeChunk:
    """One stored chunk (no vector). ``edited`` is true once a person changed the text."""

    id: str
    position: int
    content: str
    token_count: int = 0
    edited: bool = False

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "KnowledgeChunk":
        """Builds a chunk from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            position=d.get("position", 0),
            content=d.get("content", ""),
            token_count=d.get("tokenCount", 0),
            edited=d.get("edited", False),
        )


@dataclass
class SqlResult:
    """A SQL result. ``rows`` holds one list of values per row; ``row_count`` counts every row
    the query produced, ``truncated`` says rows past the returned page exist. ``content_hash``
    is set on :meth:`KnowledgeBasesNamespace.list_rows` pages."""

    columns: List[Dict[str, str]]
    rows: List[List[Any]]
    row_count: int = 0
    truncated: bool = False
    content_hash: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "SqlResult":
        """Builds a result from the API's camelCase JSON."""
        return cls(
            columns=d.get("columns", []),
            rows=d.get("rows", []),
            row_count=d.get("rowCount", 0),
            truncated=d.get("truncated", False),
            content_hash=d.get("contentHash"),
        )


@dataclass
class KnowledgeSearchHit:
    """One search result. ``score`` is ``1 - cosine distance``; higher is closer.
    ``rerank_score`` and ``decision`` are set when the rerank / decide stage ran."""

    chunk_id: str
    document_id: str
    filename: str
    content: str
    score: float
    rerank_score: Optional[float] = None
    decision: Optional[float] = None
    #: The web page the passage comes from (a crawled or pushed page); ``None`` for an upload.
    source_url: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "KnowledgeSearchHit":
        """Builds a hit from the API's camelCase JSON."""
        return cls(
            chunk_id=d["chunkId"],
            document_id=d.get("documentId", ""),
            filename=d.get("filename", ""),
            content=d.get("content", ""),
            score=d.get("score", 0.0),
            rerank_score=d.get("rerankScore"),
            decision=d.get("decision"),
            source_url=d.get("sourceUrl"),
        )


@dataclass
class KnowledgeSearchResult:
    """A search's full outcome: the kept ``hits``, the chunks the decider ``dropped`` and
    each stage's result (``{"rerank": {"ok": bool, "error"?: str}, "decide": {...}}``)."""

    hits: List[KnowledgeSearchHit]
    dropped: List[KnowledgeSearchHit] = field(default_factory=list)
    stages: Dict[str, Dict[str, Any]] = field(default_factory=dict)


class KnowledgeBasesNamespace:
    """Hosted knowledge bases, reached as ``client.knowledge_bases``. Documents are
    chunked and embedded on AcruxCore. Attach a base to an agent
    (``agents.create(..., knowledge_bases=[...])``) and the agent offers it to the model
    as a ``search_<name>`` tool; no tool binding needed.

    :param client: The owning client.
    """

    def __init__(self, client: "AcruxCore") -> None:
        self._client = client

    async def _json(self, method: str, path: str, body: Optional[Dict[str, Any]], context: str) -> Any:
        response = await self._client._request(method, path, body, context)
        return self._client._parse_json_or_throw(response, context)

    async def _empty(self, method: str, path: str, context: str) -> None:
        response = await self._client._request(method, path, None, context)
        if response.status_code >= 400:
            self._client._parse_json_or_throw(response, context)

    @staticmethod
    def _path(kb_id: str, *rest: str) -> str:
        return "/knowledge-bases/" + "/".join(quote(p, safe="") for p in (kb_id, *rest))

    async def create(
        self,
        name: str,
        *,
        embedding_model_id: Optional[str] = None,
        kind: Optional[str] = None,
        description: Optional[str] = None,
        chunk_size: Optional[int] = None,
        chunk_overlap: Optional[int] = None,
        chunk_strategy: Optional[str] = None,
    ) -> KnowledgeBase:
        """Creates a knowledge base.

        :param name: Unique per team; also names the agent's tool (``search_<name>`` or ``query_<name>``).
        :param embedding_model_id: A gateway model id that can embed; the server probes it.
            Required for a documents base, left out for a tables base.
        :param kind: ``documents`` (default) or ``tables`` (CSV/XLSX files queried with SQL).
        :param description: Tells the model when to use this base.
        :param chunk_size: Tokens per chunk, 100–2000. Server default 500. Documents only.
        :param chunk_overlap: Tokens shared by neighbouring chunks, 0–500. Server default 50.
        :param chunk_strategy: ``recursive`` (default), ``fixed``, ``markdown`` or ``semantic``.
        :returns: The new base.
        :raises AcruxCoreError: 400 ``EMBEDDING_PROBE_FAILED`` when the model cannot embed;
            409 ``KB_NAME_TAKEN``; 404 for an unknown model.
        """
        body: Dict[str, Any] = {"name": name}
        for key, value in (
            ("kind", kind),
            ("embeddingModelId", embedding_model_id),
            ("description", description),
            ("chunkSize", chunk_size),
            ("chunkOverlap", chunk_overlap),
            ("chunkStrategy", chunk_strategy),
        ):
            if value is not None:
                body[key] = value
        return KnowledgeBase.from_dict(await self._json("POST", "/knowledge-bases", body, "creating knowledge base"))

    async def list(self) -> List[KnowledgeBase]:
        """Lists the team's knowledge bases, with document and chunk totals.

        :raises AcruxCoreError: ``API_ERROR`` on a non-2xx response.
        """
        data = await self._json("GET", "/knowledge-bases", None, "listing knowledge bases")
        return [KnowledgeBase.from_dict(d) for d in data["data"]]

    async def get(self, kb_id: str) -> KnowledgeBase:
        """Fetches one knowledge base.

        :raises AcruxCoreError: 404 for an unknown or deleted base.
        """
        return KnowledgeBase.from_dict(await self._json("GET", self._path(kb_id), None, "fetching knowledge base"))

    async def update(
        self,
        kb_id: str,
        *,
        name: Optional[str] = None,
        description: Optional[str] = None,
        embedding_model_id: Optional[str] = None,
        chunk_size: Optional[int] = None,
        chunk_overlap: Optional[int] = None,
        chunk_strategy: Optional[str] = None,
    ) -> KnowledgeBase:
        """Updates a knowledge base; only the arguments you pass change. The embedding
        model can change only while the base has no documents. Changing a chunk setting
        queues the base's documents to be chunked again; the returned base's attribute
        ``reingesting`` says how many.

        :raises AcruxCoreError: 400 ``KB_MODEL_LOCKED``, or ``KB_KIND_MISMATCH`` for a
            documents-only setting on a tables base; 409 ``KB_NAME_TAKEN``.
        """
        body: Dict[str, Any] = {}
        for key, value in (
            ("name", name),
            ("description", description),
            ("embeddingModelId", embedding_model_id),
            ("chunkSize", chunk_size),
            ("chunkOverlap", chunk_overlap),
            ("chunkStrategy", chunk_strategy),
        ):
            if value is not None:
                body[key] = value
        data = await self._json("PATCH", self._path(kb_id), body, "updating knowledge base")
        return KnowledgeBase.from_dict(data)

    async def delete(self, kb_id: str) -> None:
        """Deletes a knowledge base with all its documents. Agents using it stop searching it.

        :raises AcruxCoreError: 404 for an unknown base.
        """
        await self._empty("DELETE", self._path(kb_id), "deleting knowledge base")

    async def add_text(self, kb_id: str, filename: str, text: str) -> List[KnowledgeDocument]:
        """Adds one document from text. It is chunked and embedded in the background:
        poll :meth:`list_documents` until its ``status`` is ``ready``.

        :param filename: Its extension (``.md`` or ``.txt``) sets the type.
        :param text: Up to 10 MB.
        :returns: The stored document, ``pending``.
        :raises AcruxCoreError: 400 for empty or oversized text.
        """
        data = await self._json("POST", self._path(kb_id, "documents"), {"filename": filename, "text": text}, "adding document")
        return [KnowledgeDocument.from_dict(d) for d in data["data"]]

    async def upload_files(self, kb_id: str, files: Sequence[UploadFile]) -> List[KnowledgeDocument]:
        """Uploads files: ``.pdf``, ``.md``, ``.txt`` or ``.docx`` to a documents base,
        ``.csv`` or ``.xlsx`` to a tables base; each up to 10 MB. They are sent in
        requests of at most 10 MB and 20 files (a proxy in front of AcruxCore refuses
        bigger bodies), so a call may make several requests; the documents come back
        merged, in upload order. Within one request every file is read before any is
        stored, so one unreadable file stores none of that request's files; files of
        earlier requests are already stored when a later one fails (check with
        :meth:`list_documents`).

        :param files: Paths, or ``(filename, bytes)`` pairs.
        :returns: The stored documents, ``pending``, in upload order.
        :raises AcruxCoreError: 400 for an unsupported type or an unreadable PDF; 413 for
            a file over 10 MB (over 11 MB, a proxy's 413 says the body is too large).
        """
        # Reading up to 20 files of 10 MB, and copying them into a body, would hold the
        # event loop for the whole time; a worker thread does both instead.
        parts = await asyncio.to_thread(_read_upload_parts, files)
        stored: List[KnowledgeDocument] = []
        for batch in _upload_batches(parts):
            content, content_type = await asyncio.to_thread(_encode_multipart, batch)
            response = await self._client._request_raw(
                "POST", self._path(kb_id, "documents"), content, content_type, "uploading documents"
            )
            data = self._client._parse_json_or_throw(response, "uploading documents")
            stored.extend(KnowledgeDocument.from_dict(d) for d in data["data"])
        return stored

    async def list_documents(self, kb_id: str) -> List[KnowledgeDocument]:
        """Lists a base's documents, newest first, with their processing status.

        :raises AcruxCoreError: 404 for an unknown base.
        """
        data = await self._json("GET", self._path(kb_id, "documents"), None, "listing documents")
        return [KnowledgeDocument.from_dict(d) for d in data["data"]]

    async def delete_document(self, kb_id: str, document_id: str) -> None:
        """Deletes a document and its chunks.

        :raises AcruxCoreError: 404 for an unknown document.
        """
        await self._empty("DELETE", self._path(kb_id, "documents", document_id), "deleting document")

    async def reprocess_document(self, kb_id: str, document_id: str) -> KnowledgeDocument:
        """Queues a ``failed`` document to be chunked and embedded again.

        :returns: The document, ``pending`` again.
        :raises AcruxCoreError: 409 ``DOCUMENT_NOT_FAILED`` for a document that did not fail.
        """
        data = await self._json("POST", self._path(kb_id, "documents", document_id, "reprocess"), None, "reprocessing document")
        return KnowledgeDocument.from_dict(data)

    @staticmethod
    def _search_body(
        query: str,
        top_k: Optional[int],
        rerank_model_id: Optional[str],
        decider_model_id: Optional[str],
        decider_threshold: Optional[float],
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"query": query}
        for key, value in (
            ("topK", top_k),
            ("rerankModelId", rerank_model_id),
            ("deciderModelId", decider_model_id),
            ("deciderThreshold", decider_threshold),
        ):
            if value is not None:
                body[key] = value
        return body

    async def search_detailed(
        self,
        kb_id: str,
        query: str,
        *,
        top_k: Optional[int] = None,
        rerank_model_id: Optional[str] = None,
        decider_model_id: Optional[str] = None,
        decider_threshold: Optional[float] = None,
    ) -> KnowledgeSearchResult:
        """Like :meth:`search`, but also returns the chunks the decider dropped and whether
        the rerank and decide stages ran.

        :returns: ``KnowledgeSearchResult(hits, dropped, stages)``.
        :raises AcruxCoreError: As :meth:`search`.
        """
        body = self._search_body(query, top_k, rerank_model_id, decider_model_id, decider_threshold)
        data = await self._json("POST", self._path(kb_id, "search"), body, "searching knowledge base")
        return KnowledgeSearchResult(
            hits=[KnowledgeSearchHit.from_dict(d) for d in data["data"]],
            dropped=[KnowledgeSearchHit.from_dict(d) for d in data.get("dropped") or []],
            stages=data.get("stages") or {},
        )

    async def search(
        self,
        kb_id: str,
        query: str,
        *,
        top_k: Optional[int] = None,
        rerank_model_id: Optional[str] = None,
        decider_model_id: Optional[str] = None,
        decider_threshold: Optional[float] = None,
    ) -> List[KnowledgeSearchHit]:
        """Searches a base: the query is embedded with the base's model and the closest
        chunks come back, then optionally reranked and filtered by a decider. This is what
        an agent's ``search_<name>`` tool returns. See :meth:`search_detailed` for the
        dropped chunks and stage outcomes.

        :param query: What to look for, in plain words.
        :param top_k: How many chunks, 1–20. Server default 5.
        :param rerank_model_id: A gateway model id of kind ``rerank`` (on the team's Jina connection).
        :param decider_model_id: A gateway model served by the Decisions API.
        :param decider_threshold: 0–1; chunks rated below it are dropped. Server default 0.5.
        :returns: The kept chunks, best first.
        :raises AcruxCoreError: 404 for an unknown base, rerank model or decider model; 400
            ``KB_KIND_MISMATCH`` on a tables base or ``MODEL_KIND_MISMATCH`` for a model of the
            wrong kind; a provider error when embedding fails. A failing rerank or decide stage
            is skipped and reported in :meth:`search_detailed`'s ``stages``.
        """
        return (
            await self.search_detailed(
                kb_id, query, top_k=top_k, rerank_model_id=rerank_model_id,
                decider_model_id=decider_model_id, decider_threshold=decider_threshold,
            )
        ).hits

    async def get_document(self, kb_id: str, document_id: str) -> KnowledgeDocument:
        """Fetches one document with its full text in ``text`` (for a table, the CSV text).

        :raises AcruxCoreError: 404 for an unknown document.
        """
        data = await self._json("GET", self._path(kb_id, "documents", document_id), None, "fetching document")
        return KnowledgeDocument.from_dict(data)

    async def update_document(
        self, kb_id: str, document_id: str, *, filename: Optional[str] = None, text: Optional[str] = None
    ) -> KnowledgeDocument:
        """Renames a document, replaces its text, or both. New text is chunked and embedded
        again in the background; until then search uses the previous version.

        :raises AcruxCoreError: 409 ``DOCUMENT_BUSY`` while its first ingest runs; 400 when
            neither argument is given.
        """
        body: Dict[str, Any] = {}
        if filename is not None:
            body["filename"] = filename
        if text is not None:
            body["text"] = text
        data = await self._json("PATCH", self._path(kb_id, "documents", document_id), body, "updating document")
        return KnowledgeDocument.from_dict(data)

    async def list_chunks(self, kb_id: str, document_id: str) -> List[KnowledgeChunk]:
        """Lists a document's chunks in order (no vectors).

        :raises AcruxCoreError: 404 for an unknown document.
        """
        data = await self._json("GET", self._path(kb_id, "documents", document_id, "chunks"), None, "listing chunks")
        return [KnowledgeChunk.from_dict(d) for d in data["data"]]

    async def update_chunk(self, kb_id: str, document_id: str, chunk_id: str, content: str) -> KnowledgeChunk:
        """Replaces one chunk's text (1–20000 characters); it is embedded again and marked ``edited``.

        :raises AcruxCoreError: 404 for an unknown chunk; 400 for empty content.
        """
        data = await self._json(
            "PATCH", self._path(kb_id, "documents", document_id, "chunks", chunk_id), {"content": content}, "updating chunk"
        )
        return KnowledgeChunk.from_dict(data)

    async def delete_chunk(self, kb_id: str, document_id: str, chunk_id: str) -> None:
        """Deletes one chunk.

        :raises AcruxCoreError: 404 for an unknown chunk.
        """
        await self._empty("DELETE", self._path(kb_id, "documents", document_id, "chunks", chunk_id), "deleting chunk")

    async def list_rows(
        self, kb_id: str, document_id: str, *, limit: Optional[int] = None, offset: Optional[int] = None
    ) -> SqlResult:
        """Reads a page of a table's rows (tables bases).

        :param limit: 1–200. Server default 50.
        :param offset: Rows to skip. Server default 0.
        :returns: The columns and rows; ``content_hash`` is the ``expected_hash`` for the next edit.
        :raises AcruxCoreError: 400 ``KB_KIND_MISMATCH`` on a documents base.
        """
        params = [f"{k}={v}" for k, v in (("limit", limit), ("offset", offset)) if v is not None]
        suffix = "?" + "&".join(params) if params else ""
        data = await self._json("GET", self._path(kb_id, "documents", document_id, "rows") + suffix, None, "listing rows")
        return SqlResult.from_dict(data)

    async def add_row(self, kb_id: str, document_id: str, values: Dict[str, Any], expected_hash: str) -> KnowledgeDocument:
        """Appends a row to a table.

        :param values: Column name to value (text, number, boolean or ``None``).
        :param expected_hash: The ``content_hash`` you last read.
        :returns: The table's document, with its new ``content_hash`` and ``row_count``.
        :raises AcruxCoreError: 409 ``TABLE_CHANGED`` when the table changed since
            ``expected_hash``; 400 ``ROW_INVALID`` for unknown columns or wrong types.
        """
        data = await self._json(
            "POST", self._path(kb_id, "documents", document_id, "rows"),
            {"values": values, "expectedHash": expected_hash}, "adding row",
        )
        return KnowledgeDocument.from_dict(data)

    async def update_row(
        self, kb_id: str, document_id: str, row_number: int, values: Dict[str, Any], expected_hash: str
    ) -> KnowledgeDocument:
        """Changes a row of a table.

        :param row_number: The 0-based row position.
        :param values: Column name to new value.
        :param expected_hash: The ``content_hash`` you last read.
        :raises AcruxCoreError: 409 ``TABLE_CHANGED``; 400 ``ROW_INVALID``.
        """
        data = await self._json(
            "PATCH", self._path(kb_id, "documents", document_id, "rows", str(row_number)),
            {"values": values, "expectedHash": expected_hash}, "updating row",
        )
        return KnowledgeDocument.from_dict(data)

    async def delete_row(self, kb_id: str, document_id: str, row_number: int, expected_hash: str) -> KnowledgeDocument:
        """Deletes a row of a table.

        :param row_number: The 0-based row position.
        :param expected_hash: The ``content_hash`` you last read; sent in the query string.
        :returns: The table's document, with its new ``content_hash`` and ``row_count``.
        :raises AcruxCoreError: 409 ``TABLE_CHANGED``; 400 ``ROW_INVALID`` for a missing row.
        """
        path = self._path(kb_id, "documents", document_id, "rows", str(row_number)) + "?expectedHash=" + quote(expected_hash, safe="")
        return KnowledgeDocument.from_dict(await self._json("DELETE", path, None, "deleting row"))

    async def query(self, kb_id: str, sql: str) -> SqlResult:
        """Runs one read-only SQL ``SELECT`` across a tables base's tables (the call an
        agent's ``query_<name>`` tool makes).

        :param sql: One ``SELECT`` or ``WITH … SELECT``, up to 20000 characters.
        :returns: Up to 200 rows; ``truncated`` says more existed.
        :raises AcruxCoreError: 400 ``SQL_NOT_SELECT`` / ``SQL_ERROR`` / ``KB_KIND_MISMATCH``;
            408 ``SQL_TIMEOUT``; 503 ``SQL_BUSY``.
        """
        data = await self._json("POST", self._path(kb_id, "query"), {"sql": sql}, "querying tables")
        return SqlResult.from_dict(data)
