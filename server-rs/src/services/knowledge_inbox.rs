//! 정리할 자료의 제목과 이유만 제공한다. 원문·댓글은 브리핑을 열 때 조회한다.
use std::collections::HashSet;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::db::Database;
use crate::error::{ApiError, ApiResult};
use crate::models::{utcnow, PageStatus, PipelineStage, Project, Task, WikiPage};
use crate::services::graph::document_graph;
use crate::services::knowledge_brief::{active_documents, verification};

#[derive(Debug, Default, Deserialize)]
pub struct InboxQuery {
    offset: Option<usize>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct InboxRow {
    id: String,
    title: String,
    key: Option<String>,
    updated_at: DateTime<Utc>,
    reason: &'static str,
}

#[derive(Debug, Serialize)]
pub struct KnowledgeInbox {
    pub undocumented_count: usize,
    pub review_count: usize,
    pub undocumented: Vec<InboxRow>,
    pub review: Vec<InboxRow>,
    pub recent_tasks: Vec<InboxRow>,
    pub recent_pages: Vec<InboxRow>,
}

fn review_reason(page: &WikiPage, now: DateTime<Utc>) -> Option<&'static str> {
    match page.status {
        Some(PageStatus::Draft) => Some("draft"),
        Some(PageStatus::Review) => Some("review"),
        _ => match verification(page, now) {
            state @ ("expired" | "changed" | "stale") => Some(state),
            _ => None,
        },
    }
}

pub fn build_inbox(
    db: &Database,
    project: &Project,
    query: InboxQuery,
) -> ApiResult<KnowledgeInbox> {
    let offset = query.offset.unwrap_or(0);
    let limit = query.limit.unwrap_or(5);
    if !(1..=20).contains(&limit) {
        return Err(ApiError::unprocessable("limit은 1~20으로 지정해 주세요."));
    }
    let (mut pages, mut tasks) = active_documents(db, project)?;
    let (_, edges) = document_graph(project, &pages, &tasks, &[]);
    let mut linked = HashSet::new();
    for edge in edges {
        if edge.source.starts_with("wiki:") && edge.target.starts_with("task:") {
            linked.insert(edge.target);
        } else if edge.target.starts_with("wiki:") && edge.source.starts_with("task:") {
            linked.insert(edge.source);
        }
    }
    let now = utcnow();
    tasks.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
    pages.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
    let missing: Vec<_> = tasks
        .iter()
        .filter(|t| t.stage == PipelineStage::Done && !linked.contains(&format!("task:{}", t.id)))
        .collect();
    let review: Vec<_> = pages
        .iter()
        .filter_map(|p| review_reason(p, now).map(|reason| (p, reason)))
        .collect();
    let task_row = |t: &Task, reason| InboxRow {
        id: t.id.clone(),
        title: t.title.clone(),
        key: Some(format!("{}-{}", project.key, t.number)),
        updated_at: t.updated_at,
        reason,
    };
    let wiki_row = |p: &WikiPage, reason| InboxRow {
        id: p.id.clone(),
        title: p.title.clone(),
        key: None,
        updated_at: p.updated_at,
        reason,
    };
    Ok(KnowledgeInbox {
        undocumented_count: missing.len(),
        review_count: review.len(),
        undocumented: missing
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|t| task_row(t, "undocumented"))
            .collect(),
        review: review
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(p, r)| wiki_row(p, r))
            .collect(),
        recent_tasks: tasks
            .iter()
            .take(5)
            .map(|t| task_row(t, "recent"))
            .collect(),
        recent_pages: pages
            .iter()
            .take(5)
            .map(|p| wiki_row(p, "recent"))
            .collect(),
    })
}
