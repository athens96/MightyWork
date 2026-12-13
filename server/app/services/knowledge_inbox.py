"""원문을 전송하지 않고 프로젝트에서 다음에 정리할 지식을 찾는다."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

from app.db import Database
from app.models.common import utcnow
from app.models.project import Project
from app.models.task import PipelineStage, Task
from app.models.wiki import PageStatus, WikiPage
from app.services.graph import document_graph
from app.services.knowledge_brief import active_documents, verification


class InboxRow(BaseModel):
    id: str
    title: str
    key: str | None = None
    updated_at: datetime
    reason: Literal["undocumented", "draft", "review", "expired", "changed", "stale", "recent"]


class KnowledgeInbox(BaseModel):
    undocumented_count: int
    review_count: int
    undocumented: list[InboxRow]
    review: list[InboxRow]
    recent_tasks: list[InboxRow]
    recent_pages: list[InboxRow]


def _review_reason(page: WikiPage, now: datetime) -> str | None:
    if page.status in (PageStatus.DRAFT, PageStatus.REVIEW):
        return page.status.value
    state = verification(page, now)
    return state if state in ("expired", "changed", "stale") else None


def build_inbox(db: Database, project: Project, offset: int, limit: int) -> KnowledgeInbox:
    pages, tasks = active_documents(db, project)
    _, edges = document_graph(project, pages, tasks, [])
    linked = set()
    for edge in edges:
        if edge.source.startswith("wiki:") and edge.target.startswith("task:"):
            linked.add(edge.target)
        if edge.target.startswith("wiki:") and edge.source.startswith("task:"):
            linked.add(edge.source)
    now = utcnow()
    tasks.sort(key=lambda t: (-t.updated_at.timestamp(), t.id))
    pages.sort(key=lambda p: (-p.updated_at.timestamp(), p.id))
    missing = [t for t in tasks if t.stage == PipelineStage.DONE and f"task:{t.id}" not in linked]
    review = [(p, reason) for p in pages if (reason := _review_reason(p, now))]

    def row(doc: Task | WikiPage, reason: str) -> InboxRow:
        key = f"{project.key}-{doc.number}" if isinstance(doc, Task) else None
        return InboxRow(id=doc.id, key=key, title=doc.title, updated_at=doc.updated_at, reason=reason)

    return KnowledgeInbox(
        undocumented_count=len(missing), review_count=len(review),
        undocumented=[row(t, "undocumented") for t in missing[offset:offset + limit]],
        review=[row(p, reason) for p, reason in review[offset:offset + limit]],
        recent_tasks=[row(t, "recent") for t in tasks[:5]],
        recent_pages=[row(p, "recent") for p in pages[:5]],
    )
