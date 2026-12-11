use chrono::{Datelike, Duration, NaiveDate};
use serde_json::json;

use crate::db::Database;
use crate::error::{ApiError, ApiResult};
use crate::models::{
    new_id, utcnow, AutomationAction, AutomationLog, AutomationRule, AutomationTrigger,
    ChecklistItem, PipelineStage, Priority, Project, RecurringFrequency, RecurringTaskRule, Task,
};
use crate::services::events::{publish_event, EventBus};
use crate::services::notifications::notify_user;
use crate::services::tasks::{record_changes, record_created};

/// 반복 주기에 맞춰 다음 실행 날짜 계산
pub fn advance_next_run_date(
    current: NaiveDate,
    frequency: RecurringFrequency,
    interval: i64,
    day_of_week: Option<u8>,
    day_of_month: Option<u8>,
) -> NaiveDate {
    let step = interval.clamp(1, 52);
    match frequency {
        RecurringFrequency::Daily => current + Duration::days(step),
        RecurringFrequency::Weekly => {
            let mut next = current + Duration::days(step * 7);
            if let Some(target_dow) = day_of_week.filter(|&d| d <= 6) {
                let cur_dow = next.weekday().num_days_from_monday() as i64;
                let diff = target_dow as i64 - cur_dow;
                let adjusted = next + Duration::days(diff);
                next = if adjusted <= current {
                    adjusted + Duration::days(7)
                } else {
                    adjusted
                };
            }
            next
        }
        RecurringFrequency::Monthly => {
            let total_months = (current.year() as i64) * 12 + (current.month() as i64 - 1) + step;
            let year = (total_months / 12) as i32;
            let month = (total_months % 12 + 1) as u32;
            let target_day = day_of_month
                .map(|d| d.clamp(1, 31) as u32)
                .unwrap_or(current.day());
            let max_day = last_day_of_month(year, month);
            NaiveDate::from_ymd_opt(year, month, target_day.min(max_day))
                .unwrap_or(current + Duration::days(30))
        }
    }
}

fn last_day_of_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    NaiveDate::from_ymd_opt(ny, nm, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

fn render_template(raw: &str, today: NaiveDate) -> String {
    let ymd = today.format("%Y-%m-%d").to_string();
    let ym = today.format("%Y-%m").to_string();
    raw.replace("{{date}}", &ymd).replace("{{month}}", &ym)
}

fn record_automation_log(
    db: &Database,
    project_id: &str,
    rule_id: &str,
    rule_name: &str,
    rule_kind: &str,
    task_id: &str,
    task_key: &str,
    summary: String,
) {
    let now = utcnow();
    let _ = db.automation_logs.create(&AutomationLog {
        id: new_id(),
        created_at: now,
        updated_at: now,
        project_id: project_id.to_string(),
        rule_id: rule_id.to_string(),
        rule_name: rule_name.to_string(),
        rule_kind: rule_kind.to_string(),
        task_id: task_id.to_string(),
        task_key: task_key.to_string(),
        summary,
    });
}

/// 반복 일감 규칙 1건을 실행해 새 일감을 생성하고 다음 실행일을 갱신한다.
pub fn execute_recurring_rule(
    db: &Database,
    events: &EventBus,
    project: &Project,
    rule: &mut RecurringTaskRule,
    actor_id: &str,
    today: NaiveDate,
) -> ApiResult<Task> {
    let number = db
        .allocate_task_number(&project.id)?
        .ok_or_else(|| ApiError::not_found("Project not found"))?;
    let now = utcnow();
    let title = render_template(&rule.title_template, today).trim().to_string();
    let title = if title.is_empty() {
        rule.name.clone()
    } else {
        title
    };
    let description = render_template(&rule.description, today);
    let checklist: Vec<ChecklistItem> = rule
        .checklist
        .iter()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(ChecklistItem {
                    id: new_id(),
                    text: trimmed.to_string(),
                    done: false,
                })
            }
        })
        .collect();

    let task = Task {
        id: new_id(),
        created_at: now,
        updated_at: now,
        title,
        description,
        stage: rule.stage,
        priority: rule.priority,
        parent_id: None,
        cycle_id: None,
        milestone_id: None,
        version: None,
        assignee_id: rule.assignee_id.clone(),
        tags: rule.tags.clone(),
        start_date: Some(today),
        due_date: None,
        estimate: None,
        checklist,
        triage_status: None,
        triage_snooze_until: None,
        triage_source: String::new(),
        project_id: project.id.clone(),
        number,
        created_by: actor_id.to_string(),
        watcher_ids: vec![],
        deleted_at: None,
        deleted_by: None,
        via_client: Some("recurring-scheduler".to_string()),
        custom_values: std::collections::HashMap::new(),
    };

    db.tasks.create(&task)?;
    record_created(db, &task, actor_id, Some("recurring-scheduler".to_string()));

    let key = format!("{}-{}", project.key, task.number);
    let link = format!("/projects/{}/tasks/{}", project.id, task.id);
    if let Some(aid) = &task.assignee_id {
        notify_user(
            db,
            events,
            aid,
            &project.id,
            actor_id,
            "assigned",
            &format!("[반복] {key} '{}' 일감이 자동 생성되었습니다", task.title),
            "",
            &link,
        );
    }

    // 다음 실행일 갱신
    let base_date = if rule.next_run_date > today {
        today
    } else {
        rule.next_run_date
    };
    let mut next = advance_next_run_date(
        base_date,
        rule.frequency,
        rule.interval,
        rule.day_of_week,
        rule.day_of_month,
    );
    while next <= today {
        next = advance_next_run_date(
            next,
            rule.frequency,
            rule.interval,
            rule.day_of_week,
            rule.day_of_month,
        );
    }
    rule.next_run_date = next;
    rule.run_count += 1;
    rule.last_run_at = Some(now);
    rule.updated_at = now;
    db.recurring_task_rules.update(rule)?;

    record_automation_log(
        db,
        &project.id,
        &rule.id,
        &rule.name,
        "recurring",
        &task.id,
        &key,
        format!("반복 일감 {key} '{}' 생성 (다음 실행: {next})", task.title),
    );
    publish_event(
        db,
        events,
        &project.id,
        "task.created",
        json!({ "task_id": task.id, "stage": task.stage.as_str(), "recurring_rule_id": rule.id }),
    );
    Ok(task)
}

/// 스케줄러에서 호출: 실행 예정일(`next_run_date <= today`)이 지난 활성 반복 일감 규칙을 일괄 실행한다.
pub fn run_due_recurring_rules(db: &Database, events: &EventBus) -> usize {
    let today = utcnow().date_naive();
    let Ok(rules) = db.recurring_task_rules.list() else {
        return 0;
    };
    let mut created = 0usize;
    for mut rule in rules {
        if !rule.enabled || rule.next_run_date > today {
            continue;
        }
        let Ok(Some(project)) = db.projects.get(&rule.project_id) else {
            continue;
        };
        let actor_id = rule.created_by.clone();
        if execute_recurring_rule(db, events, &project, &mut rule, &actor_id, today).is_ok() {
            created += 1;
        }
    }
    created
}

fn parse_stage(val: &str) -> Option<PipelineStage> {
    match val.trim() {
        "backlog" => Some(PipelineStage::Backlog),
        "todo" => Some(PipelineStage::Todo),
        "in_progress" => Some(PipelineStage::InProgress),
        "review" => Some(PipelineStage::Review),
        "qa" => Some(PipelineStage::Qa),
        "done" => Some(PipelineStage::Done),
        _ => None,
    }
}

fn parse_priority(val: &str) -> Option<Priority> {
    match val.trim() {
        "low" => Some(Priority::Low),
        "medium" => Some(Priority::Medium),
        "high" => Some(Priority::High),
        "urgent" => Some(Priority::Urgent),
        _ => None,
    }
}

/// 규칙 액션을 대상 일감에 적용하고 변경 시 DB·로그·SSE·알림을 기록한다.
fn apply_action_to_task(
    db: &Database,
    events: &EventBus,
    project: &Project,
    rule: &mut AutomationRule,
    target: &mut Task,
    actor_id: &str,
) -> bool {
    let prev = target.clone();
    let summary = match rule.action {
        AutomationAction::MoveStage => {
            let Some(stage) = parse_stage(&rule.action_value) else {
                return false;
            };
            if target.stage == stage {
                return false;
            }
            target.stage = stage;
            format!("단계 '{}' 자동 이동", stage.label())
        }
        AutomationAction::AssignUser => {
            let uid = rule.action_value.trim();
            if uid.is_empty() || target.assignee_id.as_deref() == Some(uid) {
                return false;
            }
            target.assignee_id = Some(uid.to_string());
            "작업자 자동 배정".to_string()
        }
        AutomationAction::AddTag => {
            let tag = rule.action_value.trim();
            if tag.is_empty() || target.tags.iter().any(|t| t.eq_ignore_ascii_case(tag)) {
                return false;
            }
            target.tags.push(tag.to_string());
            format!("레이블 '#{tag}' 자동 추가")
        }
        AutomationAction::SetPriority => {
            let Some(prio) = parse_priority(&rule.action_value) else {
                return false;
            };
            if target.priority == prio {
                return false;
            }
            target.priority = prio;
            format!("우선순위 '{}' 자동 변경", rule.action_value.trim())
        }
    };

    let now = utcnow();
    target.updated_at = now;
    if db.tasks.update(target).is_err() {
        return false;
    }
    record_changes(db, &prev, target, actor_id, Some("automation".to_string()));

    rule.run_count += 1;
    rule.last_run_at = Some(now);
    rule.updated_at = now;
    let _ = db.automation_rules.update(rule);

    let key = format!("{}-{}", project.key, target.number);
    let link = format!("/projects/{}/tasks/{}", project.id, target.id);
    record_automation_log(
        db,
        &project.id,
        &rule.id,
        &rule.name,
        "automation",
        &target.id,
        &key,
        format!("{key} '{}' → {summary}", target.title),
    );
    if target.assignee_id != prev.assignee_id {
        if let Some(aid) = &target.assignee_id {
            notify_user(
                db,
                events,
                aid,
                &project.id,
                actor_id,
                "assigned",
                &format!("[자동화] {key} '{}' 일감이 자동 배정되었습니다", target.title),
                "",
                &link,
            );
        }
    }
    publish_event(
        db,
        events,
        &project.id,
        "task.updated",
        json!({ "task_id": target.id, "stage": target.stage.as_str(), "automation_rule_id": rule.id }),
    );
    true
}

/// 일감 생성 직후 경량 자동화 규칙 평가 (`task_created_urgent`, `task_tag_added`)
pub fn evaluate_automations_on_task_created(
    db: &Database,
    events: &EventBus,
    project: &Project,
    task: &mut Task,
    actor_id: &str,
) {
    let Ok(rules) = db.automation_rules.list_by_project(&project.id) else {
        return;
    };
    for mut rule in rules {
        if !rule.enabled {
            continue;
        }
        let matched = match rule.trigger {
            AutomationTrigger::TaskCreatedUrgent => task.priority == Priority::Urgent,
            AutomationTrigger::TaskTagAdded => {
                let want = rule.trigger_value.as_deref().unwrap_or("").trim();
                !want.is_empty() && task.tags.iter().any(|t| t.eq_ignore_ascii_case(want))
            }
            _ => false,
        };
        if matched {
            apply_action_to_task(db, events, project, &mut rule, task, actor_id);
        }
    }
}

/// 일감 수정 직후 경량 자동화 규칙 평가 (`all_subtasks_done`, `task_stage_changed`, `task_tag_added`)
pub fn evaluate_automations_on_task_updated(
    db: &Database,
    events: &EventBus,
    project: &Project,
    prev: &Task,
    updated: &mut Task,
    actor_id: &str,
) {
    let Ok(rules) = db.automation_rules.list_by_project(&project.id) else {
        return;
    };
    let stage_changed = updated.stage != prev.stage;
    let added_tags: Vec<String> = updated
        .tags
        .iter()
        .filter(|t| !prev.tags.iter().any(|old| old.eq_ignore_ascii_case(t)))
        .cloned()
        .collect();

    for mut rule in rules {
        if !rule.enabled {
            continue;
        }
        match rule.trigger {
            AutomationTrigger::AllSubtasksDone => {
                if stage_changed && updated.stage == PipelineStage::Done {
                    if let Some(parent_id) = updated.parent_id.clone() {
                        if let Ok(all_tasks) = db.tasks.list_by_project(&project.id) {
                            let subs: Vec<&Task> = all_tasks
                                .iter()
                                .filter(|t| {
                                    t.deleted_at.is_none()
                                        && t.parent_id.as_deref() == Some(parent_id.as_str())
                                })
                                .collect();
                            if !subs.is_empty() && subs.iter().all(|s| s.stage == PipelineStage::Done) {
                                if let Ok(Some(mut parent)) = db.tasks.get(&parent_id) {
                                    if parent.deleted_at.is_none() {
                                        apply_action_to_task(
                                            db,
                                            events,
                                            project,
                                            &mut rule,
                                            &mut parent,
                                            actor_id,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
            AutomationTrigger::TaskStageChanged => {
                if stage_changed {
                    let want = rule.trigger_value.as_deref().unwrap_or("").trim();
                    if want.is_empty() || want == updated.stage.as_str() {
                        apply_action_to_task(db, events, project, &mut rule, updated, actor_id);
                    }
                }
            }
            AutomationTrigger::TaskTagAdded => {
                let want = rule.trigger_value.as_deref().unwrap_or("").trim();
                if !want.is_empty() && added_tags.iter().any(|t| t.eq_ignore_ascii_case(want)) {
                    apply_action_to_task(db, events, project, &mut rule, updated, actor_id);
                }
            }
            AutomationTrigger::TaskCreatedUrgent => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advances_daily_weekly_monthly_dates_cleanly() {
        let jan31 = NaiveDate::from_ymd_opt(2026, 1, 31).unwrap();
        assert_eq!(
            advance_next_run_date(jan31, RecurringFrequency::Daily, 3, None, None),
            NaiveDate::from_ymd_opt(2026, 2, 3).unwrap()
        );
        // Jan 31 + 1 month clamps to Feb 28 (2026 is non-leap)
        assert_eq!(
            advance_next_run_date(jan31, RecurringFrequency::Monthly, 1, None, Some(31)),
            NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()
        );
        // Weekly aligned to Monday (0)
        let wed = NaiveDate::from_ymd_opt(2026, 3, 4).unwrap();
        let next = advance_next_run_date(wed, RecurringFrequency::Weekly, 1, Some(0), None);
        assert_eq!(next.weekday(), chrono::Weekday::Mon);
        assert!(next > wed);
    }
}
