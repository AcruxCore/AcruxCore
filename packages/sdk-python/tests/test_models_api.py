"""Unit tests for ``client.models``: the team's gateway models, so code can find a model's
id by the name the dashboard shows. The endpoint is tested in ``apps/api/src/gateway/``."""

from __future__ import annotations

from typing import List

import httpx

from acruxcore import AcruxCore, GatewayModel

MODEL = {
    "id": "07ef544a-7f17-435f-b2e7-a4c944646508", "publicName": "text-embedding-3-small",
    "upstreamModel": "text-embedding-3-small", "credentialId": "c-1", "credentialLabel": "OpenAI", "provider": "openai",
    "inputPricePerM": 0.02, "outputPricePerM": 0, "cachedInputPricePerM": None, "kind": "embedding", "fallbacks": [],
    "createdAt": "2026-11-24T14:14:43.178Z", "updatedAt": "2026-11-24T14:14:43.178Z",
}


async def test_list_returns_the_team_gateway_models():
    requests: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=[MODEL])

    async with AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=httpx.MockTransport(handler), max_retries=0) as client:
        models = await client.models.list()

    assert models == [
        GatewayModel(
            id=MODEL["id"], public_name="text-embedding-3-small", upstream_model="text-embedding-3-small",
            provider="openai", credential_label="OpenAI", input_price_per_m=0.02, output_price_per_m=0, kind="embedding",
        )
    ]
    assert (requests[0].method, str(requests[0].url)) == ("GET", "http://localhost:3000/api/v1/gateway/models")


async def test_list_with_kind_asks_the_api_for_that_kind_only():
    requests: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=[MODEL])

    async with AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=httpx.MockTransport(handler), max_retries=0) as client:
        models = await client.models.list(kind="embedding")

    assert models[0].kind == "embedding"
    assert str(requests[0].url) == "http://localhost:3000/api/v1/gateway/models?kind=embedding"


def test_sync_client_exposes_models():
    from acruxcore import AcruxCoreSync

    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=[MODEL]))
    with AcruxCoreSync("test-key", "http://localhost:3000/api/v1", transport=transport, max_retries=0) as hub:
        assert hub.models.list()[0].public_name == "text-embedding-3-small"


def test_kind_is_a_literal_matching_the_typescript_union():
    from typing import get_args, get_type_hints

    from acruxcore import GatewayModelKind

    assert get_args(GatewayModelKind) == ("chat", "embedding", "decision", "rerank")
    assert get_type_hints(GatewayModel)["kind"] == GatewayModelKind
    reranker = GatewayModel.from_dict({**MODEL, "publicName": "jina-v3", "provider": "jina", "kind": "rerank"})
    assert (reranker.provider, reranker.kind) == ("jina", "rerank")

async def test_a_rerank_model_billed_per_search_carries_its_search_price():
    rerank = {**MODEL, "publicName": "cohere-rerank", "upstreamModel": "rerank-v3.5", "provider": "cohere",
              "credentialLabel": "Cohere", "inputPricePerM": None, "outputPricePerM": None, "kind": "rerank",
              "searchPricePerK": 2}
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=[rerank]))
    async with AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=transport, max_retries=0) as client:
        model = (await client.models.list(kind="rerank"))[0]

    assert (model.provider, model.kind, model.search_price_per_k) == ("cohere", "rerank", 2)


async def test_a_model_without_a_search_price_reads_as_none():
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=[MODEL]))
    async with AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=transport, max_retries=0) as client:
        model = (await client.models.list())[0]

    assert model.search_price_per_k is None
