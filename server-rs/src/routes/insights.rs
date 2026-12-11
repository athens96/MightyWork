use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;

use crate::error::ApiResult;
use crate::models::{default_pipeline_stages, utcnow, PipelineStage, PipelineStageInfo, User};
use crate::routes::deps::{require_project_access, AuthUser};
use crate::services::insights::{compute_project_insights, ProjectInsights};
use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/projects/{project_id}/insights", get(get_project_insights))
}

#[derive(Debug, Deserialize)]
struct InsightsQuery {
    days: Option<i64>,
}

async fn get_project_insights(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(q): Query<InsightsQuery>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<ProjectInsights>> {
    let access = require_project_access(&state, &project_id, &user)?;
    let pid = &access.project.id;

    let tasks: Vec<_> = state
        .db
        .tasks
        .list_by_project(pid)?
        .into_iter()
        .filter(|t| t.deleted_at.is_none())
        .collect();
    let activities = state.db.task_activities.list_by_project(pid)?;
    let cycles = state.db.cycles.list_by_project(pid)?;

    let stages: Vec<PipelineStageInfo> = match state.db.project_pipelines.list_by_project(pid)?.into_iter().next() {
        Some(p) => {
            let mut list = p.stages;
            let seen: std::collections::HashSet<PipelineStage> = list.iter().map(|s| s.key).collect();
            for s in PipelineStage::ALL {
                if !seen.contains(&s) {
                    list.push(PipelineStageInfo {
                        key: s,
                        label: s.label().into(),
                        color: String::new(),
                        hidden: true,
                        wip_limit: None,
                    });
                }
            }
            list
        }
        None => default_pipeline_stages(),
    };

    let users_by_id: HashMap<String, User> = state
        .db
        .users
        .list()?
        .into_iter()
        .map(|u| (u.id.clone(), u))
        .collect();

    let days = q.days.unwrap_or(30).clamp(7, 365);
    let insights = compute_project_insights(&tasks, &activities, &cycles, &stages, &users_by_id, days, utcnow());
    Ok(Json(insights))
}
