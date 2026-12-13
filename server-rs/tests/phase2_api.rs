use std::io::Cursor;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;
use zip::ZipArchive;

use mightywork_server::config::Settings;
use mightywork_server::db::Database;
use mightywork_server::security::{GoogleIdentity, GoogleVerifierFn};
use mightywork_server::{create_app, AppState};

#[path = "phase2_api/knowledge_brief.rs"]
mod knowledge_brief;

fn mock_google_verifier() -> GoogleVerifierFn {
    Arc::new(|credential: &str, _client_id: &str| {
        let cred = credential.to_string();
        Box::pin(async move {
            match cred.as_str() {
                "alice-token" => Ok(GoogleIdentity {
                    sub: "sub-alice".into(),
                    email: "alice@example.com".into(),
                    email_verified: true,
                    name: "Alice".into(),
                    picture: None,
                }),
                _ => Err("Invalid".into()),
            }
        })
    })
}

struct TestApp {
    router: axum::Router,
    _dir: TempDir,
}

impl TestApp {
    fn new() -> Self {
        Self::with_settings(Settings::from_env())
    }

    fn with_settings(mut settings: Settings) -> Self {
        let dir = TempDir::new().unwrap();
        settings.data_dir = dir.path().to_path_buf();
        settings.jwt_secret = "phase2-secret-0123456789".into();
        settings.google_client_id = "test-cid".into();
        settings.allowed_email_domains = vec![];
        settings.public_url = "https://mightywork.test".into();
        let db = Database::open(&settings.data_dir).unwrap();
        let state = AppState::new(settings, db).with_google_verifier(mock_google_verifier());
        Self {
            router: create_app(state),
            _dir: dir,
        }
    }

    async fn raw_req(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        content_type: Option<&str>,
        body: Vec<u8>,
    ) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(tok) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {tok}"));
        }
        if let Some(ct) = content_type {
            builder = builder.header(header::CONTENT_TYPE, ct);
        }
        let req = builder.body(Body::from(body)).unwrap();
        let resp = self.router.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes().to_vec();
        (status, headers, bytes)
    }

    async fn req(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (ct, bytes) = match body {
            Some(v) => (Some("application/json"), v.to_string().into_bytes()),
            None => (None, vec![]),
        };
        let (status, _, out) = self.raw_req(method, uri, token, ct, bytes).await;
        let json = if out.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&out)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&out).into()))
        };
        (status, json)
    }

    async fn setup(&self) -> (String, String) {
        let (st, auth) = self
            .req(
                Method::POST,
                "/api/auth/google",
                None,
                Some(json!({ "credential": "alice-token" })),
            )
            .await;
        assert_eq!(st, StatusCode::OK);
        let tok = auth["access_token"].as_str().unwrap().to_string();
        let (st, proj) = self
            .req(
                Method::POST,
                "/api/projects",
                Some(&tok),
                Some(json!({ "name": "Knowledge Hub", "key": "KH" })),
            )
            .await;
        assert_eq!(st, StatusCode::CREATED);
        (tok, proj["id"].as_str().unwrap().to_string())
    }
}

#[tokio::test]
async fn wiki_links_include_only_tasks_referencing_the_resolved_page() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    let (_, page) = app
        .req(
            Method::POST,
            &format!("{base}/wiki/pages"),
            Some(&tok),
            Some(json!({"title":"검토", "aliases":["QA 체크"], "content":"KH-1 KH-1 KH-5 KH-99"})),
        )
        .await;
    let page_id = page["id"].as_str().unwrap();
    let url = format!("{base}/wiki/pages/{page_id}/links");
    for (i, description) in [
        "[[검토]] 및 [[QA 체크|테스트]]",
        "[[qa   체크#항목]]",
        "`[[검토]]`\n\n~~~md\n[[검토]]\n~~~",
        "무관한 [[다른 문서]]",
        "[[검토]]",
    ]
    .iter()
    .enumerate()
    {
        let (st, task) = app
            .req(
                Method::POST,
                &format!("{base}/tasks"),
                Some(&tok),
                Some(json!({"title":format!("작업 {i}"), "description":description})),
            )
            .await;
        assert_eq!(st, StatusCode::CREATED);
        if i == 4 {
            let tid = task["id"].as_str().unwrap();
            let (st, _) = app.req(Method::DELETE, &format!("{base}/tasks/{tid}"), Some(&tok), None).await;
            assert_eq!(st, StatusCode::NO_CONTENT);
        }
    }
    let (_, other) = app
        .req(Method::POST, "/api/projects", Some(&tok), Some(json!({"name":"별도", "key":"ZZ"})))
        .await;
    let other_id = other["id"].as_str().unwrap();
    app.req(
        Method::POST,
        &format!("/api/projects/{other_id}/tasks"),
        Some(&tok),
        Some(json!({"title":"별도 일감", "description":"[[검토]]"})),
    ).await;
    let (st, result) = app.req(Method::GET, &url, Some(&tok), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(result["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(result["missing_tasks"], json!([5, 99]));
    let incoming = result["incoming_tasks"].as_array().expect("incoming task links");
    assert_eq!(incoming.len(), 2);
    assert_eq!(incoming[0]["number"], 1);
    assert_eq!(incoming[1]["number"], 2);
    assert!(incoming[0].get("description").is_none());
    let (st, _) = app.req(Method::GET, &url, None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn sse_search_links_unlinked_mentions_and_graphs() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // Create task and wiki pages
    let (_, task) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({
                "title": "인증 서버 전환",
                "description": "게이트웨이 모듈을 통해 JWT 발급",
                "version": "v1.0.0",
                "tags": ["auth"]
            })),
        )
        .await;
    let tid = task["id"].as_str().unwrap();

    // SSE once=true replays task.created
    let (st, headers, sse_bytes) = app
        .raw_req(
            Method::GET,
            &format!("/api/projects/{pid}/events?since=0&once=true"),
            Some(&tok),
            None,
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(headers
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("text/event-stream"));
    let sse_text = String::from_utf8_lossy(&sse_bytes);
    assert!(sse_text.contains("event: connected"), "sse: {sse_text}");
    assert!(sse_text.contains("event: task.created"), "sse: {sse_text}");

    let (_, p1) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages"),
            Some(&tok),
            Some(json!({
                "title": "게이트웨이",
                "aliases": ["API GW"],
                "content": "KH-1 작업을 처리합니다. GET /api/auth/me 구현.",
                "page_type": "spec"
            })),
        )
        .await;
    let p1_id = p1["id"].as_str().unwrap();

    // SSE replays wiki.created right after creating a wiki page
    let (st, _, wiki_sse) = app
        .raw_req(
            Method::GET,
            &format!("/api/projects/{pid}/events?since=0&once=true"),
            Some(&tok),
            None,
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let wiki_sse_text = String::from_utf8_lossy(&wiki_sse);
    assert!(wiki_sse_text.contains("event: wiki.created"), "sse: {wiki_sse_text}");
    assert!(wiki_sse_text.contains(p1_id), "sse: {wiki_sse_text}");

    let (_, p2) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages"),
            Some(&tok),
            Some(json!({
                "title": "아키텍처",
                "content": "이 문서는 [[게이트웨이]]에 의존하며 API GW 설정과 [[없는문서]]도 언급합니다."
            })),
        )
        .await;
    let p2_id = p2["id"].as_str().unwrap();

    // Project search (FTS5 Korean trigram + exact key match)
    let (st, hits) = app
        .req(Method::GET, &format!("/api/projects/{pid}/search?q=KH-1"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(hits[0]["kind"], "task");
    assert_eq!(hits[0]["score"], 100.0);

    let (st, global) = app
        .req(Method::GET, "/api/search?q=%EA%B2%8C%EC%9D%B4%ED%8A%B8%EC%9B%A8%EC%9D%B4", Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(global.as_array().unwrap().len() >= 2);

    // Page links & task wiki-refs
    let (st, links) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/wiki/pages/{p2_id}/links"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(links["outgoing"].as_array().unwrap().len(), 2);

    let (st, refs) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/tasks/{tid}/wiki-refs"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(refs[0]["id"], p1_id);

    // Unlinked mentions for p1 ("게이트웨이" in task + "API GW" in p2)
    let (st, mentions) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/wiki/pages/{p1_id}/unlinked-mentions"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(mentions.as_array().unwrap().len(), 2);

    // Link unlinked mentions
    let (st, linked) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages/{p1_id}/unlinked-mentions/link"),
            Some(&tok),
            Some(json!({ "sources": [{ "source_type": "task", "source_id": tid }] })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(linked["linked"], 1);
    assert_eq!(linked["documents"], 1);

    // Local graph & project graph
    let (st, lg) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/wiki/pages/{p1_id}/graph?depth=2"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(lg["nodes"].as_array().unwrap().len() >= 3);

    // Knowledge Base: Glossary + Extract + Approve + QA
    let (st, term) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/glossary"),
            Some(&tok),
            Some(json!({
                "term": "JWT",
                "definition": "JSON Web Token 기반 인증 토큰",
                "synonyms": ["액세스 토큰"]
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let term_id = term["id"].as_str().unwrap();

    let (st, usages) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/glossary/{term_id}/usages"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(!usages.as_array().unwrap().is_empty());

    let (st, ext) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/knowledge/extract"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(ext["entities_added"].as_u64().unwrap() >= 3);
    assert!(ext["relations_added"].as_u64().unwrap() >= 1);

    // Approve all extracted entities and relations, then query QA
    let (_, ents) = app
        .req(Method::GET, &format!("/api/projects/{pid}/knowledge/entities"), Some(&tok), None)
        .await;
    for e in ents.as_array().unwrap() {
        let eid = e["id"].as_str().unwrap();
        app.req(
            Method::PATCH,
            &format!("/api/projects/{pid}/knowledge/entities/{eid}"),
            Some(&tok),
            Some(json!({ "status": "approved" })),
        )
        .await;
    }
    let (_, rels) = app
        .req(Method::GET, &format!("/api/projects/{pid}/knowledge/relations"), Some(&tok), None)
        .await;
    for r in rels.as_array().unwrap() {
        let rid = r["id"].as_str().unwrap();
        app.req(
            Method::PATCH,
            &format!("/api/projects/{pid}/knowledge/relations/{rid}"),
            Some(&tok),
            Some(json!({ "status": "approved" })),
        )
        .await;
    }

    let (st, qa) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/knowledge/qa"),
            Some(&tok),
            Some(json!({ "question": "액세스 토큰과 게이트웨이는 무엇인가요?" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(qa["answer"].as_str().unwrap().contains("JWT"));
    assert!(!qa["citations"].as_array().unwrap().is_empty());

    let (st, pg) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/graph?include_knowledge=true"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(pg["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["kind"] == "glossary"));
}

#[tokio::test]
async fn calendar_view_persists_day_and_filters() {
    let app = TestApp::new();
    let (token, pid) = app.setup().await;
    let url = format!("/api/projects/{pid}/views");
    let filters = json!({"day": "2028-02-29", "cf_area": "앱", "done": "hide"});
    let (status, created) = app
        .req(
            Method::POST,
            &url,
            Some(&token),
            Some(json!({"name": "마감 달력", "layout": "calendar", "filters": filters})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (status, views) = app.req(Method::GET, &url, Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(views[0]["layout"], "calendar");
    assert_eq!(views[0]["filters"], filters);
    let (status, _) = app
        .req(
            Method::POST,
            &url,
            Some(&token),
            Some(json!({"name": "잘못된 보기", "layout": "bad", "filters": {}})),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn cycles_milestones_releases_triage_views_and_templates() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // Cycle + Milestone
    let (st, cyc) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/cycles"),
            Some(&tok),
            Some(json!({
                "name": "Sprint 1",
                "start_date": "2026-01-01",
                "end_date": "2026-01-14",
                "target_points": 10,
                "status": "active"
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let cid = cyc["id"].as_str().unwrap();

    let (st, ms) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/milestones"),
            Some(&tok),
            Some(json!({
                "name": "M1 Launch",
                "target_date": "2026-03-01",
                "status": "active"
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let msid = ms["id"].as_str().unwrap();

    // Two tasks in cycle & milestone & versions
    app.req(
        Method::POST,
        &format!("/api/projects/{pid}/tasks"),
        Some(&tok),
        Some(json!({
            "title": "Done Feature",
            "stage": "done",
            "cycle_id": cid,
            "milestone_id": msid,
            "version": "v1.0.0",
            "estimate": 3
        })),
    )
    .await;
    let (_, todo_task) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({
                "title": "Fix bug login",
                "stage": "todo",
                "cycle_id": cid,
                "milestone_id": msid,
                "version": "v1.0.0",
                "tags": ["bug"],
                "estimate": 5
            })),
        )
        .await;
    let todo_tid = todo_task["id"].as_str().unwrap();

    // Complete cycle -> rolls over 1 incomplete task to new Cycle 2!
    let (st, comp) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/cycles/{cid}/complete"),
            Some(&tok),
            Some(json!({ "rollover": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(comp["rolled_over_count"], 1);
    assert_eq!(comp["completed"]["status"], "completed");
    assert_eq!(comp["next_cycle"]["total_tasks"], 1);

    // Milestones progress 50%
    let (_, ms_list) = app
        .req(Method::GET, &format!("/api/projects/{pid}/milestones"), Some(&tok), None)
        .await;
    assert_eq!(ms_list[0]["progress_pct"], 50);

    // Releases + Changelog
    let (st, rels) = app
        .req(Method::GET, &format!("/api/projects/{pid}/releases"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rels["releases"][0]["version"], "v1.0.0");
    assert_eq!(rels["releases"][0]["status"], "in_progress");

    let (st, cl) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/releases/v1.0.0/changelog?include_unfinished=true"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(cl["markdown"].as_str().unwrap().contains("Done Feature"));
    assert!(cl["markdown"].as_str().unwrap().contains("Fix bug login"));

    // Triage + Public Intake
    let (st, intake) = app
        .req(
            Method::PUT,
            &format!("/api/projects/{pid}/intake"),
            Some(&tok),
            Some(json!({ "enabled": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let intake_token = intake["token"].as_str().unwrap();

    let (st, pub_sub) = app
        .req(
            Method::POST,
            &format!("/api/intake/{intake_token}"),
            None,
            Some(json!({
                "title": "External Bug Report",
                "description": "Crash on submit",
                "reporter_name": "Customer"
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let triage_id = pub_sub["task_id"].as_str().unwrap();

    let (st, decided) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/triage/{triage_id}/decide"),
            Some(&tok),
            Some(json!({ "action": "duplicate", "duplicate_of_id": todo_tid })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(decided["triage_status"], "declined");

    // Views & Templates
    let (st, view) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/views"),
            Some(&tok),
            Some(json!({ "name": "My Bugs", "layout": "list", "filters": { "tag": "bug" } })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let vid = view["id"].as_str().unwrap();
    let (st, _) = app
        .req(Method::DELETE, &format!("/api/projects/{pid}/views/{vid}"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    let (st, tpl) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/task-templates"),
            Some(&tok),
            Some(json!({ "name": "Bug Report", "title_prefix": "[BUG] ", "checklist": ["Repro"] })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let tpl_id = tpl["id"].as_str().unwrap();
    let (st, tpl_u) = app
        .req(
            Method::PATCH,
            &format!("/api/projects/{pid}/task-templates/{tpl_id}"),
            Some(&tok),
            Some(json!({ "priority": "urgent" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(tpl_u["priority"], "urgent");
}

#[tokio::test]
async fn attachments_and_wiki_export_import() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // Upload PNG attachment
    let boundary = "----mwtestboundary";
    let mut mp = Vec::new();
    mp.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"logo.png\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    mp.extend_from_slice(b"\x89PNG\r\n\x1a\nfakeimg");
    mp.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let (st, _, body) = app
        .raw_req(
            Method::POST,
            &format!("/api/projects/{pid}/attachments"),
            Some(&tok),
            Some(&format!("multipart/form-data; boundary={boundary}")),
            mp,
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let att: Value = serde_json::from_slice(&body).unwrap();
    let att_id = att["id"].as_str().unwrap();

    // Download attachment -> inline image/png
    let (st, headers, bytes) = app
        .raw_req(
            Method::GET,
            &format!("/api/projects/{pid}/attachments/{att_id}"),
            Some(&tok),
            None,
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(headers.get(header::CONTENT_TYPE).unwrap(), "image/png");
    assert!(headers
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("inline;"));
    assert_eq!(bytes, b"\x89PNG\r\n\x1a\nfakeimg");

    // Reject disallowed HTML upload (415)
    let mut mp_html = Vec::new();
    mp_html.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"evil.html\"\r\nContent-Type: text/html\r\n\r\n<script>alert(1)</script>\r\n--{boundary}--\r\n"
        )
        .as_bytes(),
    );
    let (st, _, _) = app
        .raw_req(
            Method::POST,
            &format!("/api/projects/{pid}/attachments"),
            Some(&tok),
            Some(&format!("multipart/form-data; boundary={boundary}")),
            mp_html,
        )
        .await;
    assert_eq!(st, StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // Import Markdown with YAML front matter + local image stripping
    let md_upload = "---\ntitle: \"가져온 문서\"\naliases: [\"별칭1\"]\ntags: [\"docs\"]\ntype: \"guide\"\nstatus: \"published\"\n---\n\n# 무시될 제목\n\n본문 내용 ![](local.png) <script>xss()</script>\n";
    let mut mp_md = Vec::new();
    mp_md.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"doc.md\"\r\nContent-Type: text/markdown\r\n\r\n{md_upload}\r\n--{boundary}--\r\n"
        )
        .as_bytes(),
    );
    let (st, _, imp_bytes) = app
        .raw_req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/import"),
            Some(&tok),
            Some(&format!("multipart/form-data; boundary={boundary}")),
            mp_md,
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let imp: Value = serde_json::from_slice(&imp_bytes).unwrap();
    assert_eq!(imp["title"], "가져온 문서");
    assert_eq!(imp["aliases"][0], "별칭1");
    assert_eq!(imp["page_type"], "guide");
    assert!(!imp["content"].as_str().unwrap().contains("local.png"));
    let page_id = imp["id"].as_str().unwrap();

    // Export HTML -> raw <script> escaped!
    let (st, _, html_bytes) = app
        .raw_req(
            Method::GET,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/export?format=html"),
            Some(&tok),
            None,
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let html_str = String::from_utf8_lossy(&html_bytes);
    assert!(html_str.contains("&lt;script&gt;xss()&lt;/script&gt;"), "html: {html_str}");

    // Export MD -> front matter preserved
    let (st, _, md_bytes) = app
        .raw_req(
            Method::GET,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/export?format=md"),
            Some(&tok),
            None,
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let md_out = String::from_utf8_lossy(&md_bytes);
    assert!(md_out.starts_with("---\ntitle: \"가져온 문서\""));

    // Export ZIP -> contains wiki/*.md and wiki.html
    let (st, _, zip_bytes) = app
        .raw_req(
            Method::GET,
            &format!("/api/projects/{pid}/wiki/export.zip"),
            Some(&tok),
            None,
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let mut z = ZipArchive::new(Cursor::new(zip_bytes)).unwrap();
    let mut names = Vec::new();
    for i in 0..z.len() {
        names.push(z.by_index(i).unwrap().name().to_string());
    }
    assert!(names.iter().any(|n| n == "wiki.html"));
    assert!(names.iter().any(|n| n.ends_with(".md")));
}

#[tokio::test]
async fn wiki_inline_comments_verify_templates_and_project_insights() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // 1. Create wiki page
    let (st, page) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages"),
            Some(&tok),
            Some(json!({ "title": "API 설계서", "content": "응답 타임아웃은 20초로 제한합니다." })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let page_id = page["id"].as_str().unwrap();

    // 2. Inline comment with quote
    let (st, cmt) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/comments"),
            Some(&tok),
            Some(json!({ "body": "30초로 늘리는 건 어떨까요?", "quote": "응답 타임아웃은 20초" })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(cmt["quote"], "응답 타임아웃은 20초");

    // 3. Verify page (valid 180d) & clear
    let (st, verified) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/verify"),
            Some(&tok),
            Some(json!({ "valid_days": 180 })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(verified["verified_at"].is_string());
    assert_eq!(verified["verify_valid_days"], 180);

    let (st, list_pages) = app
        .req(Method::GET, &format!("/api/projects/{pid}/wiki/pages"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list_pages[0]["verify_valid_days"], 180);

    let (st, unverified) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/verify"),
            Some(&tok),
            Some(json!({ "clear": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(unverified["verified_at"].is_null());

    // 4. Custom Wiki Template CRUD
    let (st, tpl) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/templates"),
            Some(&tok),
            Some(json!({
                "name": "주간 배포 노트",
                "description": "정기 배포 점검 템플릿",
                "title_template": "배포 노트 {{date}}",
                "content": "## 배포 항목\n- [ ] 점검",
                "page_type": "reference",
                "status": "draft",
                "tags": ["deploy"]
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let tpl_id = tpl["id"].as_str().unwrap();

    let (st, tpls) = app
        .req(Method::GET, &format!("/api/projects/{pid}/wiki/templates"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(tpls.as_array().unwrap().len(), 1);

    let (st, updated_tpl) = app
        .req(
            Method::PATCH,
            &format!("/api/projects/{pid}/wiki/templates/{tpl_id}"),
            Some(&tok),
            Some(json!({ "name": "릴리즈 배포 노트" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(updated_tpl["name"], "릴리즈 배포 노트");

    let (st, _) = app
        .req(
            Method::DELETE,
            &format!("/api/projects/{pid}/wiki/templates/{tpl_id}"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // 5. Project Flow Insights API
    let (st, t1) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({ "title": "인사이트 집계 테스트", "stage": "todo", "estimate": 5 })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let tid = t1["id"].as_str().unwrap();

    let (st, _) = app
        .req(
            Method::PATCH,
            &format!("/api/projects/{pid}/tasks/{tid}"),
            Some(&tok),
            Some(json!({ "stage": "in_progress" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _) = app
        .req(
            Method::PATCH,
            &format!("/api/projects/{pid}/tasks/{tid}"),
            Some(&tok),
            Some(json!({ "stage": "done" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, ins) = app
        .req(Method::GET, &format!("/api/projects/{pid}/insights?days=30"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ins["summary"]["completed_in_window"], 1);
    assert_eq!(ins["stage_bottlenecks"].as_array().unwrap().len(), 5);
    assert!(ins["weekly_throughput"].as_array().unwrap().len() >= 4);
    assert_eq!(ins["workload"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn wiki_share_and_vault_import() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // 1. Create page & configure public share link
    let (st, page) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/pages"),
            Some(&tok),
            Some(json!({
                "title": "공유 테스트 문서",
                "content": "# 요약\n\n외부 공개 본문입니다.\n\n```mw-tasks\n{\"view\":\"internal-filter\"}\n```\n\n공개 꼬리말",
                "tags": ["public"]
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let page_id = page["id"].as_str().unwrap();

    // Initially disabled
    let (st, cfg) = app
        .req(Method::GET, &format!("/api/projects/{pid}/wiki/pages/{page_id}/share"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(cfg["enabled"], false);

    // Enable with 30 days expiry
    let (st, enabled) = app
        .req(
            Method::PUT,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/share"),
            Some(&tok),
            Some(json!({ "enabled": true, "expires_days": 30 })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(enabled["enabled"], true);
    let share_token = enabled["token"].as_str().unwrap().to_string();
    assert!(!share_token.is_empty());
    assert!(enabled["expires_at"].is_string());

    // Public fetch WITHOUT auth token succeeds
    let (st, pub_doc) = app
        .req(Method::GET, &format!("/api/public/wiki/{share_token}"), None, None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pub_doc["title"], "공유 테스트 문서");
    assert!(pub_doc["content"].as_str().unwrap().contains("외부 공개 본문입니다."));

    let shared = pub_doc["content"].as_str().unwrap();
    assert!(!shared.contains("internal-filter"));
    assert!(shared.contains("공개 꼬리말"));
    let (_, internal) = app
        .req(Method::GET, &format!("/api/projects/{pid}/wiki/pages/{page_id}"), Some(&tok), None)
        .await;
    assert!(internal["content"].as_str().unwrap().contains("internal-filter"));

    // Rotate token -> old token returns 404, new token returns 200
    let (st, rotated) = app
        .req(
            Method::PUT,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/share"),
            Some(&tok),
            Some(json!({ "enabled": true, "rotate_token": true })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let new_token = rotated["token"].as_str().unwrap().to_string();
    assert_ne!(new_token, share_token);

    let (st, _) = app
        .req(Method::GET, &format!("/api/public/wiki/{share_token}"), None, None)
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (st, pub_doc2) = app
        .req(Method::GET, &format!("/api/public/wiki/{new_token}"), None, None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pub_doc2["title"], "공유 테스트 문서");

    // Disable -> returns 404
    let (st, _) = app
        .req(
            Method::PUT,
            &format!("/api/projects/{pid}/wiki/pages/{page_id}/share"),
            Some(&tok),
            Some(json!({ "enabled": false })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _) = app
        .req(Method::GET, &format!("/api/public/wiki/{new_token}"), None, None)
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // 2. Obsidian Vault ZIP import (with common root wrapper, nested folder, YAML frontmatter)
    let mut zip_buf = std::io::Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut zip_buf);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("MyVault/README.md", opts).unwrap();
        std::io::Write::write_all(&mut zw, b"---\ntitle: \"\xeb\xb3\xbc\xed\x8a\xb8 \xed\x99\x88\"\ntags: [\"vault\"]\n---\n\n# Home\n\nWelcome!\n").unwrap();
        zw.start_file("MyVault/Guides/Deploy.md", opts).unwrap();
        std::io::Write::write_all(&mut zw, b"---\ntags: [\"ops\"]\n---\n\n## Steps\n\nRun deploy.\n").unwrap();
        zw.start_file("MyVault/.obsidian/config.json", opts).unwrap();
        std::io::Write::write_all(&mut zw, b"{}").unwrap();
        zw.finish().unwrap();
    }
    let boundary = "----mwvaultboundary";
    let mut mp = Vec::new();
    mp.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"vault.zip\"\r\nContent-Type: application/zip\r\n\r\n"
        )
        .as_bytes(),
    );
    mp.extend_from_slice(zip_buf.get_ref());
    mp.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let (st, _, res_bytes) = app
        .raw_req(
            Method::POST,
            &format!("/api/projects/{pid}/wiki/import-vault"),
            Some(&tok),
            Some(&format!("multipart/form-data; boundary={boundary}")),
            mp,
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let res: Value = serde_json::from_slice(&res_bytes).unwrap();
    assert_eq!(res["created_count"], 3); // 2 markdown files + 1 folder hub
    assert_eq!(res["pages"].as_array().unwrap().len(), 3);

    let (st, pages) = app
        .req(Method::GET, &format!("/api/projects/{pid}/wiki/pages"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    let titles: Vec<&str> = pages
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p["title"].as_str())
        .collect();
    assert!(titles.contains(&"볼트 홈"));
    assert!(titles.contains(&"Guides"));
    assert!(titles.contains(&"Deploy"));
}

#[tokio::test]
async fn recurring_tasks_and_automation_rules() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // 1. Create a recurring task rule and trigger run-now
    let (st, rec) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/recurring-tasks"),
            Some(&tok),
            Some(json!({
                "name": "주간 배포 점검",
                "title_template": "주간 점검 {{date}}",
                "frequency": "weekly",
                "interval": 1,
                "day_of_week": 0,
                "stage": "todo",
                "priority": "high",
                "tags": ["ops"],
                "checklist": ["백업 확인", "모니터링 확인"]
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let rec_id = rec["id"].as_str().unwrap();

    let (st, spawned) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/recurring-tasks/{rec_id}/run-now"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    assert!(spawned["title"].as_str().unwrap().starts_with("주간 점검 20"));
    assert_eq!(spawned["checklist"].as_array().unwrap().len(), 2);

    // 2. If-Then automation: task_created_urgent -> add_tag "escalated"
    let (st, _) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/automations"),
            Some(&tok),
            Some(json!({
                "name": "긴급 일감 에스컬레이션",
                "trigger": "task_created_urgent",
                "action": "add_tag",
                "action_value": "escalated"
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);

    let (st, urgent_task) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({ "title": "장애 긴급 대응", "priority": "urgent" })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    assert!(urgent_task["tags"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t == "escalated"));

    // 3. If-Then automation: all_subtasks_done -> move parent to review
    let (st, _) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/automations"),
            Some(&tok),
            Some(json!({
                "name": "하위 완료 시 상위 리뷰",
                "trigger": "all_subtasks_done",
                "action": "move_stage",
                "action_value": "review"
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);

    let (st, parent) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({ "title": "상위 기능", "stage": "in_progress" })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let parent_id = parent["id"].as_str().unwrap();

    let (st, sub1) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({ "title": "하위 1", "parent_id": parent_id, "stage": "done" })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(sub1["stage"], "done");

    let (st, sub2) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({ "title": "하위 2", "parent_id": parent_id, "stage": "in_progress" })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let sub2_id = sub2["id"].as_str().unwrap();

    // Completing last subtask auto-moves parent to review!
    let (st, _) = app
        .req(
            Method::PATCH,
            &format!("/api/projects/{pid}/tasks/{sub2_id}"),
            Some(&tok),
            Some(json!({ "stage": "done" })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    let (st, refreshed_parent) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/tasks/{parent_id}"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(refreshed_parent["stage"], "review");

    // 4. Execution logs contain recurring + urgent + all_subtasks_done entries
    let (st, logs) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/automation-logs"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(logs.as_array().unwrap().len(), 3);

    // 5. Project-level task-links endpoint (MW-51 Timeline dependency arrows)
    let (st, _) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks/{parent_id}/links"),
            Some(&tok),
            Some(json!({ "target_id": sub2_id, "kind": "blocks" })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);

    let (st, all_links) = app
        .req(
            Method::GET,
            &format!("/api/projects/{pid}/task-links"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(all_links.as_array().unwrap().len(), 1);
    assert_eq!(all_links[0]["kind"], "blocks");
}

#[tokio::test]
async fn project_pulse_and_custom_fields() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;

    // 1. Configure lightweight custom fields (max 5)
    let (st, proj) = app
        .req(
            Method::PUT,
            &format!("/api/projects/{pid}/custom-fields"),
            Some(&tok),
            Some(json!({
                "fields": [
                    { "key": "env", "name": "환경", "kind": "select", "options": ["Prod", "Staging"] },
                    { "key": "customer", "name": "고객사", "kind": "text", "options": [] },
                    { "key": "impact", "name": "영향도", "kind": "number", "options": [] }
                ]
            })),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(proj["custom_fields"].as_array().unwrap().len(), 3);

    // Reject > 5 custom fields
    let (st, _) = app
        .req(
            Method::PUT,
            &format!("/api/projects/{pid}/custom-fields"),
            Some(&tok),
            Some(json!({
                "fields": [
                    { "key": "f1", "name": "F1", "kind": "text" },
                    { "key": "f2", "name": "F2", "kind": "text" },
                    { "key": "f3", "name": "F3", "kind": "text" },
                    { "key": "f4", "name": "F4", "kind": "text" },
                    { "key": "f5", "name": "F5", "kind": "text" },
                    { "key": "f6", "name": "F6", "kind": "text" }
                ]
            })),
        )
        .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    // Save custom_values on a task and verify persistence
    let (st, t) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/tasks"),
            Some(&tok),
            Some(json!({
                "title": "커스텀 필드 테스트",
                "stage": "done",
                "custom_values": { "env": "Prod", "impact": 9 }
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(t["custom_values"]["env"], "Prod");
    assert_eq!(t["custom_values"]["impact"], 9);

    // 2. Publish a Project Status Update (Pulse) with auto-completed summary
    let (st, pulse) = app
        .req(
            Method::POST,
            &format!("/api/projects/{pid}/updates"),
            Some(&tok),
            Some(json!({
                "health": "on_track",
                "summary": "이번 주 핵심 기능 배포가 순조롭게 진행 중입니다.",
                "days_window": 7,
                "send_webhook": false
            })),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(pulse["health"], "on_track");
    assert_eq!(pulse["completed_count"], 1);
    assert_eq!(pulse["completed_keys"].as_array().unwrap().len(), 1);
    let pulse_id = pulse["id"].as_str().unwrap();

    let (st, list) = app
        .req(Method::GET, &format!("/api/projects/{pid}/updates"), Some(&tok), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);

    let (st, _) = app
        .req(
            Method::DELETE,
            &format!("/api/projects/{pid}/updates/{pulse_id}"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn bulk_deadlines_validate_all_and_check_versions() {
    let app = TestApp::new();
    let (token, pid) = app.setup().await;
    let url = format!("/api/projects/{pid}/tasks");
    let bulk = format!("{url}/bulk");
    let mut tasks = Vec::new();
    for body in [json!({"title":"기획"}), json!({"title":"개발","start_date":"2027-02-15"})] {
        let (_, task) = app.req(Method::POST, &url, Some(&token), Some(body)).await;
        tasks.push(task);
    }
    let a = tasks[0]["id"].as_str().unwrap();
    let b = tasks[1]["id"].as_str().unwrap();
    // The first row and its FTS entry must be rolled back when the second version is stale.
    let db = Database::open(app._dir.path()).unwrap();
    let mut first_row = db.tasks.get(a).unwrap().unwrap();
    let last_row = db.tasks.get(b).unwrap().unwrap();
    first_row.title = "shouldrollback".into();
    assert!(!db.tasks.update_many_if_version([
        (&first_row, first_row.updated_at),
        (&last_row, last_row.updated_at - chrono::Duration::seconds(1)),
    ]).unwrap());
    assert_eq!(db.tasks.get(a).unwrap().unwrap().title, "기획");
    assert!(!db.engine.search_candidates(&pid, "shouldrollback").unwrap().0.contains(a));
    let ids = json!([a, b, a]);
    let (status, _) = app.req(Method::POST, &bulk, Some(&token),
        Some(json!({"task_ids":ids, "due_date":"2027-02-14","priority":"high"}))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (_, first) = app.req(Method::GET, &format!("{url}/{a}"), Some(&token), None).await;
    assert_eq!(first["priority"], tasks[0]["priority"]);
    let (status, changed) = app.req(Method::POST, &bulk, Some(&token),
        Some(json!({"task_ids":ids, "due_date":"2027-02-19"}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(changed["affected"], 2);
    assert!(changed["tasks"].as_array().unwrap().iter().all(|t| t["due_date"] == "2027-02-19"));
    let (status, _) = app.req(Method::PATCH, &format!("{url}/{b}"), Some(&token),
        Some(json!({"due_date":null, "expected_updated_at":tasks[1]["updated_at"]}))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = app.req(Method::POST, &bulk, Some(&token),
        Some(json!({"task_ids":ids, "due_date":null, "expected_versions":{(b):tasks[1]["updated_at"]}}))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, first) = app.req(Method::GET, &format!("{url}/{a}"), Some(&token), None).await;
    assert_eq!(first["due_date"], "2027-02-19");
    let (_, cleared) = app.req(Method::POST, &bulk, Some(&token),
        Some(json!({"task_ids":ids, "due_date":null}))).await;
    assert_eq!(cleared["affected"], 2);
    assert!(cleared["tasks"].as_array().unwrap().iter().all(|t| t["due_date"].is_null()));
}
