from datetime import timedelta

from app.models.common import utcnow
from app.services.links import link_targets, rename_links
from tests.conftest import login


def test_wiki_section_is_not_part_of_the_page_name():
    md = "[[인증#정책|로그인]] ![[인증#예시]] [[#현재 문서]]"
    assert link_targets(md) == ["인증"]
    assert rename_links(md, "인증", "로그인 절차") == "[[로그인 절차#정책|로그인]] ![[로그인 절차#예시]] [[#현재 문서]]"


def test_graph_qa_excludes_trashed_tasks(auth_client, project):
    base = f"/api/projects/{project['id']}"
    task = auth_client.post(f"{base}/tasks", json={"title": "비공개초안"}).json()
    assert auth_client.delete(f"{base}/tasks/{task['id']}").status_code == 204
    qa = auth_client.post(f"{base}/knowledge/qa", json={"question": "비공개초안"}).json()
    assert qa["citations"] == []


def test_extraction_skips_trashed_task_relationships(auth_client, project):
    base = f"/api/projects/{project['id']}"
    for name in ["레이어A", "레이어B"]:
        auth_client.post(f"{base}/knowledge/entities", json={"name": name, "kind": "service"})
    task = auth_client.post(f"{base}/tasks", json={"title": "기록", "description": "레이어A는 레이어B를 호출한다."}).json()
    auth_client.delete(f"{base}/tasks/{task['id']}")
    assert auth_client.post(f"{base}/knowledge/extract").json()["relations_added"] == 0


def test_brief_traces_key_to_decision_comment_and_open_work(auth_client, project):
    base = f"/api/projects/{project['id']}"
    task = auth_client.post(f"{base}/tasks", json={
        "title": "세션 갱신", "description": "[[인증#정책]] 참고",
        "checklist": [{"text": "만료 테스트"}, {"text": "설계", "done": True}],
    }).json()
    auth_client.post(f"{base}/tasks/{task['id']}/comments", json={"body": "기기별 세션을 유지한다."})
    auth_client.post(f"{base}/wiki/pages", json={
        "title": "로그인 규칙", "aliases": ["인증"], "page_type": "decision", "status": "published",
        "content": "## 정책\n세션은 30분 후 만료한다.\n- [ ] 유효 기간 공지",
    })
    auth_client.post(f"{base}/wiki/pages", json={"title": "다른 일감", "content": "MW-10 또는 `MW-1`"})
    data = auth_client.post(f"{base}/knowledge/brief", json={"question": "mw-1"}).json()
    assert [s["title"] for s in data["sources"]] == ["세션 갱신", "로그인 규칙"]
    issue, wiki = data["sources"]
    assert issue["key"] == "MW-1" and issue["status"] == "backlog"
    assert {"open", "done", "comment"} <= {p["kind"] for p in issue["passages"]}
    assert any(p["kind"] == "decision" and "30분" in p["text"] for p in wiki["passages"])
    assert all(not p["text"].startswith("## ") for p in wiki["passages"])
    assert any(p["kind"] == "open" and "공지" in p["text"] for p in wiki["passages"])
    assert {"source": "S1", "target": "S2", "kind": "link"} in data["connections"]
    assert data["model"] is None


def test_brief_separates_decisions_from_references_and_example_code(auth_client, project):
    base = f"/api/projects/{project['id']}"
    page = auth_client.post(f"{base}/wiki/pages", json={
        "title": "운영 결정", "page_type": "decision",
        "content": "운영 적용 일감 MW-1\n세션을 30분 유지한다.\n- [S5] MW-1 업무 · 완료 · 2026-12-10\n~~~\n코드예시\n~~~",
    }).json()
    url = f"{base}/knowledge/brief"
    data = auth_client.post(url, json={"focus": f"wiki:{page['id']}"}).json()
    passages = data["sources"][0]["passages"]
    assert [p["text"] for p in passages if p["kind"] == "decision"] == ["세션을 30분 유지한다."]
    assert all("[S5]" not in p["text"] for p in passages)
    assert auth_client.post(url, json={"question": "코드예시"}).json()["sources"] == []
    note = auth_client.post(f"{base}/wiki/pages", json={
        "title": "회의록", "content": "### 결정 사항\n- 기존 쿠키를 폐기한다.\n### 논의\n사용자 설문",
    }).json()
    auth_client.post(f"{base}/wiki/pages/{note['id']}/comments", json={"body": "의견\n~~~\n테스트블록\n~~~"})
    data = auth_client.post(url, json={"focus": f"wiki:{note['id']}"}).json()
    assert "테스트블록" not in str(data)
    assert [p["text"] for p in data["sources"][0]["passages"] if p["kind"] == "decision"] == ["- 기존 쿠키를 폐기한다."]


def test_brief_is_scoped_to_member_and_live_project_sources(app, auth_client, project):
    base = f"/api/projects/{project['id']}"
    url = f"{base}/knowledge/brief"
    other = auth_client.post("/api/projects", json={"key": "PX", "name": "다른 프로젝트"}).json()
    foreign = auth_client.post(f"/api/projects/{other['id']}/wiki/pages", json={"title": "결제 외부"}).json()
    task = auth_client.post(f"{base}/tasks", json={"title": "결제"}).json()
    auth_client.post(f"{base}/tasks/{task['id']}/comments", json={"body": "영수증 발급"})
    auth_client.delete(f"{base}/tasks/{task['id']}")
    auth_client.post(f"{base}/wiki/pages", json={"title": "결제 폐기", "status": "deprecated"})
    for status in ("pending", "rejected", "approved"):
        auth_client.post(f"{base}/knowledge/entities", json={"name": f"결제 {status}", "kind": "service", "status": status})
    assert auth_client.post(url, json={"focus": f"wiki:{foreign['id']}"}).status_code == 404
    assert auth_client.post(url, json={"focus": f"task:{task['id']}"}).status_code == 404
    for invalid in ({"question": " "}, {"question": "결제", "limit": 13}, {"focus": "entity:bad"}):
        assert auth_client.post(url, json=invalid).status_code == 422
    for q in ("영수증", "MW-1", "없는단어"):
        assert auth_client.post(url, json={"question": q}).json()["sources"] == []
    bob = login(app, "u2:bob@example.com")
    assert bob.post(url, json={"question": "결제"}).status_code == 404
    auth_client.post(f"{base}/members", json={"email": "bob@example.com", "permissions": ["view"]})
    data = bob.post(url, json={"question": "결제"}).json()
    assert [s["title"] for s in data["sources"]] == ["결제 approved"]


def test_brief_preserves_source_selection_and_tracks_changed_comments(auth_client, project):
    base = f"/api/projects/{project['id']}"
    url = f"{base}/knowledge/brief"
    auth_client.post(f"{base}/glossary", json={"term": "통합 로그인", "definition": "인증", "synonyms": ["SSO"]})
    page = auth_client.post(f"{base}/wiki/pages", json={
        "title": "안내", "aliases": ["접속 가이드"], "content": "통합 로그인 구성\n~~~md\n- [ ] 코드 제외\n~~~",
    }).json()
    args = {"question": "SSO는 어떻게 구성하나요?"}
    data = auth_client.post(url, json=args).json()
    assert {s["title"] for s in data["sources"]} == {"안내", "통합 로그인"}
    assert auth_client.post(url, json=args).json()["revision"] == data["revision"]
    auth_client.post(f"{base}/wiki/pages/{page['id']}/comments", json={"body": "공유기기 재인증"})
    assert auth_client.post(url, json=args).json()["revision"] != data["revision"]
    assert auth_client.post(url, json={"question": "공유기기", "include_comments": False}).json()["sources"] == []
    focused = auth_client.post(url, json={"focus": f"wiki:{page['id']}"}).json()
    assert focused["sources"][0]["reason"] == "focus"
    assert "공유기기" in str(focused) and "코드 제외" not in str(focused)
    assert auth_client.post(url, json={"question": "[[접속 가이드]]"}).json()["sources"][0]["id"] == page["id"]
    limited = auth_client.post(url, json={**args, "limit": 1}).json()
    assert limited["truncated"] and len(limited["sources"]) == 1


def test_unreviewed_ai_copy_cannot_feed_itself_or_resolve_a_gap(auth_client, project):
    base = f"/api/projects/{project['id']}"
    auth_client.post(f"{base}/tasks", json={"title": "완료", "stage": "done"})
    auth_client.post(f"{base}/wiki/pages", json={
        "title": "팀 요약", "status": "draft",
        "content": "### AI 요약 · 검토 필요\n- **결정** 가짜결론 MW-1 [S2]\n  > 예전 인용문\n### 결정 기록\n기록은 30일간 보관한다.",
    })
    url = f"{base}/knowledge/brief"
    assert auth_client.post(url, json={"question":"가짜결론"}).json()["sources"] == []
    matched = auth_client.post(url, json={"question":"팀 요약"}).json()
    assert "30일간" in str(matched) and "예전 인용문" not in str(matched)
    assert auth_client.get(f"{base}/knowledge/inbox").json()["undocumented_count"] == 1


def test_inbox_tracks_real_links_and_rechecks_drafts(app, auth_client, project):
    base = f"/api/projects/{project['id']}"
    url = f"{base}/knowledge/inbox"
    for title, description in [("완료", ""), ("설계", "[[인증#정책]]"), ("적용", ""), ("취소", "")]:
        task = auth_client.post(f"{base}/tasks", json={"title": title, "stage": "done", "description": description}).json()
    auth_client.delete(f"{base}/tasks/{task['id']}")
    auth_client.post(f"{base}/wiki/pages", json={"title": "예전 문서", "status": "deprecated", "content": "MW-1"})
    auth_client.post(f"{base}/wiki/pages", json={
        "title": "세션", "aliases": ["인증"], "content": "MW-3 · `MW-1`", "status": "published",
    })
    assert login(app, "u2:bob@example.com").get(url).status_code == 404
    result = auth_client.get(url)
    assert result.status_code == 200
    data = result.json()
    assert [row["key"] for row in data["undocumented"]] == ["MW-1"]
    assert data["review_count"] == 0 and len(data["recent_tasks"]) == 3
    assert [row["title"] for row in data["recent_pages"]] == ["세션"]
    assert "content" not in data["recent_pages"][0] and "description" not in data["recent_tasks"][0]
    auth_client.post(f"{base}/wiki/pages", json={"title": "작업 기록", "status": "draft", "content": "MW-1"})
    data = auth_client.get(url).json()
    assert data["undocumented_count"] == 0 and data["review"][0]["reason"] == "draft"
    assert auth_client.get(f"{url}?limit=0").status_code == 422


def test_inbox_distinguishes_stale_expired_and_edited_pages(app, auth_client, project):
    base = f"/api/projects/{project['id']}"
    url = f"{base}/knowledge/inbox"
    pages = app.state.db.wiki_pages
    now = utcnow()
    for title, updated, verified in [("old", 100, None), ("valid", 100, 1), ("expired", 100, 92), ("changed", 1, 2)]:
        row = auth_client.post(f"{base}/wiki/pages", json={"title": title, "status": "published"}).json()
        page = pages.get(row["id"])
        page.updated_at = now - timedelta(days=updated)
        page.verified_at = now - timedelta(days=verified) if verified else None
        pages.update(page)
    data = auth_client.get(f"{url}?limit=2").json()
    assert data["review_count"] == 3 and len(data["review"]) == 2
    rows = data["review"] + auth_client.get(f"{url}?limit=2&offset=2").json()["review"]
    assert {row["title"]: row["reason"] for row in rows} == {"expired": "expired", "old": "stale", "changed": "changed"}
