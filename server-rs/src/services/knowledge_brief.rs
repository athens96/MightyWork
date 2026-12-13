//! 프로젝트의 현재 원문과 승인된 지식으로 인용 가능한 근거를 구성한다.
//! REST와 MCP가 같은 조회를 사용하며 이 모듈에서는 모델 호출이나 쓰기를 하지 않는다.
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use chrono::{DateTime, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Database;
use crate::error::{ApiError, ApiResult};
use crate::models::{utcnow, PageStatus, Project, Task, WikiPage};
use crate::services::graph::document_graph;
use crate::services::knowledge_qa::extract_keywords;
use crate::services::links::{
    link_targets, norm_title, page_refs_by_title, project_pages, task_numbers,
};

#[derive(Debug, Deserialize)]
#[serde(default)]
pub struct BriefRequest {
    pub question: String,
    pub focus: Option<String>,
    pub include_comments: bool,
    pub include_linked: bool,
    pub limit: usize,
}

impl Default for BriefRequest {
    fn default() -> Self {
        Self {
            question: String::new(),
            focus: None,
            include_comments: true,
            include_linked: true,
            limit: 8,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Passage {
    pub kind: &'static str,
    pub text: String,
    pub item_id: Option<String>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct BriefSource {
    #[serde(rename = "ref")]
    pub reference: String,
    pub kind: String,
    pub id: String,
    pub key: Option<String>,
    pub title: String,
    pub link: String,
    pub status: Option<String>,
    pub category: Option<&'static str>,
    pub verification: Option<&'static str>,
    pub updated_at: DateTime<Utc>,
    pub reason: &'static str,
    pub passages: Vec<Passage>,
}

#[derive(Debug, Serialize)]
pub struct Connection {
    pub source: String,
    pub target: String,
    pub kind: String,
}

#[derive(Debug, Serialize)]
pub struct ModelInfo {
    pub name: String,
    pub host: String,
}

#[derive(Debug, Serialize)]
pub struct KnowledgeBrief {
    pub question: String,
    pub terms: Vec<String>,
    pub sources: Vec<BriefSource>,
    pub connections: Vec<Connection>,
    pub truncated: bool,
    pub revision: String,
    pub model: Option<ModelInfo>,
}

#[derive(Default)]
struct Document {
    title: String,
    body: String,
    updated_at: DateTime<Utc>,
    status: Option<String>,
    category: Option<&'static str>,
    key: Option<String>,
    verification: Option<&'static str>,
    aliases: Vec<String>,
    tags: Vec<String>,
    extras: Vec<Passage>,
}

#[derive(Default)]
struct Corpus {
    docs: BTreeMap<String, Document>,
    links: BTreeSet<(String, String, String)>,
    focus: HashSet<String>,
}

pub(super) fn verification(page: &WikiPage, now: DateTime<Utc>) -> &'static str {
    let Some(at) = page.verified_at else {
        return if (now - page.updated_at).num_days() >= 90 {
            "stale"
        } else {
            "unverified"
        };
    };
    let days = page
        .verify_valid_days
        .filter(|&days| days > 0)
        .unwrap_or(90);
    if now.signed_duration_since(at).num_milliseconds() > days.saturating_mul(86_400_000) {
        "expired"
    } else if page.updated_at > at {
        "changed"
    } else {
        "verified"
    }
}

// 미검토 모델 문단은 근거나 일감 연결로 재사용하지 않는다.
fn remove_generated_summary(text: &mut String) {
    const HEADING: &str = "### AI 요약 · 검토 필요";
    if !text.contains(HEADING) {
        return;
    }
    let mut skip = false;
    *text = text
        .lines()
        .filter(|raw| {
            let line = raw.trim();
            if ["# ", "## ", "### "]
                .iter()
                .any(|prefix| line.starts_with(prefix))
            {
                skip = line == HEADING;
            }
            !skip
        })
        .collect::<Vec<_>>()
        .join("\n");
}

pub(super) fn active_documents(
    db: &Database,
    project: &Project,
) -> ApiResult<(Vec<WikiPage>, Vec<Task>)> {
    let pid = &project.id;
    let mut pages = project_pages(db, pid)?;
    pages.retain(|p| p.status != Some(PageStatus::Deprecated));
    let mut tasks = db.tasks.list_by_project(pid)?;
    tasks.retain(|t| t.deleted_at.is_none());
    for page in &mut pages {
        remove_generated_summary(&mut page.content);
    }
    for task in &mut tasks {
        remove_generated_summary(&mut task.description);
    }
    Ok((pages, tasks))
}

// 코드 예시와 이 도구가 추가한 인용 색인이 검색·재인용에 섞이지 않게 한다.
fn prose(text: String) -> String {
    static SOURCE_ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[-*+] +\[S[0-9]+\] +(?:→|.+ · \d{4}-\d{2}-\d{2}$)").unwrap()
    });
    if !["\x60\x60\x60", "~~~", "[S"]
        .iter()
        .any(|m| text.contains(m))
    {
        return text;
    }
    let mut fence = None;
    let mut lines = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(marker) = ["\x60\x60\x60", "~~~"]
            .into_iter()
            .find(|m| line.starts_with(m))
        {
            if fence.is_none() || fence == Some(marker) {
                fence = if fence.is_some() { None } else { Some(marker) };
            }
        } else if fence.is_none() && !SOURCE_ROW.is_match(line) {
            lines.push(raw);
        }
    }
    lines.join("\n")
}

fn corpus(db: &Database, project: &Project, query: &BriefRequest) -> ApiResult<Corpus> {
    let pid = &project.id;
    let (pages, tasks) = active_documents(db, project)?;

    let mut focus = HashSet::new();
    if let Some(node) = &query.focus {
        focus.insert(node.clone());
    } else {
        let numbers = task_numbers(&query.question.to_uppercase(), &project.key.to_uppercase());
        let titles = link_targets(&query.question);
        if !numbers.is_empty() || !titles.is_empty() {
            for t in &tasks {
                if numbers.contains(&t.number) {
                    focus.insert(format!("task:{}", t.id));
                }
            }
            if !titles.is_empty() {
                let by_title = page_refs_by_title(&pages);
                for name in titles {
                    if let Some(p) = by_title.get(&norm_title(&name)) {
                        focus.insert(format!("wiki:{}", p.id));
                    }
                }
            }
            if focus.is_empty() {
                return Ok(Corpus::default());
            }
        }
    }
    let (_, edges) = document_graph(
        project,
        &pages,
        &tasks,
        &db.task_links.list_by_project(pid)?,
    );
    let mut links: BTreeSet<_> = edges
        .into_iter()
        .map(|e| (e.source, e.target, e.label.unwrap_or_else(|| e.kind.into())))
        .collect();
    let mut docs = BTreeMap::new();
    let now = utcnow();
    for p in pages {
        let verification = verification(&p, now);
        docs.insert(
            format!("wiki:{}", p.id),
            Document {
                title: p.title,
                body: prose(p.content),
                updated_at: p.updated_at,
                status: p.status.map(|s| s.as_str().into()),
                category: p.page_type.map(|s| s.as_str()),
                verification: Some(verification),
                aliases: p.aliases,
                tags: p.tags,
                ..Default::default()
            },
        );
    }
    for t in tasks {
        docs.insert(
            format!("task:{}", t.id),
            Document {
                title: t.title,
                body: prose(t.description),
                updated_at: t.updated_at,
                status: Some(t.stage.as_str().into()),
                key: Some(format!("{}-{}", project.key, t.number)),
                tags: t.tags,
                extras: t
                    .checklist
                    .into_iter()
                    .map(|i| Passage {
                        kind: if i.done { "done" } else { "open" },
                        text: i.text,
                        item_id: Some(i.id),
                        updated_at: None,
                    })
                    .collect(),
                ..Default::default()
            },
        );
    }
    if focus.iter().any(|n| !docs.contains_key(n)) {
        return Err(ApiError::not_found("기준 자료를 찾을 수 없습니다."));
    }
    if query.include_comments {
        let mut add_comment = |node: String, id: String, text: String, updated_at| {
            if let Some(doc) = docs.get_mut(&node) {
                let text = prose(text);
                if text.trim().is_empty() {
                    return;
                }
                doc.extras.push(Passage {
                    kind: "comment",
                    text,
                    item_id: Some(id),
                    updated_at: Some(updated_at),
                });
            }
        };
        let mut comments = db.comments.list_by_project(pid)?;
        comments.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(b.id.cmp(&a.id)));
        for c in comments {
            add_comment(format!("task:{}", c.task_id), c.id, c.body, c.updated_at);
        }
        let mut comments = db.wiki_comments.list_by_project(pid)?;
        comments.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(b.id.cmp(&a.id)));
        for c in comments {
            add_comment(format!("wiki:{}", c.page_id), c.id, c.body, c.updated_at);
        }
    }
    for g in db.glossary_terms.list_by_project(pid)? {
        let node = format!("glossary:{}", g.id);
        docs.insert(
            node.clone(),
            Document {
                title: g.term,
                body: prose(g.definition),
                updated_at: g.updated_at,
                aliases: g.synonyms,
                ..Default::default()
            },
        );
        if let Some(id) = g.wiki_page_id {
            links.insert((node.clone(), format!("wiki:{id}"), "link".into()));
        }
        if let Some(id) = g.broader_id {
            links.insert((node, format!("glossary:{id}"), "broader".into()));
        }
    }
    // 삭제·폐기된 출처의 추출 결과가 승인 상태로 남아 있어도 인용하지 않는다.
    for e in db.knowledge_entities.list_by_project(pid)? {
        if e.status != "approved" {
            continue;
        }
        let origins: Vec<_> = e
            .sources
            .iter()
            .map(|s| format!("{}:{}", s.source_type, s.source_id))
            .collect();
        if !origins.iter().all(|n| docs.contains_key(n)) {
            continue;
        }
        let node = format!("entity:{}", e.id);
        docs.insert(
            node.clone(),
            Document {
                title: e.name,
                body: prose(e.description),
                updated_at: e.updated_at,
                status: Some(e.status),
                category: Some(e.kind.as_str()),
                aliases: e.aliases,
                ..Default::default()
            },
        );
        for src in origins {
            links.insert((node.clone(), src, "source".into()));
        }
    }
    for r in db.knowledge_relations.list_by_project(pid)? {
        if r.status != "approved"
            || r.source_ref
                .as_ref()
                .is_some_and(|s| !docs.contains_key(&format!("{}:{}", s.source_type, s.source_id)))
        {
            continue;
        }
        links.insert((
            format!("entity:{}", r.source_entity_id),
            format!("entity:{}", r.target_entity_id),
            r.kind.as_str().into(),
        ));
    }
    Ok(Corpus { docs, links, focus })
}

fn query_terms(question: &str, docs: &BTreeMap<String, Document>) -> Vec<String> {
    let mut keywords = extract_keywords(question);
    keywords.truncate(16);
    let mut terms = keywords.clone();
    let full = norm_title(question);
    for doc in docs.values().filter(|d| !d.aliases.is_empty()) {
        let names: Vec<_> = std::iter::once(&doc.title)
            .chain(&doc.aliases)
            .map(|n| norm_title(n))
            .collect();
        if names.iter().any(|n| keywords.contains(n) || n == &full) {
            for n in names {
                if (2..=100).contains(&n.chars().count()) && !terms.contains(&n) {
                    terms.push(n);
                    if terms.len() == 24 {
                        return terms;
                    }
                }
            }
        }
    }
    terms
}

fn rank(doc: &Document, terms: &[String], query: &str) -> usize {
    let names: Vec<_> = std::iter::once(&doc.title)
        .chain(&doc.aliases)
        .map(|n| norm_title(n))
        .collect();
    let tags: Vec<_> = doc.tags.iter().map(|t| t.to_lowercase()).collect();
    let mut body = doc.body.to_lowercase();
    for passage in &doc.extras {
        body.push('\n');
        body.push_str(&passage.text.to_lowercase());
    }
    let mut score = if names.iter().any(|n| n == query) {
        50
    } else {
        0
    };
    for term in terms {
        if names.iter().any(|n| n.contains(term)) {
            score += 10;
        } else if tags.contains(term) {
            score += 6;
        } else if body.contains(term) {
            score += 3;
        }
    }
    if score > 0 && doc.verification == Some("verified") {
        score += 2;
    }
    score
}

fn passages(doc: &Document, kind: &str, terms: &[String]) -> Vec<Passage> {
    static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#{1,6}\s").unwrap());
    static CHECK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[-*+] +\[([ xX])\] +(.+)").unwrap());
    static DECISION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:[-*+]\s+)?(?:결정(?: ?사항)?|합의|decision)\s*[:：]").unwrap()
    });
    static DECISION_HEADING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^#{1,6}\s+(?:결정(?: ?사항| 기록)?|합의(?: ?사항)?|decisions?)\s*$")
            .unwrap()
    });
    static REFERENCE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|\s)(?:[A-Z][A-Z0-9]{1,9}-[0-9]+|!?\[\[[^\]]+\]\])$").unwrap()
    });
    let mut in_decisions = false;
    let mut candidates = Vec::new();
    for line in doc.body.lines().map(str::trim) {
        if line.is_empty() {
            continue;
        }
        if HEADING.is_match(line) {
            in_decisions = DECISION_HEADING.is_match(line);
            continue;
        }
        let (label, text) = if let Some(m) = CHECK.captures(line) {
            (if &m[1] == " " { "open" } else { "done" }, m[2].to_string())
        } else {
            let label = if DECISION.is_match(line)
                || ((doc.category == Some("decision") || in_decisions) && !REFERENCE.is_match(line))
            {
                "decision"
            } else if matches!(kind, "glossary" | "entity") {
                "definition"
            } else {
                "body"
            };
            (label, line.to_string())
        };
        candidates.push(Passage {
            kind: label,
            text,
            item_id: None,
            updated_at: None,
        });
    }
    candidates.extend(doc.extras.iter().cloned());
    let mut ranked = Vec::new();
    for mut item in candidates {
        let text = item.text.split_whitespace().collect::<Vec<_>>().join(" ");
        let lower = text.to_lowercase();
        let hits: Vec<_> = terms.iter().filter_map(|t| lower.find(t)).collect();
        let start = if text.chars().count() > 300 {
            let at = hits.iter().min().copied().unwrap_or(0);
            lower[..at].chars().count().saturating_sub(100)
        } else {
            0
        };
        let mut chars = text.chars().skip(start);
        let mut excerpt: String = chars.by_ref().take(300).collect();
        if start > 0 {
            excerpt.insert(0, '…');
        }
        if chars.next().is_some() {
            excerpt.push('…');
        }
        item.text = excerpt;
        let weight = match item.kind {
            "decision" | "definition" => 6,
            "open" => 5,
            "body" => 4,
            "comment" => 3,
            _ => 2,
        };
        ranked.push((hits.len() * 10 + weight, item));
    }
    ranked.sort_by_key(|(score, _)| Reverse(*score));
    // 본문이 길어도 댓글·체크리스트를 함께 볼 수 있도록 종류당 한 건씩 우선한다.
    let (mut chosen, mut rest) = (Vec::new(), Vec::new());
    let (mut kinds, mut seen) = (HashSet::new(), HashSet::new());
    for (_, item) in ranked {
        if !seen.insert((item.kind, item.text.clone())) {
            continue;
        }
        if kinds.insert(item.kind) {
            chosen.push(item);
        } else {
            rest.push(item);
        }
    }
    chosen.into_iter().chain(rest).take(4).collect()
}

pub fn build_brief(
    db: &Database,
    project: &Project,
    request: &BriefRequest,
    base_url: &str,
    model: Option<ModelInfo>,
) -> ApiResult<KnowledgeBrief> {
    static FOCUS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(wiki|task):[a-zA-Z0-9_-]+$").unwrap());
    if (request.question.trim().is_empty() && request.focus.is_none())
        || request.question.chars().count() > 500
        || request
            .focus
            .as_ref()
            .is_some_and(|v| v.len() > 80 || !FOCUS.is_match(v))
        || !(1..=12).contains(&request.limit)
    {
        return Err(ApiError::unprocessable(
            "질문(1~500자)이나 기준 자료를 지정하고 limit은 1~12로 입력해 주세요.",
        ));
    }
    let Corpus { docs, links, focus } = corpus(db, project, request)?;
    let mut question = request.question.trim().to_string();
    if question.is_empty() {
        let anchor = &docs[request.focus.as_ref().unwrap()];
        question = anchor.key.as_ref().unwrap_or(&anchor.title).clone();
    }
    let terms = query_terms(&question, &docs);
    let query = norm_title(&question);
    let mut direct: Vec<_> = docs
        .iter()
        .filter_map(|(node, doc)| {
            let score = if focus.is_empty() {
                rank(doc, &terms, &query)
            } else {
                usize::from(focus.contains(node))
            };
            (score > 0).then_some((Reverse(score), Reverse(doc.updated_at), node))
        })
        .collect();
    direct.sort();
    let mut ordered: Vec<_> = direct.into_iter().map(|(_, _, node)| node).collect();
    let mut linked = HashSet::new();
    if request.include_linked {
        let seeds = &ordered[..ordered.len().min(3)];
        for (a, b, _) in &links {
            if seeds.contains(&a) && docs.contains_key(b) {
                linked.insert(b);
            }
            if seeds.contains(&b) && docs.contains_key(a) {
                linked.insert(a);
            }
        }
        for node in &ordered {
            linked.remove(node);
        }
        let mut neighbors: Vec<_> = linked.iter().copied().collect();
        neighbors.sort_by_cached_key(|n| {
            (
                Reverse(rank(&docs[*n], &terms, &query)),
                Reverse(docs[*n].updated_at),
                *n,
            )
        });
        ordered.extend(neighbors);
    }
    let truncated = ordered.len() > request.limit;
    let mut refs = HashMap::new();
    let mut sources = vec![];
    for (i, node) in ordered.into_iter().take(request.limit).enumerate() {
        let reference = format!("S{}", i + 1);
        refs.insert(node, reference.clone());
        let doc = &docs[node];
        let (kind, id) = node.split_once(':').unwrap();
        let path = match kind {
            "wiki" => format!("wiki/{id}"),
            "task" => format!("tasks/{id}"),
            "glossary" => format!("knowledge?tab=glossary&item={id}"),
            _ => format!("knowledge?tab=review&item={id}"),
        };
        sources.push(BriefSource {
            reference,
            kind: kind.into(),
            id: id.into(),
            key: doc.key.clone(),
            title: doc.title.clone(),
            link: format!(
                "{}/projects/{}/{path}",
                base_url.trim_end_matches('/'),
                project.id
            ),
            status: doc.status.clone(),
            category: doc.category,
            verification: doc.verification,
            updated_at: doc.updated_at,
            reason: if focus.contains(node) {
                "focus"
            } else if linked.contains(node) {
                "linked"
            } else {
                "match"
            },
            passages: passages(doc, kind, &terms),
        });
    }
    let connections = links
        .iter()
        .filter_map(|(a, b, kind)| {
            Some(Connection {
                source: refs.get(a)?.clone(),
                target: refs.get(b)?.clone(),
                kind: kind.clone(),
            })
        })
        .collect();
    let mut brief = KnowledgeBrief {
        question,
        terms,
        sources,
        connections,
        truncated,
        revision: String::new(),
        model,
    };
    brief.revision = hex::encode(Sha256::digest(serde_json::to_vec(&brief)?));
    Ok(brief)
}
