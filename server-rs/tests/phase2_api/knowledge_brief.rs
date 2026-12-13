use super::{json, Method, StatusCode, TestApp, Value};

async fn post(app: &TestApp, token: &str, base: &str, path: &str, body: Value) -> Value {
    let (status, data) = app
        .req(
            Method::POST,
            &format!("{base}/{path}"),
            Some(token),
            Some(body),
        )
        .await;
    assert!(status.is_success(), "{path}: {status} {data}");
    data
}

#[tokio::test]
async fn brief_keeps_references_and_examples_out_of_decisions() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    let page = post(&app, &tok, &base, "wiki/pages", json!({
        "title":"운영 결정","page_type":"decision",
        "content":"운영 적용 일감 KH-1\n세션을 30분 유지한다.\n- [S5] KH-1 업무 · 완료 · 2026-12-10\n~~~\n코드예시\n~~~"
    })).await;
    let url = "knowledge/brief";
    let data = post(
        &app,
        &tok,
        &base,
        url,
        json!({"focus":format!("wiki:{}", page["id"].as_str().unwrap())}),
    )
    .await;
    let rows = data["sources"][0]["passages"].as_array().unwrap();
    assert_eq!(rows.iter().filter(|p| p["kind"] == "decision").count(), 1);
    assert!(rows
        .iter()
        .any(|p| p["kind"] == "decision" && p["text"] == "세션을 30분 유지한다."));
    assert!(rows
        .iter()
        .any(|p| p["kind"] == "body" && p["text"] == "운영 적용 일감 KH-1"));
    assert!(!data.to_string().contains("[S5]"));
    assert_eq!(
        post(&app, &tok, &base, url, json!({"question":"코드예시"})).await["sources"],
        json!([])
    );
    let note = post(&app, &tok, &base, "wiki/pages", json!({
        "title":"회의록","content":"### 결정 사항\n- 기존 쿠키를 폐기한다.\n### 논의\n사용자 설문"
    })).await;
    let id = note["id"].as_str().unwrap();
    post(
        &app,
        &tok,
        &base,
        &format!("wiki/pages/{id}/comments"),
        json!({"body":"의견\n~~~\n테스트블록\n~~~"}),
    )
    .await;
    let data = post(
        &app,
        &tok,
        &base,
        url,
        json!({"focus":format!("wiki:{id}")}),
    )
    .await;
    assert_eq!(data["sources"][0]["passages"][0]["kind"], "decision");
    assert_eq!(
        data["sources"][0]["passages"][0]["text"],
        "- 기존 쿠키를 폐기한다."
    );
    assert!(!data.to_string().contains("테스트블록"));
}

#[tokio::test]
async fn unreviewed_ai_copy_cannot_feed_itself_or_resolve_a_gap() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    post(
        &app,
        &tok,
        &base,
        "tasks",
        json!({"title":"완료","stage":"done"}),
    )
    .await;
    post(&app,&tok,&base,"wiki/pages", json!({
        "title":"팀 요약","status":"draft",
        "content":"### AI 요약 · 검토 필요\n- **결정** 가짜결론 KH-1 [S2]\n  > 예전 인용문\n### 결정 기록\n기록은 30일간 보관한다."
    })).await;
    let url = "knowledge/brief";
    assert_eq!(
        post(&app, &tok, &base, url, json!({"question":"가짜결론"})).await["sources"],
        json!([])
    );
    let data = post(&app, &tok, &base, url, json!({"question":"팀 요약"})).await;
    assert!(data.to_string().contains("30일간") && !data.to_string().contains("예전 인용문"));
    let (_, inbox) = app
        .req(
            Method::GET,
            &format!("{base}/knowledge/inbox"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(inbox["undocumented_count"], 1);
}

#[tokio::test]
async fn inbox_moves_documented_tasks_into_draft_review() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    let url = format!("{base}/knowledge/inbox");
    for description in ["", "[[인증#정책]]", ""] {
        post(
            &app,
            &tok,
            &base,
            "tasks",
            json!({"title":"완료", "description":description, "stage":"done"}),
        )
        .await;
    }
    post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title":"예전 문서","status":"deprecated","content":"KH-1"}),
    )
    .await;
    let page = post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({
            "title":"세션","aliases":["인증"],"content":"KH-3 · `KH-1`","status":"published"
        }),
    )
    .await;
    let (status, data) = app.req(Method::GET, &url, Some(&tok), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(data["undocumented_count"], 1);
    assert_eq!(data["undocumented"][0]["key"], "KH-1");
    assert_eq!(data["review_count"], 0);
    assert_eq!(data["recent_pages"].as_array().unwrap().len(), 1);
    assert!(!data.to_string().contains("인증"));
    let wid = page["id"].as_str().unwrap();
    post(
        &app,
        &tok,
        &base,
        &format!("wiki/pages/{wid}/verify"),
        json!({"valid_days":30}),
    )
    .await;
    let (status, _) = app
        .req(
            Method::PATCH,
            &format!("{base}/wiki/pages/{wid}"),
            Some(&tok),
            Some(json!({"content":"수정 KH-3"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title":"작업 기록","status":"draft","content":"KH-1"}),
    )
    .await;
    let (_, data) = app
        .req(Method::GET, &format!("{url}?limit=1"), Some(&tok), None)
        .await;
    assert_eq!(data["undocumented_count"], 0);
    assert_eq!(data["review_count"], 2);
    assert_eq!(data["review"][0]["reason"], "draft");
    let (_, data) = app
        .req(
            Method::GET,
            &format!("{url}?limit=1&offset=1"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(data["review"][0]["reason"], "changed");
    assert_eq!(
        app.req(Method::GET, &format!("{url}?limit=0"), Some(&tok), None)
            .await
            .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

#[tokio::test]
async fn brief_traces_key_to_decision_comments_and_open_work() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    let task = post(
        &app,
        &tok,
        &base,
        "tasks",
        json!({
            "title": "세션 갱신", "description": "[[인증#정책]] 참고",
            "checklist": [{"text": "만료 테스트"}, {"text": "설계", "done": true}]
        }),
    )
    .await;
    let tid = task["id"].as_str().unwrap();
    post(
        &app,
        &tok,
        &base,
        &format!("tasks/{tid}/comments"),
        json!({"body": "기기별 세션을 유지한다."}),
    )
    .await;
    let page = post(&app, &tok, &base, "wiki/pages", json!({
        "title": "로그인 규칙", "aliases": ["인증"], "page_type": "decision", "status": "published",
        "content": "## 정책\n세션은 30분 후 만료한다.\n- [ ] 유효 기간 공지\n~~~md\n- [ ] 코드 제외\n~~~"
    })).await;
    let wid = page["id"].as_str().unwrap();
    post(
        &app,
        &tok,
        &base,
        &format!("wiki/pages/{wid}/verify"),
        json!({"valid_days": 30}),
    )
    .await;
    post(
        &app,
        &tok,
        &base,
        &format!("wiki/pages/{wid}/comments"),
        json!({"body":"재인증 필요"}),
    )
    .await;
    post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title": "다른 일감", "content": "KH-10 또는 `KH-1`"}),
    )
    .await;
    post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title": "폐기됨", "content":"KH-1", "status":"deprecated"}),
    )
    .await;

    let data = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"kh-1"}),
    )
    .await;
    let sources = data["sources"].as_array().unwrap();
    assert_eq!(sources.len(), 2, "{data}");
    assert_eq!(sources[0]["key"], "KH-1");
    assert_eq!(sources[0]["reason"], "focus");
    assert_eq!(sources[1]["title"], "로그인 규칙");
    assert_eq!(sources[1]["verification"], "verified");
    assert_eq!(sources[1]["reason"], "linked");
    for kind in ["comment", "open", "done"] {
        assert!(sources[0]["passages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["kind"] == kind));
    }
    assert!(sources[1]["passages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["kind"] == "decision" && p["text"].as_str().unwrap().contains("30분")));
    assert!(data.to_string().contains("재인증 필요"));
    assert!(!data.to_string().contains("## 정책"));
    assert!(!data.to_string().contains("코드 제외"));
    assert_eq!(
        data["connections"],
        json!([{"source":"S1", "target":"S2", "kind":"link"}])
    );
    let simple = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({
            "focus":format!("task:{tid}"), "include_linked":false, "include_comments":false
        }),
    )
    .await;
    assert_eq!(simple["sources"].as_array().unwrap().len(), 1);
    assert!(!simple.to_string().contains("기기별"));
    let by_alias = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"[[인증]]","limit":1}),
    )
    .await;
    assert_eq!(by_alias["sources"][0]["id"], wid);
    assert_eq!(by_alias["truncated"], true);
    assert_eq!(by_alias["connections"], json!([]));
    let repeated = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"kh-1"}),
    )
    .await;
    assert_eq!(data["revision"], repeated["revision"]);

    let (status, _) = app
        .req(
            Method::DELETE,
            &format!("{base}/tasks/{tid}"),
            Some(&tok),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let deleted = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"기기별"}),
    )
    .await;
    assert_eq!(deleted["sources"], json!([]));
    let missing = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"KH-1"}),
    )
    .await;
    assert_eq!(missing["sources"], json!([]));
}

#[tokio::test]
async fn brief_validates_sources_and_filters_unreviewed_knowledge() {
    let app = TestApp::new();
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    let url = format!("{base}/knowledge/brief");
    for query in [
        json!({"question":"  "}),
        json!({"question":"x","limit":13}),
        json!({"focus":"entity:bad"}),
    ] {
        assert_eq!(
            app.req(Method::POST, &url, Some(&tok), Some(query)).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    assert_eq!(
        app.req(Method::POST, &url, None, Some(json!({"question":"SSO"})))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.req(
            Method::POST,
            &url,
            Some(&tok),
            Some(json!({"focus":"wiki:foreign"}))
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    post(
        &app,
        &tok,
        &base,
        "glossary",
        json!({"term":"통합 로그인","synonyms":["SSO"],"definition":"사내 로그인 정책"}),
    )
    .await;
    post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title":"가이드","content":"통합 로그인 구성"}),
    )
    .await;
    for status in ["pending", "rejected", "approved"] {
        post(
            &app,
            &tok,
            &base,
            "knowledge/entities",
            json!({"name":format!("SSO-{status}"), "kind":"service","status":status}),
        )
        .await;
    }
    let data = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"SSO는 어떻게 구성하나요?"}),
    )
    .await;
    let names: Vec<_> = data["sources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["title"].as_str().unwrap())
        .collect();
    assert_eq!(names.len(), 3, "{data}");
    assert!(
        names.contains(&"가이드")
            && names.contains(&"SSO-approved")
            && names.contains(&"통합 로그인")
    );
}

#[tokio::test]
async fn summary_transmits_only_selected_unchanged_sources_and_checks_quotes() {
    use axum::{http::HeaderMap, routing::post as route, Json, Router};
    use mightywork_server::config::Settings;
    use tokio::{net::TcpListener, sync::mpsc};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let settings = Settings {
        knowledge_ai_base_url: format!("http://{}/v1/", listener.local_addr().unwrap()),
        knowledge_ai_model: "mock".into(),
        knowledge_ai_api_key: "local-dummy".into(),
        ..Default::default()
    };
    let (tx, mut rx) = mpsc::channel(10);
    let provider = Router::new().route("/v1/chat/completions", route(move |headers: HeaderMap, Json(body): Json<Value>| {
        let tx = tx.clone();
        async move {
            let context: Value = serde_json::from_str(body["messages"][1]["content"].as_str().unwrap()).unwrap();
            let (source,quote) = match context["question"].as_str().unwrap() {
                "KH-1 다른 출처" => ("S2","30분 후 만료"),
                "KH-1 다른 인용" => ("S1","지어낸 인용문"),
                _ => ("S1","30분 후 만료"),
            };
            let reply = json!({"items":[{"kind":"decision","text":"30분 뒤 만료됩니다.","source":source,"quote":quote}]});
            tx.send((headers,context)).await.unwrap();
            Json(json!({"choices":[{"message":{"content":reply.to_string()}}]}))
        }
    }));
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    let app = TestApp::with_settings(settings);
    let (tok, pid) = app.setup().await;
    let base = format!("/api/projects/{pid}");
    let task = post(
        &app,
        &tok,
        &base,
        "tasks",
        json!({"title":"세션","description":"30분 후 만료된다."}),
    )
    .await;
    let tid = task["id"].as_str().unwrap();
    post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title":"미선택 자료","content":"KH-1\n전송 금지"}),
    )
    .await;
    let url = format!("{base}/knowledge/brief/summarize");
    let brief = post(
        &app,
        &tok,
        &base,
        "knowledge/brief",
        json!({"question":"KH-1"}),
    )
    .await;
    assert_eq!(brief["model"]["name"], "mock");
    assert!(!brief.to_string().contains("local-dummy"));
    let mut body = json!({"query":{"question":"KH-1"},"revision":brief["revision"]});
    for refs in [json!([]), json!(["S9"]), json!(["S1", "S1"])] {
        body["refs"] = refs;
        assert_eq!(
            app.req(Method::POST, &url, Some(&tok), Some(body.clone()))
                .await
                .0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    assert!(rx.try_recv().is_err());
    body["refs"] = json!(["S1"]);
    let (status, data) = app
        .req(Method::POST, &url, Some(&tok), Some(body.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{data}");
    assert_eq!(data["items"][0]["quote"], "30분 후 만료");
    assert_eq!(data["items"][0]["kind"], "decision");
    let (headers, ctx) = rx.try_recv().unwrap();
    assert_eq!(headers["authorization"], "Bearer local-dummy");
    assert_eq!(ctx["sources"].as_array().unwrap().len(), 1);
    assert_eq!(ctx["connections"], json!([]));
    assert!(!ctx.to_string().contains("전송 금지") && !ctx.to_string().contains(tid));
    for question in ["KH-1 다른 출처", "KH-1 다른 인용"] {
        let b = post(
            &app,
            &tok,
            &base,
            "knowledge/brief",
            json!({"question":question}),
        )
        .await;
        let invalid = json!({"query":{"question":question},"revision":b["revision"],"refs":["S1"]});
        assert_eq!(
            app.req(Method::POST, &url, Some(&tok), Some(invalid))
                .await
                .0,
            StatusCode::BAD_GATEWAY
        );
        rx.try_recv().unwrap();
    }
    let draft = post(
        &app,
        &tok,
        &base,
        "wiki/pages",
        json!({"title":"초안","status":"draft","content":"30분 후 만료"}),
    )
    .await;
    let query = json!({"focus":format!("wiki:{}",draft["id"].as_str().unwrap())});
    let fresh = post(&app, &tok, &base, "knowledge/brief", query.clone()).await;
    let tentative = post(
        &app,
        &tok,
        &base,
        "knowledge/brief/summarize",
        json!({"query":query,"revision":fresh["revision"],"refs":["S1"]}),
    )
    .await;
    assert_eq!(tentative["items"][0]["kind"], "caution");
    rx.try_recv().unwrap();
    app.req(
        Method::PATCH,
        &format!("{base}/tasks/{tid}"),
        Some(&tok),
        Some(json!({"description":"60분 만료"})),
    )
    .await;
    assert_eq!(
        app.req(Method::POST, &url, Some(&tok), Some(body)).await.0,
        StatusCode::CONFLICT
    );
    assert!(rx.try_recv().is_err());
    server.abort();
}
