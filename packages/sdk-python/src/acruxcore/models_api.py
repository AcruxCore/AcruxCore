"""``client.models`` — the team's gateway models, read-only."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Dict, List, Literal, Optional
from urllib.parse import quote

if TYPE_CHECKING:  # avoids a circular import at runtime
    from .client import AcruxCore


#: What a gateway model is for: ``chat`` answers completions (agents, prompts, judges),
#: ``embedding`` embeds a knowledge base, ``decision`` is an attachment's decision model and
#: ``rerank`` an attachment's rerank model (on a ``jina`` connection). Matches the TS SDK's union.
GatewayModelKind = Literal["chat", "embedding", "decision", "rerank"]


@dataclass
class GatewayModel:
    """One model registered in the team's gateway.

    ``id`` is what ``agents.create(model_id=...)`` and
    ``knowledge_bases.create(embedding_model_id=...)`` take; ``public_name`` is the name the
    dashboard shows and callers send as ``model``.
    """

    id: str
    public_name: str
    upstream_model: str
    #: The connection's provider: ``openai``, ``anthropic``, ``gemini``, ``openai_compatible``,
    #: ``runware``, ``jina`` or ``cohere``.
    provider: str
    credential_label: str = ""
    input_price_per_m: Optional[float] = None
    output_price_per_m: Optional[float] = None
    #: USD per 1,000 searches, for a rerank model billed per search; ``None`` when not set.
    search_price_per_k: Optional[float] = None
    #: What the model is for (see :data:`GatewayModelKind`). Each agent and knowledge-base
    #: field accepts only its own kind; set it in Gateway → Models → Kind.
    kind: GatewayModelKind = "chat"

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "GatewayModel":
        """Builds a model from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            public_name=d.get("publicName", ""),
            upstream_model=d.get("upstreamModel", ""),
            provider=d.get("provider", ""),
            credential_label=d.get("credentialLabel", ""),
            input_price_per_m=d.get("inputPricePerM"),
            output_price_per_m=d.get("outputPricePerM"),
            search_price_per_k=d.get("searchPricePerK"),
            kind=d.get("kind", "chat"),
        )


class ModelsNamespace:
    """The team's gateway models, reached as ``client.models``. Read-only: register and edit
    models in the dashboard (Gateway → Models). Use it to find a model's id by its name.

    :param client: The owning client.
    """

    def __init__(self, client: "AcruxCore") -> None:
        self._client = client

    async def list(self, kind: Optional[GatewayModelKind] = None) -> List[GatewayModel]:
        """Lists the team's gateway models, newest first.

        Example: ``ids = {m.public_name: m.id for m in await client.models.list(kind="embedding")}``

        :param kind: ``"chat"``, ``"embedding"``, ``"decision"`` or ``"rerank"`` keeps only that kind;
            ``None`` lists every kind.
        :raises AcruxCoreError: ``API_ERROR`` on a non-2xx response (an unknown ``kind`` is a 400).
        """
        path = f"/gateway/models?kind={quote(kind)}" if kind else "/gateway/models"
        response = await self._client._request("GET", path, None, "listing models")
        data = self._client._parse_json_or_throw(response, "listing models")
        return [GatewayModel.from_dict(d) for d in data]
