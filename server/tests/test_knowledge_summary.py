import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from app.services.knowledge_summary import model_info
from tests.conftest import login


@pytest.fixture
def chat(app):
    calls = []
    reply = {"kind": "answer", "source": "S1", "text": "30분 뒤 만료됩니다.", "quote": "30분 후 만료"}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            result = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append((self.path, self.headers.get("Authorization"), result))
            content = json.dumps({"items": [reply]})
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"choices": [{"message": {"content": content}}]}).encode())

    server = HTTPServer(("127.0.0.1", 0), Handler)
    settings = app.state.settings
    settings.knowledge_ai_base_url = f"http://127.0.0.1:{server.server_port}/v1/"
    settings.knowledge_ai_model = "test-model"
    settings.knowledge_ai_api_key = "local-dummy"
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield calls, reply
    finally:
        server.shutdown()
        server.server_close()
        worker.join(2)


def test_model_is_optional_and_destination_is_server_controlled(auth_client, app, project):
    settings = app.state.settings
    settings.knowledge_ai_model = "local"
    for url in ("", "http://example.com/v1", "https://user:secret@example.com/v1", "https://example.com/v1?key=secret"):
        settings.knowledge_ai_base_url = url
        assert model_info(settings) is None
    url = f"/api/projects/{project['id']}/knowledge/brief"
    body = {"query": {"question": "q"}, "revision": "0" * 64, "refs": ["S1"], "url": "https://example.com/v1"}
    assert auth_client.post(f"{url}/summarize", json=body).status_code == 503


def test_model_gets_only_selected_fresh_passages_and_must_quote_them(app, auth_client, project, chat):
    calls, reply = chat
    base = f"/api/projects/{project['id']}"
    brief_url = f"{base}/knowledge/brief"
    url = f"{brief_url}/summarize"
    task = auth_client.post(f"{base}/tasks", json={"title": "세션", "description": "30분 후 만료된다."}).json()
    auth_client.post(f"{base}/wiki/pages", json={"title": "미선택 자료", "content": "MW-1\n전송 금지"})
    query = {"question": "MW-1"}
    brief = auth_client.post(brief_url, json=query).json()
    assert len(brief["sources"]) == 2
    assert brief["model"]["name"] == "test-model" and "local-dummy" not in str(brief)
    body = {"query": query, "refs": ["S1"], "revision": brief["revision"]}
    for invalid in ([], ["S9"], ["S1", "S1"]):
        assert auth_client.post(url, json={**body, "refs": invalid}).status_code == 422
    assert login(app, "bob:bob@example.com").post(url, json=body).status_code == 404
    assert not calls
    assert auth_client.post(url, json=body).json() == {"items": [reply]}
    path, auth, payload = calls[0]
    assert path == "/v1/chat/completions" and auth == "Bearer local-dummy"
    context = json.loads(payload["messages"][1]["content"])
    assert [s["ref"] for s in context["sources"]] == ["S1"]
    assert context["connections"] == []
    assert "전송 금지" not in str(payload) and task["id"] not in str(payload)
    reply["source"] = "S2"
    assert auth_client.post(url, json=body).status_code == 502
    reply.update(source="S1", quote="지어낸 인용문")
    assert auth_client.post(url, json=body).status_code == 502
    auth_client.patch(f"{base}/tasks/{task['id']}", json={"description": "60분 만료"})
    assert auth_client.post(url, json=body).status_code == 409
    assert len(calls) == 3


def test_draft_and_comment_citations_are_not_confirmed_decisions(auth_client, project, chat):
    _, reply = chat
    base = f"/api/projects/{project['id']}"
    url = f"{base}/knowledge/brief"
    reply["kind"] = "decision"
    for status, expected in (("draft", "caution"), ("review", "caution"), ("published", "decision")):
        page = auth_client.post(f"{base}/wiki/pages", json={
            "title": status, "status": status, "content": "30분 후 만료",
        }).json()
        query = {"focus": f"wiki:{page['id']}"}
        result = auth_client.post(url, json=query).json()
        payload = {"query": query, "revision": result["revision"], "refs": ["S1"]}
        assert auth_client.post(f"{url}/summarize", json=payload).json()["items"][0]["kind"] == expected
    auth_client.post(f"{base}/wiki/pages/{page['id']}/comments", json={"body": "60분으로 연장하자."})
    reply.update(quote="60분으로 연장", text="유효 시간을 연장합니다.")
    payload["revision"] = auth_client.post(url, json=query).json()["revision"]
    assert auth_client.post(f"{url}/summarize", json=payload).json()["items"][0]["kind"] == "caution"
