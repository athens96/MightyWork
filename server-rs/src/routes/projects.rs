use std::collections::HashMap;
use std::sync::OnceLock;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use regex::Regex;
use serde::Deserialize;
use serde_json::json;

use crate::error::{ApiError, ApiResult};
use crate::models::{
    new_id, utcnow, AuditLog, CustomFieldDef, CustomFieldsUpdate, OwnershipTransferRequest,
    Permission, PipelineStage, Project, ProjectCreate, ProjectMember, ProjectRead,
    ProjectStatusUpdate, ProjectStatusUpdateCreate, ProjectUpdate,
};
use crate::routes::deps::{require_perm, require_project_access, AuthUser};
use crate::services::access::{accessible_projects, find_member, Access};
use crate::services::audit::record_audit;
use crate::services::events::publish_event;
use crate::services::notifications::notify_user;
use crate::services::tasks::delete_project_cascade;
use crate::services::webhooks::dispatch_project_webhooks;
use crate::AppState;

fn project_key_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Z][A-Z0-9]{1,9}$").unwrap())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/projects", get(list_projects).post(create_project))
        .route(
            "/projects/{project_id}",
            get(get_project).patch(update_project).delete(delete_project),
        )
        .route("/projects/{project_id}/transfer-ownership", post(transfer_ownership))
        .route("/projects/{project_id}/audit-logs", get(list_audit_logs))
        .route("/projects/{project_id}/custom-fields", put(update_custom_fields))
        .route(
            "/projects/{project_id}/updates",
            get(list_project_updates).post(create_project_update),
        )
        .route(
            "/projects/{project_id}/updates/{update_id}",
            delete(delete_project_update),
        )
}

fn to_read(access: &Access, project: Option<Project>) -> ProjectRead {
    ProjectRead {
        project: project.unwrap_or_else(|| access.project.clone()),
        my_permissions: access.permissions.clone(),
        is_owner: access.is_owner,
    }
}

async fn list_projects(State(state): State<AppState>, AuthUser(user): AuthUser) -> ApiResult<Json<Vec<ProjectRead>>> {
    let mut list = accessible_projects(&state.db, &user)?;
    list.sort_by_key(|a| a.project.created_at);
    Ok(Json(list.iter().map(|a| to_read(a, None)).collect()))
}

async fn create_project(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(body): Json<ProjectCreate>,
) -> ApiResult<(StatusCode, Json<ProjectRead>)> {
    let name = body.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(ApiError::unprocessable("Project name must be 1..100 characters"));
    }
    let key = body.key.trim().to_uppercase();
    if !project_key_re().is_match(&key) {
        return Err(ApiError::unprocessable(
            "Project key must start with uppercase letter and be 2..10 alphanumeric chars",
        ));
    }

    let existing = state.db.projects.list_where(|p| p.key == key)?;
    if !existing.is_empty() {
        return Err(ApiError::conflict(format!("Project key '{key}' already exists")));
    }

    let now = utcnow();
    let project = Project {
        id: new_id(),
        created_at: now,
        updated_at: now,
        name,
        description: body.description,
        key: key.clone(),
        created_by: user.id.clone(),
        task_seq: 0,
        custom_fields: vec![],
    };
    state.db.projects.create(&project)?;
    record_audit(
        &state.db,
        &project.id,
        &user.id,
        "project.created",
        "project",
        &project.id,
        format!("프로젝트 '{}' ({}) 생성", project.name, project.key),
        HashMap::new(),
    );
    let access = Access {
        project: project.clone(),
        user,
        permissions: Permission::ALL.to_vec(),
        is_owner: true,
    };
    Ok((StatusCode::CREATED, Json(to_read(&access, Some(project)))))
}

async fn get_project(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<ProjectRead>> {
    let access = require_project_access(&state, &project_id, &user)?;
    Ok(Json(to_read(&access, None)))
}

async fn update_project(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
    Json(body): Json<ProjectUpdate>,
) -> ApiResult<Json<ProjectRead>> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Admin)?;
    let mut latest = state.db.projects.get(&access.project.id)?.unwrap_or_else(|| access.project.clone());
    if let Some(name) = body.name {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 100 {
            return Err(ApiError::unprocessable("Project name must be 1..100 characters"));
        }
        latest.name = trimmed;
    }
    if let Some(desc) = body.description {
        latest.description = desc;
    }
    latest.updated_at = utcnow();
    state.db.projects.update(&latest)?;
    record_audit(
        &state.db,
        &latest.id,
        &user.id,
        "project.updated",
        "project",
        &latest.id,
        format!("프로젝트 정보 수정: {}", latest.name),
        HashMap::new(),
    );
    Ok(Json(to_read(&access, Some(latest))))
}

async fn transfer_ownership(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
    Json(body): Json<OwnershipTransferRequest>,
) -> ApiResult<Json<ProjectRead>> {
    let access = require_project_access(&state, &project_id, &user)?;
    if !access.is_owner {
        return Err(ApiError::forbidden("Only the project owner can transfer ownership"));
    }
    if body.new_owner_user_id == user.id {
        return Err(ApiError::bad_request("You are already the project owner"));
    }
    let target_user = state
        .db
        .users
        .get(&body.new_owner_user_id)?
        .ok_or_else(|| ApiError::not_found("Target user not found"))?;

    let mut latest = state
        .db
        .projects
        .get(&access.project.id)?
        .ok_or_else(|| ApiError::not_found("Project not found"))?;
    let target_member = find_member(&state.db, &latest.id, &target_user.email)?
        .ok_or_else(|| ApiError::bad_request("New owner must be an existing project member"))?;

    state.db.project_members.delete(&target_member.id)?;
    if find_member(&state.db, &latest.id, &user.email)?.is_none() {
        let now = utcnow();
        state.db.project_members.create(&ProjectMember {
            id: new_id(),
            created_at: now,
            updated_at: now,
            project_id: latest.id.clone(),
            email: user.email.to_lowercase(),
            permissions: Permission::ALL.to_vec(),
            added_by: target_user.id.clone(),
        })?;
    }

    latest.created_by = target_user.id.clone();
    latest.updated_at = utcnow();
    state.db.projects.update(&latest)?;

    notify_user(
        &state.db,
        &state.events,
        &target_user.id,
        &latest.id,
        &user.id,
        "ownership",
        &format!("'{}' ({}) 프로젝트의 소유권을 넘겨받았습니다", latest.name, latest.key),
        "",
        &format!("/projects/{}/members", latest.id),
    );
    let mut details = HashMap::new();
    details.insert("from_user_id".into(), json!(user.id));
    details.insert("to_user_id".into(), json!(target_user.id));
    record_audit(
        &state.db,
        &latest.id,
        &user.id,
        "project.ownership_transferred",
        "project",
        &latest.id,
        format!("소유권 이전: {} → {}", user.email, target_user.email),
        details,
    );
    let next_access = Access {
        project: latest.clone(),
        user,
        permissions: Permission::ALL.to_vec(),
        is_owner: false,
    };
    Ok(Json(to_read(&next_access, Some(latest))))
}

#[derive(Debug, Deserialize)]
struct AuditQuery {
    action: Option<String>,
    limit: Option<usize>,
}

async fn list_audit_logs(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    Query(q): Query<AuditQuery>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<AuditLog>>> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Admin)?;
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let mut logs: Vec<AuditLog> = state
        .db
        .audit_logs
        .list_by_project(&access.project.id)?
        .into_iter()
        .filter(|a| match &q.action {
            None => true,
            Some(act) => a.action == *act || a.action.starts_with(&format!("{act}.")),
        })
        .collect();
    logs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    logs.truncate(limit);
    Ok(Json(logs))
}

async fn delete_project(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
) -> ApiResult<StatusCode> {
    let access = require_project_access(&state, &project_id, &user)?;
    if !access.is_owner {
        return Err(ApiError::forbidden("Only the project owner can delete the project"));
    }
    delete_project_cascade(&state.db, &access.project.id)?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- MW-52: 경량 커스텀 필드 (최대 5개)

async fn update_custom_fields(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
    Json(body): Json<CustomFieldsUpdate>,
) -> ApiResult<Json<ProjectRead>> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    if body.fields.len() > 5 {
        return Err(ApiError::unprocessable("프로젝트당 커스텀 필드는 최대 5개까지 설정할 수 있습니다."));
    }

    let mut seen_keys = std::collections::HashSet::new();
    let mut cleaned: Vec<CustomFieldDef> = Vec::with_capacity(body.fields.len());
    for (idx, f) in body.fields.into_iter().enumerate() {
        let name = f.name.trim().to_string();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(ApiError::unprocessable("필드 이름은 1..40자여야 합니다."));
        }
        let mut key = f
            .key
            .trim()
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
            .collect::<String>();
        key = key.trim_matches('_').to_string();
        if key.is_empty() {
            key = format!("field_{}", idx + 1);
        }
        if !seen_keys.insert(key.clone()) {
            key = format!("{key}_{}", idx + 1);
            seen_keys.insert(key.clone());
        }
        let options: Vec<String> = f
            .options
            .into_iter()
            .map(|o| o.trim().to_string())
            .filter(|o| !o.is_empty())
            .take(20)
            .collect();
        cleaned.push(CustomFieldDef {
            id: if f.id.trim().is_empty() { new_id() } else { f.id },
            key,
            name,
            kind: f.kind,
            options,
        });
    }

    let mut latest = state
        .db
        .projects
        .get(&access.project.id)?
        .unwrap_or_else(|| access.project.clone());
    latest.custom_fields = cleaned;
    latest.updated_at = utcnow();
    state.db.projects.update(&latest)?;
    record_audit(
        &state.db,
        &latest.id,
        &user.id,
        "project.custom_fields_updated",
        "project",
        &latest.id,
        format!("커스텀 필드 {}개 저장", latest.custom_fields.len()),
        HashMap::new(),
    );
    Ok(Json(to_read(&access, Some(latest))))
}

// ---------------------------------------------------------------- MW-52: 프로젝트 상태 업데이트 (Pulse)

async fn list_project_updates(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<ProjectStatusUpdate>>> {
    let access = require_project_access(&state, &project_id, &user)?;
    let mut updates = state.db.project_updates.list_by_project(&access.project.id)?;
    updates.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(Json(updates))
}

async fn create_project_update(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
    Json(body): Json<ProjectStatusUpdateCreate>,
) -> ApiResult<(StatusCode, Json<ProjectStatusUpdate>)> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Create)?;
    let summary = body.summary.trim().to_string();
    if summary.is_empty() || summary.chars().count() > 4000 {
        return Err(ApiError::unprocessable("summary must be 1..4000 chars"));
    }

    if let Some(ref mid) = body.milestone_id {
        let m = state.db.milestones.get(mid)?;
        if m.as_ref().map(|x| x.project_id.as_str()) != Some(access.project.id.as_str()) {
            return Err(ApiError::bad_request("Milestone not found"));
        }
    }

    let now = utcnow();
    let window_days = body.days_window.unwrap_or(7).clamp(1, 90);
    let cutoff = now - chrono::Duration::days(window_days);

    let active_tasks: Vec<_> = state
        .db
        .tasks
        .list_by_project(&access.project.id)?
        .into_iter()
        .filter(|t| {
            t.deleted_at.is_none()
                && t.triage_status.is_none()
                && body
                    .milestone_id
                    .as_deref()
                    .is_none_or(|mid| t.milestone_id.as_deref() == Some(mid))
        })
        .collect();

    let mut recent_done: Vec<_> = active_tasks
        .iter()
        .filter(|t| t.stage == PipelineStage::Done && t.updated_at >= cutoff)
        .collect();
    recent_done.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));

    let completed_count = recent_done.len();
    let completed_keys: Vec<String> = recent_done
        .iter()
        .take(12)
        .map(|t| format!("{}-{} {}", access.project.key, t.number, t.title))
        .collect();
    let in_progress_count = active_tasks
        .iter()
        .filter(|t| matches!(t.stage, PipelineStage::InProgress | PipelineStage::Review | PipelineStage::Qa))
        .count();

    let mut post = ProjectStatusUpdate {
        id: new_id(),
        created_at: now,
        updated_at: now,
        project_id: access.project.id.clone(),
        author_id: user.id.clone(),
        health: body.health,
        milestone_id: body.milestone_id,
        summary: summary.clone(),
        completed_count,
        completed_keys,
        in_progress_count,
        webhook_sent: false,
    };

    if body.send_webhook {
        let abs_link = format!(
            "{}/projects/{}/cycles?tab=pulse",
            state.settings.app_url.trim_end_matches('/'),
            access.project.id
        );
        dispatch_project_webhooks(
            &state.db,
            state.webhook_sender.clone(),
            &access.project,
            "task.updated",
            format!("[상태 업데이트 · {}] {}", post.health.label(), access.project.name),
            format!(
                "{summary}\n(최근 {window_days}일 완료 {completed_count}건 · 진행 중 {in_progress_count}건)"
            ),
            abs_link,
            Some(json!({ "pulse_id": post.id, "health": post.health })),
        );
        post.webhook_sent = true;
    }

    state.db.project_updates.create(&post)?;
    publish_event(
        &state.db,
        &state.events,
        &access.project.id,
        "project.pulse_created",
        json!({ "update_id": post.id, "health": post.health }),
    );
    Ok((StatusCode::CREATED, Json(post)))
}

async fn delete_project_update(
    State(state): State<AppState>,
    Path((project_id, update_id)): Path<(String, String)>,
    AuthUser(user): AuthUser,
) -> ApiResult<StatusCode> {
    let access = require_project_access(&state, &project_id, &user)?;
    let post = state
        .db
        .project_updates
        .get(&update_id)?
        .filter(|u| u.project_id == access.project.id)
        .ok_or_else(|| ApiError::not_found("Status update not found"))?;
    if post.author_id != user.id {
        require_perm(&access, Permission::Delete)?;
    }
    state.db.project_updates.delete(&post.id)?;
    Ok(StatusCode::NO_CONTENT)
}
