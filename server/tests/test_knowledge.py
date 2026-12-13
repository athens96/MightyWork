import pytest

from app.services.links import link_targets, rename_links, task_numbers
from tests.conftest import login


def test_link_parsing_ignores_code_and_dedupes():
    md = "보기 [[개발 가이드]] 와 [[개발  가이드|가이드]], [[API 규칙]]\n`[[코드 안]]`\n```\n[[블록 안]] MW-9\n```\nMW-3, MW-3, XMW-4, MW-12x"
    assert link_targets(md) == ["개발 가이드", "API 규칙"]
    assert task_numbers(md, "MW") == [3]


def test_rename_links_keeps_alias():
    md = "[[Old Page]] / [[old  page|별칭]] / [[Other]]"
    assert rename_links(md, "Old Page", "New") == "[[New]] / [[New|별칭]] / [[Other]]"


@pytest.fixture
def pid(project) -> str:
    return project["id"]


def page(client, pid, title, content="", parent_id=None):
    return client.post(f"/api/projects/{pid}/wiki/pages", json={"title": title, "content": content, "parent_id": parent_id}).json()


def test_outgoing_backlinks_and_task_mentions(auth_client, pid):
    t1 = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "로그인"}).json()  # MW-1
    guide = page(auth_client, pid, "개발 가이드", "규칙은 [[코딩 컨벤션]] 참고. 없는 [[미작성 문서]]. 관련 일감 MW-1, MW-99")
    conv = page(auth_client, pid, "코딩 컨벤션", "[[개발 가이드]] 로 돌아가기")
    page(auth_client, pid, "무관", "링크 없음")

    links = auth_client.get(f"/api/projects/{pid}/wiki/pages/{guide['id']}/links").json()
    assert links["outgoing"] == [{"title": "코딩 컨벤션", "page_id": conv["id"]}, {"title": "미작성 문서", "page_id": None}]
    assert [b["title"] for b in links["backlinks"]] == ["코딩 컨벤션"]
    assert [t["number"] for t in links["tasks"]] == [1] and links["missing_tasks"] == [99]

    refs = auth_client.get(f"/api/projects/{pid}/tasks/{t1['id']}/wiki-refs").json()
    assert [r["title"] for r in refs] == ["개발 가이드"]


def test_incoming_task_links_resolve_aliases_and_ignore_code(auth_client, pid):
    doc = auth_client.post(
        f"/api/projects/{pid}/wiki/pages",
        json={"title": "검토", "aliases": ["QA 체크"], "content": "MW-1 MW-99"},
    ).json()
    for description in ("[[검토]] [[검토]]", "[[qa  체크#항목]]", "`[[검토]]`", "~~~md\n[[검토]]\n~~~"):
        auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "확인", "description": description})
    data = auth_client.get(f"/api/projects/{pid}/wiki/pages/{doc['id']}/links").json()
    assert [t["number"] for t in data["tasks"]] == [1]
    assert [t["number"] for t in data["incoming_tasks"]] == [1, 2]
    assert data["missing_tasks"] == [99]


def test_rename_updates_links_in_pages_and_task_descriptions(auth_client, pid):
    target = page(auth_client, pid, "API 규칙")
    src = page(auth_client, pid, "개요", "[[API 규칙]] 과 [[api 규칙|규칙]]")
    t = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "x", "description": "참고: [[API 규칙]]"}).json()

    auth_client.patch(f"/api/projects/{pid}/wiki/pages/{target['id']}", json={"title": "REST API 규칙"})
    assert auth_client.get(f"/api/projects/{pid}/wiki/pages/{src['id']}").json()["content"] == "[[REST API 규칙]] 과 [[REST API 규칙|규칙]]"
    assert auth_client.get(f"/api/projects/{pid}/tasks/{t['id']}").json()["description"] == "참고: [[REST API 규칙]]"
    links = auth_client.get(f"/api/projects/{pid}/wiki/pages/{src['id']}/links").json()
    assert links["outgoing"][0]["page_id"] == target["id"]


def test_links_do_not_cross_projects(auth_client, pid):
    other = auth_client.post("/api/projects", json={"key": "OT", "name": "other"}).json()
    page(auth_client, other["id"], "비밀 문서")
    src = page(auth_client, pid, "개요", "[[비밀 문서]]")
    links = auth_client.get(f"/api/projects/{pid}/wiki/pages/{src['id']}/links").json()
    assert links["outgoing"] == [{"title": "비밀 문서", "page_id": None}]  # 다른 프로젝트 문서로 연결되지 않음


def test_search_ranks_title_over_body_and_finds_by_key(auth_client, pid):
    a = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "결제 모듈", "tags": ["pay"]}).json()  # MW-1
    b = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "기타", "description": "결제 화면 문구 수정"}).json()
    c = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "덧글로만"}).json()
    auth_client.post(f"/api/projects/{pid}/tasks/{c['id']}/comments", json={"body": "결제 쪽 영향 있음"})
    w = page(auth_client, pid, "결제 설계", "## 결제 흐름\n결제는 ...")

    hits = auth_client.get(f"/api/projects/{pid}/search", params={"q": "결제"}).json()
    ids = [h["id"] for h in hits]
    assert set(ids) == {a["id"], b["id"], c["id"], w["id"]}
    assert ids.index(a["id"]) < ids.index(b["id"]) and ids.index(w["id"]) < ids.index(b["id"])
    assert "결제" in next(h for h in hits if h["id"] == b["id"])["snippet"]

    by_key = auth_client.get(f"/api/projects/{pid}/search", params={"q": "mw-1"}).json()
    assert by_key[0]["id"] == a["id"] and by_key[0]["number"] == 1
    assert auth_client.get(f"/api/projects/{pid}/search", params={"q": ""}).status_code == 422


def test_knowledge_endpoints_require_membership(app, auth_client, pid):
    p = page(auth_client, pid, "문서")
    bob = login(app, "u2:bob@example.com")
    assert bob.get(f"/api/projects/{pid}/search", params={"q": "문서"}).status_code == 404
    assert bob.get(f"/api/projects/{pid}/wiki/pages/{p['id']}/links").status_code == 404


# ---------------------------------------------------------------- 별칭 · 링크 안 된 언급

from app.services.links import find_mentions


def test_find_mentions_skips_links_code_and_word_parts():
    md = "SSO 도입. [[SSO]] 링크됨. `SSO` 코드. SSOT 아님. [SSO 문서](http://x) 링크. 싱글사인온을 쓰자. sso 소문자"
    found = [t for _, _, t in find_mentions(md, ["SSO", "싱글사인온"])]
    assert found == ["SSO", "싱글사인온", "sso"]


def test_aliases_resolve_links_backlinks_and_search(auth_client, pid):
    sso = auth_client.post(f"/api/projects/{pid}/wiki/pages", json={"title": "싱글사인온", "aliases": [" SSO ", "sso", ""]}).json()
    assert sso["aliases"] == ["SSO"]  # 공백 정리·중복·빈 값 제거
    src = page(auth_client, pid, "인증 개요", "인증은 [[SSO]] 로 한다")

    links = auth_client.get(f"/api/projects/{pid}/wiki/pages/{src['id']}/links").json()
    assert links["outgoing"] == [{"title": "SSO", "page_id": sso["id"]}]
    back = auth_client.get(f"/api/projects/{pid}/wiki/pages/{sso['id']}/links").json()["backlinks"]
    assert [b["title"] for b in back] == ["인증 개요"]
    assert auth_client.get(f"/api/projects/{pid}/wiki/pages").json()[0]["aliases"] == ["SSO"]

    hits = auth_client.get(f"/api/projects/{pid}/search", params={"q": "sso"}).json()
    assert hits[0]["id"] == sso["id"]


def test_unlinked_mentions_and_link_all(auth_client, pid):
    target = auth_client.post(f"/api/projects/{pid}/wiki/pages", json={"title": "결제 설계", "aliases": ["Payment"]}).json()
    a = page(auth_client, pid, "개요", "결제 설계를 먼저 보자. Payment 흐름도 참고. 이미 [[결제 설계]] 링크")
    b = page(auth_client, pid, "무관", "관계 없는 문서")
    t = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "PG 연동", "description": "결제 설계 기준으로 구현"}).json()
    base = f"/api/projects/{pid}/wiki/pages/{target['id']}/unlinked-mentions"

    mentions = auth_client.get(base).json()
    assert [(m["source_type"], m["title"], m["count"]) for m in mentions] == [("wiki", "개요", 2), ("task", "PG 연동", 1)]
    assert "결제 설계를" in mentions[0]["snippets"][0]

    res = auth_client.post(f"{base}/link", json={"sources": [{"source_type": "wiki", "source_id": a["id"]}, {"source_type": "task", "source_id": t["id"]}]}).json()
    assert res == {"linked": 3, "documents": 2}
    content = auth_client.get(f"/api/projects/{pid}/wiki/pages/{a['id']}").json()["content"]
    assert content == "[[결제 설계]]를 먼저 보자. [[결제 설계|Payment]] 흐름도 참고. 이미 [[결제 설계]] 링크"
    assert auth_client.get(f"/api/projects/{pid}/tasks/{t['id']}").json()["description"] == "[[결제 설계]] 기준으로 구현"
    assert auth_client.get(base).json() == []  # 모두 링크됨
    back = auth_client.get(f"/api/projects/{pid}/wiki/pages/{target['id']}/links").json()["backlinks"]
    assert [x["title"] for x in back] == ["개요"]
    assert b["id"]  # 무관 문서는 언급 목록에 없음


def test_link_mentions_requires_edit(app, auth_client, pid):
    target = page(auth_client, pid, "결제 설계")
    src = page(auth_client, pid, "개요", "결제 설계 참고")
    auth_client.post(f"/api/projects/{pid}/members", json={"email": "bob@example.com", "permissions": ["view"]})
    bob = login(app, "u2:bob@example.com")
    url = f"/api/projects/{pid}/wiki/pages/{target['id']}/unlinked-mentions"
    assert bob.get(url).status_code == 200  # 보기는 가능
    assert bob.post(f"{url}/link", json={"sources": [{"source_type": "wiki", "source_id": src["id"]}]}).status_code == 403


# ---------------------------------------------------------------- 로컬 그래프

def test_local_graph_depth_and_edge_kinds(auth_client, pid):
    t1 = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "구현", "description": "[[설계]] 참고, 선행 MW-2"}).json()  # MW-1
    t2 = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "스펙"}).json()  # MW-2
    design = page(auth_client, pid, "설계", "규칙은 [[규칙]], 진행 MW-1")
    rules = page(auth_client, pid, "규칙", "세부는 [[세부 규칙]]")
    detail = page(auth_client, pid, "세부 규칙", "", parent_id=rules["id"])
    page(auth_client, pid, "고립", "연결 없음")

    g1 = auth_client.get(f"/api/projects/{pid}/wiki/pages/{design['id']}/graph").json()
    assert g1["center"] == f"wiki:{design['id']}"
    by_depth = {n["label"]: n["depth"] for n in g1["nodes"]}
    assert by_depth == {"설계": 0, "규칙": 1, "구현": 1}  # 1단계: 링크한 문서 + 언급한 일감(+일감이 링크해 온 것)
    kinds = {(e["source"], e["target"], e["kind"]) for e in g1["edges"]}
    assert (f"wiki:{design['id']}", f"wiki:{rules['id']}", "link") in kinds
    assert (f"wiki:{design['id']}", f"task:{t1['id']}", "mention") in kinds
    assert (f"task:{t1['id']}", f"wiki:{design['id']}", "link") in kinds

    g2 = auth_client.get(f"/api/projects/{pid}/wiki/pages/{design['id']}/graph", params={"depth": 2}).json()
    labels = {n["label"]: n for n in g2["nodes"]}
    assert set(labels) == {"설계", "규칙", "구현", "세부 규칙", "스펙"}  # 고립 문서는 없음
    assert labels["스펙"]["depth"] == 2 and labels["스펙"]["number"] == 2 and labels["스펙"]["status"] == "backlog"
    assert (f"wiki:{detail['id']}", f"wiki:{rules['id']}", "parent") in {(e["source"], e["target"], e["kind"]) for e in g2["edges"]}
    assert auth_client.get(f"/api/projects/{pid}/wiki/pages/{design['id']}/graph", params={"depth": 3}).status_code == 422
    assert t2["id"]


def test_graph_requires_membership(app, auth_client, pid):
    p = page(auth_client, pid, "문서")
    bob = login(app, "u2:bob@example.com")
    assert bob.get(f"/api/projects/{pid}/wiki/pages/{p['id']}/graph").status_code == 404


def test_global_search_across_accessible_projects(app, auth_client, pid):
    other = auth_client.post("/api/projects", json={"key": "OT", "name": "Other"}).json()
    t1 = auth_client.post(f"/api/projects/{pid}/tasks", json={"title": "배포 자동화 점검"}).json()
    w2 = page(auth_client, other["id"], "배포 자동화 런북", "롤백 절차")

    hits = auth_client.get("/api/search", params={"q": "배포 자동화"}).json()
    assert {(h["project_key"], h["kind"], h["id"]) for h in hits} == {
        ("MW", "task", t1["id"]),
        ("OT", "wiki", w2["id"]),
    }

    # prefer_project_id 로 지정된 프로젝트가 동점 시 우선
    prefer_other = auth_client.get("/api/search", params={"q": "배포 자동화", "prefer_project_id": other["id"]}).json()
    assert prefer_other[0]["project_key"] == "OT"

    # 접근 권한이 없는 프로젝트 결과는 노출되지 않음
    bob = login(app, "u2:bob@example.com")
    auth_client.post(f"/api/projects/{other['id']}/members", json={"email": "bob@example.com", "permissions": ["view"]})
    bob_hits = bob.get("/api/search", params={"q": "배포 자동화"}).json()
    assert [h["project_key"] for h in bob_hits] == ["OT"]
