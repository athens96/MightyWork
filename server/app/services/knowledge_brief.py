"""프로젝트 원문과 승인된 지식을 근거 단위로 묶는다. 모델 호출·쓰기 없이 REST와 MCP에서 공유한다."""

import hashlib
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.db import Database
from app.models.common import utcnow
from app.models.project import Project
from app.models.task import Task
from app.models.wiki import PageStatus, WikiPage
from app.services.graph import document_graph
from app.services.knowledge_qa import extract_keywords
from app.services.links import link_targets, norm_title, pages_by_title, project_pages, task_numbers


class BriefRequest(BaseModel):
    question: str = Field(default="", max_length=500)
    focus: str | None = Field(default=None, max_length=80, pattern=r"^(wiki|task):[a-zA-Z0-9_-]+$")
    include_comments: bool = True
    include_linked: bool = True
    limit: int = Field(default=8, ge=1, le=12, strict=True)

    @model_validator(mode="after")
    def require_input(self):
        if not self.question.strip() and not self.focus:
            raise ValueError("질문이나 기준 자료를 지정해 주세요.")
        return self


class Passage(BaseModel):
    kind: Literal["body", "decision", "definition", "comment", "open", "done"]
    text: str
    item_id: str | None = None
    updated_at: datetime | None = None


class BriefSource(BaseModel):
    ref: str
    kind: Literal["task", "wiki", "glossary", "entity"]
    id: str
    key: str | None
    title: str
    link: str
    status: str | None
    category: str | None
    verification: Literal["verified", "expired", "changed", "stale", "unverified"] | None
    updated_at: datetime
    reason: Literal["focus", "match", "linked"]
    passages: list[Passage]


class Connection(BaseModel):
    source: str
    target: str
    kind: str


class ModelInfo(BaseModel):
    name: str
    host: str


class KnowledgeBrief(BaseModel):
    question: str
    terms: list[str]
    sources: list[BriefSource]
    connections: list[Connection]
    truncated: bool
    revision: str = ""
    model: ModelInfo | None = None


@dataclass
class _Document:
    title: str
    body: str
    updated_at: datetime
    status: str | None = None
    category: str | None = None
    key: str | None = None
    verification: str | None = None
    aliases: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    extras: list[Passage] = field(default_factory=list)


def verification(page: WikiPage, now: datetime) -> str:
    if not page.verified_at:
        return "stale" if (now - page.updated_at).days >= 90 else "unverified"
    days = page.verify_valid_days if (page.verify_valid_days or 0) > 0 else 90
    if (now - page.verified_at).total_seconds() > days * 86400:
        return "expired"
    return "changed" if page.updated_at > page.verified_at else "verified"


_AI_HEADING = "### AI 요약 · 검토 필요"


def _without_generated_summary(text: str) -> str:
    """미검토 모델 문단이 다시 근거나 일감 연결로 쓰이는 것을 방지한다."""
    lines, skip = [], False
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith(("# ", "## ", "### ")):
            skip = line == _AI_HEADING
        if not skip:
            lines.append(raw)
    return "\n".join(lines)


def active_documents(db: Database, project: Project) -> tuple[list[WikiPage], list[Task]]:
    pages = [p for p in project_pages(db, project) if p.status != PageStatus.DEPRECATED]
    tasks = db.tasks.list(lambda t: t.project_id == project.id and t.deleted_at is None)
    for i, page in enumerate(pages):
        if _AI_HEADING in page.content:
            pages[i] = page.model_copy(update={"content": _without_generated_summary(page.content)})
    for i, task in enumerate(tasks):
        if _AI_HEADING in task.description:
            tasks[i] = task.model_copy(update={"description": _without_generated_summary(task.description)})
    return pages, tasks


_SOURCE_ROW = re.compile(r"^[-*+] +\[S[0-9]+\] +(?:→|.+ · \d{4}-\d{2}-\d{2}$)")


def _prose(text: str) -> str:
    """코드 예시와 이 도구가 추가한 인용 색인이 검색·재인용에 섞이지 않게 한다."""
    if not any(marker in text for marker in ("\x60\x60\x60", "~~~", "[S")):
        return text
    lines, fence = [], ""
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith(("\x60\x60\x60", "~~~")):
            if not fence or line.startswith(fence):
                fence = "" if fence else line[:3]
        elif not fence and not _SOURCE_ROW.match(line):
            lines.append(raw)
    return "\n".join(lines)


def _corpus(db: Database, project: Project, request: BriefRequest):
    pid = project.id
    pages, tasks = active_documents(db, project)
    _, edges = document_graph(project, pages, tasks, db.task_links.list(lambda link: link.project_id == pid))
    links = {(e.source, e.target, e.label or e.kind) for e in edges}
    docs: dict[str, _Document] = {}
    now = utcnow()
    for p in pages:
        docs[f"wiki:{p.id}"] = _Document(
            p.title, _prose(p.content), p.updated_at, p.status and p.status.value, p.page_type and p.page_type.value,
            aliases=p.aliases, tags=p.tags, verification=verification(p, now),
        )
    for t in tasks:
        doc = _Document(t.title, _prose(t.description), t.updated_at, t.stage.value, key=f"{project.key}-{t.number}", tags=t.tags)
        doc.extras = [Passage(kind="done" if i.done else "open", text=i.text, item_id=i.id) for i in t.checklist]
        docs[f"task:{t.id}"] = doc
    if request.include_comments:
        for kind, repo in (("task", db.comments), ("wiki", db.wiki_comments)):
            comments = repo.list(lambda c: c.project_id == pid)
            for c in sorted(comments, key=lambda item: (item.updated_at, item.id), reverse=True):
                node = f"{kind}:{c.task_id if kind == 'task' else c.page_id}"
                if node in docs and (body := _prose(c.body).strip()):
                    docs[node].extras.append(Passage(kind="comment", text=body, item_id=c.id, updated_at=c.updated_at))

    for g in db.glossary_terms.list(lambda g: g.project_id == pid):
        node = f"glossary:{g.id}"
        docs[node] = _Document(g.term, _prose(g.definition), g.updated_at, aliases=g.synonyms)
        if g.wiki_page_id:
            links.add((node, f"wiki:{g.wiki_page_id}", "link"))
        if g.broader_id:
            links.add((node, f"glossary:{g.broader_id}", "broader"))

    # 승인된 추출 결과라도 원문이 휴지통에 있거나 폐기되면 재노출하지 않는다.
    for e in db.knowledge_entities.list(lambda e: e.project_id == pid and e.status == "approved"):
        node = f"entity:{e.id}"
        origins = [f"{s.source_type}:{s.source_id}" for s in e.sources]
        if all(src in docs for src in origins):
            docs[node] = _Document(e.name, _prose(e.description), e.updated_at, e.status, e.kind.value, aliases=e.aliases)
            links.update((node, src, "source") for src in origins)
    for r in db.knowledge_relations.list(lambda r: r.project_id == pid and r.status == "approved"):
        origin = r.source_ref
        if not origin or f"{origin.source_type}:{origin.source_id}" in docs:
            links.add((f"entity:{r.source_entity_id}", f"entity:{r.target_entity_id}", r.kind.value))

    focus = set()
    if request.focus:
        if request.focus not in docs:
            raise LookupError("기준 자료를 찾을 수 없습니다.")
        focus.add(request.focus)
    else:
        numbers = task_numbers(request.question.upper(), project.key.upper())
        titles = link_targets(request.question)
        if numbers or titles:
            by_title = pages_by_title(pages)
            focus.update(f"task:{t.id}" for t in tasks if t.number in numbers)
            for name in titles:
                if page := by_title.get(norm_title(name)):
                    focus.add(f"wiki:{page.id}")
            if not focus:
                return {}, set(), set()
    return docs, links, focus


def _query_terms(question: str, docs: dict[str, _Document]) -> list[str]:
    keywords = extract_keywords(question)[:16]
    terms = dict.fromkeys(keywords)
    for node in sorted(docs):
        doc = docs[node]
        if not doc.aliases:
            continue
        names = [norm_title(n) for n in [doc.title, *doc.aliases]]
        if any(n in keywords or n == norm_title(question) for n in names):
            terms.update(dict.fromkeys(n for n in names if 2 <= len(n) <= 100))
        if len(terms) >= 24:
            break
    return list(terms)[:24]


def _rank(doc: _Document, terms: list[str], query: str) -> int:
    names = [norm_title(name) for name in [doc.title, *doc.aliases]]
    tags = [tag.casefold() for tag in doc.tags]
    body = "\n".join([doc.body, *(p.text for p in doc.extras)]).casefold()
    score = 50 if query in names else 0
    for term in terms:
        if any(term in name for name in names):
            score += 10
        elif term in tags:
            score += 6
        elif term in body:
            score += 3
    return score + (2 if score and doc.verification == "verified" else 0)


_CHECK = re.compile(r"^[-*+] +\[([ xX])\] +(.+)")
_DECISION = re.compile(r"^(?:[-*+]\s+)?(?:결정(?: ?사항)?|합의|decision)\s*[:：]", re.I)
_DECISION_HEADING = re.compile(r"^#{1,6}\s+(?:결정(?: ?사항| 기록)?|합의(?: ?사항)?|decisions?)\s*$", re.I)
_REFERENCE = re.compile(r"(?:^|\s)(?:[A-Z][A-Z0-9]{1,9}-[0-9]+|!?\[\[[^\]]+\]\])$")


def _passages(doc: _Document, kind: str, terms: list[str]) -> list[Passage]:
    # 원문 위치와 종류를 보존하고 긴 문단은 일치하는 구절 주변만 실어 보낸다.
    candidates = []
    in_decisions = False
    for line in doc.body.splitlines():
        line = line.strip()
        if not line:
            continue
        if re.match(r"^#{1,6}\s", line):
            in_decisions = bool(_DECISION_HEADING.match(line))
            continue
        if match := _CHECK.match(line):
            candidates.append(Passage(kind="open" if match[1] == " " else "done", text=match[2]))
        else:
            label = "definition" if kind in ("glossary", "entity") else "body"
            if _DECISION.match(line) or ((doc.category == "decision" or in_decisions) and not _REFERENCE.search(line)):
                label = "decision"
            candidates.append(Passage(kind=label, text=line))
    candidates.extend(doc.extras)
    weights = {"decision": 6, "definition": 6, "open": 5, "body": 4, "comment": 3, "done": 2}
    ranked = []
    for item in candidates:
        text = " ".join(item.text.split())
        lower = text.casefold()
        matches = [lower.index(term) for term in terms if term in lower]
        start = max(0, min(matches, default=0) - 100) if len(text) > 300 else 0
        excerpt = ("…" if start else "") + text[start:start + 300] + ("…" if len(text) > start + 300 else "")
        score = len(matches) * 10 + weights[item.kind]
        ranked.append((score, item.model_copy(update={"text": excerpt})))
    ranked.sort(key=lambda row: -row[0])
    # 첫 네 줄이 본문뿐이면 댓글과 할 일이 사라진다. 종류마다 우선 한 줄씩 배정한다.
    chosen, rest, seen, kinds = [], [], set(), set()
    for _, item in ranked:
        if (item.kind, item.text) in seen:
            continue
        seen.add((item.kind, item.text))
        (rest if item.kind in kinds else chosen).append(item)
        kinds.add(item.kind)
    return (chosen + rest)[:4]


def build_brief(
    db: Database, project: Project, request: BriefRequest, base_url: str = "", model: ModelInfo | None = None
) -> KnowledgeBrief:
    docs, links, focus = _corpus(db, project, request)
    question = request.question.strip()
    if not question:
        anchor = docs[request.focus]
        question = anchor.key or anchor.title
    terms = _query_terms(question, docs)
    if focus:
        scores = {node: 1 for node in focus}
    else:
        scores = {node: _rank(doc, terms, norm_title(question)) for node, doc in docs.items()}
    direct = [n for n, score in scores.items() if score > 0]
    direct.sort(key=lambda n: (-scores[n], -docs[n].updated_at.timestamp(), n))
    linked = set()
    if request.include_linked:
        seeds = set(direct[:3])
        for a, b, _ in links:
            if a in seeds and b in docs:
                linked.add(b)
            if b in seeds and a in docs:
                linked.add(a)
    linked.difference_update(direct)
    neighbors = sorted(linked, key=lambda n: (-_rank(docs[n], terms, norm_title(question)), -docs[n].updated_at.timestamp(), n))
    ordered = direct + neighbors
    refs = {node: f"S{i}" for i, node in enumerate(ordered[:request.limit], 1)}
    sources = []
    for node, ref in refs.items():
        doc = docs[node]
        kind, doc_id = node.split(":", 1)
        path = {
            "wiki": f"wiki/{doc_id}", "task": f"tasks/{doc_id}",
            "glossary": f"knowledge?tab=glossary&item={doc_id}", "entity": f"knowledge?tab=review&item={doc_id}",
        }[kind]
        sources.append(BriefSource(
            ref=ref, kind=kind, id=doc_id, key=doc.key, title=doc.title, status=doc.status,
            link=f"{base_url.rstrip('/')}/projects/{project.id}/{path}", category=doc.category,
            verification=doc.verification, updated_at=doc.updated_at,
            reason="focus" if node in focus else ("linked" if node in linked else "match"),
            passages=_passages(doc, kind, terms),
        ))
    connections = [
        Connection(source=refs[a], target=refs[b], kind=kind)
        for a, b, kind in sorted(links) if a in refs and b in refs
    ]
    brief = KnowledgeBrief(question=question, terms=terms, sources=sources, connections=connections, truncated=len(ordered) > len(refs), model=model)
    brief.revision = hashlib.sha256(brief.model_dump_json().encode()).hexdigest()
    return brief
