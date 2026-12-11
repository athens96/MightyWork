use std::collections::HashMap;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};

use crate::error::{ApiError, ApiResult};
use crate::models::{
    new_id, utcnow, AutomationLog, AutomationRule, AutomationRuleCreate, AutomationRuleUpdate,
    Permission, RecurringTaskCreate, RecurringTaskRule, RecurringTaskUpdate, TaskRead,
};
use crate::routes::deps::{require_perm, require_project_access, AuthUser};
use crate::routes::tasks::build_task_read;
use crate::services::access::is_member_user;
use crate::services::audit::record_audit;
use crate::services::automation::execute_recurring_rule;
use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/projects/{project_id}/recurring-tasks",
            get(list_recurring).post(create_recurring),
        )
        .route(
            "/projects/{project_id}/recurring-tasks/{rule_id}",
            patch(update_recurring).delete(delete_recurring),
        )
        .route(
            "/projects/{project_id}/recurring-tasks/{rule_id}/run-now",
            post(run_recurring_now),
        )
        .route(
            "/projects/{project_id}/automations",
            get(list_automations).post(create_automation),
        )
        .route(
            "/projects/{project_id}/automations/{rule_id}",
            patch(update_automation).delete(delete_automation),
        )
        .route(
            "/projects/{project_id}/automation-logs",
            get(list_automation_logs),
        )
}

// ---------------------------------------------------------------- Recurring Tasks

async fn list_recurring(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<RecurringTaskRule>>> {
    let access = require_project_access(&state, &project_id, &user)?;
    let mut items = state.db.recurring_task_rules.list_by_project(&access.project.id)?;
    items.sort_by(|a, b| a.next_run_date.cmp(&b.next_run_date).then_with(|| a.name.cmp(&b.name)));
    Ok(Json(items))
}

async fn create_recurring(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
    Json(body): Json<RecurringTaskCreate>,
) -> ApiResult<(StatusCode, Json<RecurringTaskRule>)> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    let name = body.name.trim().to_string();
    let title_template = body.title_template.trim().to_string();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(ApiError::unprocessable("name must be 1..100 chars"));
    }
    if title_template.is_empty() || title_template.chars().count() > 200 {
        return Err(ApiError::unprocessable("title_template must be 1..200 chars"));
    }
    if let Some(ref aid) = body.assignee_id {
        if !is_member_user(&state.db, &access.project, aid)? {
            return Err(ApiError::bad_request("Assignee must be a project member"));
        }
    }

    let now = utcnow();
    let rule = RecurringTaskRule {
        id: new_id(),
        created_at: now,
        updated_at: now,
        project_id: access.project.id.clone(),
        name: name.clone(),
        title_template,
        description: body.description,
        stage: body.stage,
        priority: body.priority,
        assignee_id: body.assignee_id,
        tags: body.tags.into_iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect(),
        checklist: body.checklist.into_iter().map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect(),
        frequency: body.frequency,
        interval: body.interval.clamp(1, 52),
        day_of_week: body.day_of_week.map(|d| d.min(6)),
        day_of_month: body.day_of_month.map(|d| d.clamp(1, 28)),
        next_run_date: body.next_run_date.unwrap_or_else(|| now.date_naive()),
        enabled: body.enabled,
        run_count: 0,
        last_run_at: None,
        created_by: user.id.clone(),
    };
    state.db.recurring_task_rules.create(&rule)?;
    record_audit(
        &state.db,
        &access.project.id,
        &user.id,
        "recurring.created",
        "recurring",
        &rule.id,
        format!("반복 일감 규칙 '{name}' 생성"),
        HashMap::new(),
    );
    Ok((StatusCode::CREATED, Json(rule)))
}

async fn update_recurring(
    State(state): State<AppState>,
    Path((project_id, rule_id)): Path<(String, String)>,
    AuthUser(user): AuthUser,
    Json(body): Json<RecurringTaskUpdate>,
) -> ApiResult<Json<RecurringTaskRule>> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    let mut rule = state
        .db
        .recurring_task_rules
        .get(&rule_id)?
        .filter(|r| r.project_id == access.project.id)
        .ok_or_else(|| ApiError::not_found("Recurring rule not found"))?;

    if let Some(name) = body.name {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 100 {
            return Err(ApiError::unprocessable("name must be 1..100 chars"));
        }
        rule.name = trimmed;
    }
    if let Some(tpl) = body.title_template {
        let trimmed = tpl.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 200 {
            return Err(ApiError::unprocessable("title_template must be 1..200 chars"));
        }
        rule.title_template = trimmed;
    }
    if let Some(desc) = body.description {
        rule.description = desc;
    }
    if let Some(stage) = body.stage {
        rule.stage = stage;
    }
    if let Some(prio) = body.priority {
        rule.priority = prio;
    }
    if let Some(aid_opt) = body.assignee_id {
        if let Some(ref aid) = aid_opt {
            if !is_member_user(&state.db, &access.project, aid)? {
                return Err(ApiError::bad_request("Assignee must be a project member"));
            }
        }
        rule.assignee_id = aid_opt;
    }
    if let Some(tags) = body.tags {
        rule.tags = tags.into_iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();
    }
    if let Some(cl) = body.checklist {
        rule.checklist = cl.into_iter().map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect();
    }
    if let Some(freq) = body.frequency {
        rule.frequency = freq;
    }
    if let Some(iv) = body.interval {
        rule.interval = iv.clamp(1, 52);
    }
    if let Some(dow) = body.day_of_week {
        rule.day_of_week = dow.map(|d| d.min(6));
    }
    if let Some(dom) = body.day_of_month {
        rule.day_of_month = dom.map(|d| d.clamp(1, 28));
    }
    if let Some(nrd) = body.next_run_date {
        rule.next_run_date = nrd;
    }
    if let Some(en) = body.enabled {
        rule.enabled = en;
    }
    rule.updated_at = utcnow();
    state.db.recurring_task_rules.update(&rule)?;
    Ok(Json(rule))
}

async fn delete_recurring(
    State(state): State<AppState>,
    Path((project_id, rule_id)): Path<(String, String)>,
    AuthUser(user): AuthUser,
) -> ApiResult<StatusCode> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    let rule = state
        .db
        .recurring_task_rules
        .get(&rule_id)?
        .filter(|r| r.project_id == access.project.id)
        .ok_or_else(|| ApiError::not_found("Recurring rule not found"))?;
    state.db.recurring_task_rules.delete(&rule.id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn run_recurring_now(
    State(state): State<AppState>,
    Path((project_id, rule_id)): Path<(String, String)>,
    AuthUser(user): AuthUser,
) -> ApiResult<(StatusCode, Json<TaskRead>)> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Create)?;
    let mut rule = state
        .db
        .recurring_task_rules
        .get(&rule_id)?
        .filter(|r| r.project_id == access.project.id)
        .ok_or_else(|| ApiError::not_found("Recurring rule not found"))?;

    let today = utcnow().date_naive();
    let task = execute_recurring_rule(&state.db, &state.events, &access.project, &mut rule, &user.id, today)?;
    Ok((
        StatusCode::CREATED,
        Json(build_task_read(&state.db, task, Some(0), Some((0, 0)), Some(0))?),
    ))
}

// ---------------------------------------------------------------- If-Then Automation Rules

async fn list_automations(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<AutomationRule>>> {
    let access = require_project_access(&state, &project_id, &user)?;
    let mut items = state.db.automation_rules.list_by_project(&access.project.id)?;
    items.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    Ok(Json(items))
}

async fn create_automation(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
    Json(body): Json<AutomationRuleCreate>,
) -> ApiResult<(StatusCode, Json<AutomationRule>)> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    let name = body.name.trim().to_string();
    let action_value = body.action_value.trim().to_string();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(ApiError::unprocessable("name must be 1..100 chars"));
    }
    if action_value.is_empty() {
        return Err(ApiError::unprocessable("action_value is required"));
    }
    let now = utcnow();
    let rule = AutomationRule {
        id: new_id(),
        created_at: now,
        updated_at: now,
        project_id: access.project.id.clone(),
        name: name.clone(),
        enabled: body.enabled,
        trigger: body.trigger,
        trigger_value: body.trigger_value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
        action: body.action,
        action_value,
        run_count: 0,
        last_run_at: None,
        created_by: user.id.clone(),
    };
    state.db.automation_rules.create(&rule)?;
    record_audit(
        &state.db,
        &access.project.id,
        &user.id,
        "automation.created",
        "automation",
        &rule.id,
        format!("자동화 규칙 '{name}' 생성"),
        HashMap::new(),
    );
    Ok((StatusCode::CREATED, Json(rule)))
}

async fn update_automation(
    State(state): State<AppState>,
    Path((project_id, rule_id)): Path<(String, String)>,
    AuthUser(user): AuthUser,
    Json(body): Json<AutomationRuleUpdate>,
) -> ApiResult<Json<AutomationRule>> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    let mut rule = state
        .db
        .automation_rules
        .get(&rule_id)?
        .filter(|r| r.project_id == access.project.id)
        .ok_or_else(|| ApiError::not_found("Automation rule not found"))?;

    if let Some(name) = body.name {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 100 {
            return Err(ApiError::unprocessable("name must be 1..100 chars"));
        }
        rule.name = trimmed;
    }
    if let Some(en) = body.enabled {
        rule.enabled = en;
    }
    if let Some(tr) = body.trigger {
        rule.trigger = tr;
    }
    if let Some(tv) = body.trigger_value {
        rule.trigger_value = tv.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    }
    if let Some(ac) = body.action {
        rule.action = ac;
    }
    if let Some(av) = body.action_value {
        let trimmed = av.trim().to_string();
        if trimmed.is_empty() {
            return Err(ApiError::unprocessable("action_value is required"));
        }
        rule.action_value = trimmed;
    }
    rule.updated_at = utcnow();
    state.db.automation_rules.update(&rule)?;
    Ok(Json(rule))
}

async fn delete_automation(
    State(state): State<AppState>,
    Path((project_id, rule_id)): Path<(String, String)>,
    AuthUser(user): AuthUser,
) -> ApiResult<StatusCode> {
    let access = require_project_access(&state, &project_id, &user)?;
    require_perm(&access, Permission::Edit)?;
    let rule = state
        .db
        .automation_rules
        .get(&rule_id)?
        .filter(|r| r.project_id == access.project.id)
        .ok_or_else(|| ApiError::not_found("Automation rule not found"))?;
    state.db.automation_rules.delete(&rule.id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_automation_logs(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<AutomationLog>>> {
    let access = require_project_access(&state, &project_id, &user)?;
    let mut logs = state.db.automation_logs.list_by_project(&access.project.id)?;
    logs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    logs.truncate(50);
    Ok(Json(logs))
}
