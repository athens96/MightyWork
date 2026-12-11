use std::collections::HashMap;

use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::Serialize;

use crate::models::{Cycle, PipelineStage, PipelineStageInfo, Task, TaskActivity, User};

#[derive(Debug, Clone, Serialize)]
pub struct InsightsSummary {
    pub window_days: i64,
    pub total_tasks: usize,
    pub completed_in_window: usize,
    pub active_wip: usize,
    pub avg_cycle_time_hours: Option<f64>,
    pub median_cycle_time_hours: Option<f64>,
    pub avg_lead_time_hours: Option<f64>,
    pub median_lead_time_hours: Option<f64>,
    pub throughput_per_week: f64,
    pub bottleneck_stage: Option<PipelineStage>,
    pub bottleneck_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StageBottleneck {
    pub stage: PipelineStage,
    pub label: String,
    pub avg_hours: f64,
    pub median_hours: f64,
    pub sample_count: usize,
    pub current_count: usize,
    pub wip_limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WeeklyThroughputPoint {
    pub week_start: String,
    pub label: String,
    pub created_tasks: usize,
    pub completed_tasks: usize,
    pub completed_points: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CycleVelocityPoint {
    pub id: String,
    pub name: String,
    pub status: String,
    pub start_date: NaiveDate,
    pub end_date: NaiveDate,
    pub total_tasks: usize,
    pub done_tasks: usize,
    pub total_points: i64,
    pub done_points: i64,
    pub completion_pct: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AssigneeWorkload {
    pub user_id: Option<String>,
    pub name: String,
    pub email: String,
    pub picture: Option<String>,
    pub in_progress: usize,
    pub review_qa: usize,
    pub todo: usize,
    pub done_in_window: usize,
    pub active_points: i64,
    pub overdue_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectInsights {
    pub summary: InsightsSummary,
    pub stage_bottlenecks: Vec<StageBottleneck>,
    pub weekly_throughput: Vec<WeeklyThroughputPoint>,
    pub cycle_velocity: Vec<CycleVelocityPoint>,
    pub workload: Vec<AssigneeWorkload>,
}

fn parse_stage_value(v: &serde_json::Value) -> Option<PipelineStage> {
    let s = v.as_str()?;
    match s {
        "backlog" => Some(PipelineStage::Backlog),
        "todo" => Some(PipelineStage::Todo),
        "in_progress" => Some(PipelineStage::InProgress),
        "review" => Some(PipelineStage::Review),
        "qa" => Some(PipelineStage::Qa),
        "done" => Some(PipelineStage::Done),
        _ => None,
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn avg_opt(vals: &[f64]) -> Option<f64> {
    if vals.is_empty() {
        return None;
    }
    Some(round1(vals.iter().sum::<f64>() / vals.len() as f64))
}

fn median_opt(vals: &[f64]) -> Option<f64> {
    if vals.is_empty() {
        return None;
    }
    let mut s = vals.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = s.len();
    let med = if n % 2 == 1 {
        s[n / 2]
    } else {
        (s[n / 2 - 1] + s[n / 2]) / 2.0
    };
    Some(round1(med))
}

fn is_work_stage(s: PipelineStage) -> bool {
    matches!(s, PipelineStage::InProgress | PipelineStage::Review | PipelineStage::Qa)
}

fn week_monday(d: NaiveDate) -> NaiveDate {
    let offset = d.weekday().num_days_from_monday() as i64;
    d - Duration::days(offset)
}

/// 프로젝트 일감 · 활동 이력(TaskActivity) · 사이클 · 멤버로부터 흐름 인사이트 지표를 계산한다.
pub fn compute_project_insights(
    tasks: &[Task],
    activities: &[TaskActivity],
    cycles: &[Cycle],
    stages: &[PipelineStageInfo],
    users_by_id: &HashMap<String, User>,
    window_days: i64,
    now: DateTime<Utc>,
) -> ProjectInsights {
    let days = window_days.clamp(7, 365);
    let window_start = now - Duration::days(days);
    let today = now.date_naive();

    // 일감별 stage 변경 활동 이력 그룹핑 (시간순 정렬)
    let mut stage_acts: HashMap<&str, Vec<&TaskActivity>> = HashMap::new();
    for act in activities {
        if act.field.as_deref() == Some("stage") {
            stage_acts.entry(act.task_id.as_str()).or_default().push(act);
        }
    }
    for list in stage_acts.values_mut() {
        list.sort_by_key(|a| a.created_at);
    }

    let mut stage_durations: HashMap<PipelineStage, Vec<f64>> = HashMap::new();
    let mut stage_current: HashMap<PipelineStage, usize> = HashMap::new();
    let mut cycle_times: Vec<f64> = Vec::new();
    let mut lead_times: Vec<f64> = Vec::new();
    let mut done_in_window_map: HashMap<Option<String>, usize> = HashMap::new();
    let mut completed_in_window: usize = 0;

    // 주간 버킷 준비 (최소 4주, 최대 12주)
    let num_weeks = ((days as f64) / 7.0).ceil().clamp(4.0, 12.0) as i64;
    let current_monday = week_monday(today);
    let first_monday = current_monday - Duration::weeks(num_weeks - 1);
    let mut weekly_created: HashMap<NaiveDate, usize> = HashMap::new();
    let mut weekly_done: HashMap<NaiveDate, (usize, i64)> = HashMap::new();

    for task in tasks {
        *stage_current.entry(task.stage).or_insert(0) += 1;

        let created_wk = week_monday(task.created_at.date_naive());
        if created_wk >= first_monday && created_wk <= current_monday {
            *weekly_created.entry(created_wk).or_insert(0) += 1;
        }

        let acts = stage_acts.get(task.id.as_str()).map(|v| v.as_slice()).unwrap_or(&[]);

        // 1. 단계 체류 구간 재구성
        let mut cur_stage = acts
            .first()
            .and_then(|a| parse_stage_value(&a.old))
            .unwrap_or(task.stage);
        let mut cur_start = task.created_at;
        let mut first_work_at: Option<DateTime<Utc>> = if is_work_stage(cur_stage) {
            Some(cur_start)
        } else {
            None
        };
        let mut last_done_at: Option<DateTime<Utc>> = None;

        for act in acts {
            if act.created_at > cur_start && cur_stage != PipelineStage::Done {
                if act.created_at >= window_start {
                    let hrs = (act.created_at - cur_start).num_seconds().max(0) as f64 / 3600.0;
                    stage_durations.entry(cur_stage).or_default().push(hrs);
                }
            }
            if let Some(next_stage) = parse_stage_value(&act.new) {
                cur_stage = next_stage;
                cur_start = act.created_at;
                if first_work_at.is_none() && is_work_stage(next_stage) {
                    first_work_at = Some(act.created_at);
                }
                if next_stage == PipelineStage::Done {
                    last_done_at = Some(act.created_at);
                }
            }
        }

        // 아직 미완료인 현재 진행 구간도 실시간 병목 체류 시간에 반영
        if cur_stage != PipelineStage::Done && now > cur_start {
            let hrs = (now - cur_start).num_seconds().max(0) as f64 / 3600.0;
            stage_durations.entry(cur_stage).or_default().push(hrs);
        }

        // 2. 완료된 일감의 Cycle Time / Lead Time 및 주간 처리량
        if task.stage == PipelineStage::Done {
            let done_at = last_done_at.unwrap_or(task.updated_at);
            let done_wk = week_monday(done_at.date_naive());
            if done_wk >= first_monday && done_wk <= current_monday {
                let entry = weekly_done.entry(done_wk).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += task.estimate.unwrap_or(0);
            }
            if done_at >= window_start {
                completed_in_window += 1;
                *done_in_window_map.entry(task.assignee_id.clone()).or_insert(0) += 1;
                let lead_hrs = (done_at - task.created_at).num_seconds().max(0) as f64 / 3600.0;
                lead_times.push(lead_hrs);
                let work_start = first_work_at.filter(|&t| t <= done_at).unwrap_or(task.created_at);
                let cycle_hrs = (done_at - work_start).num_seconds().max(0) as f64 / 3600.0;
                cycle_times.push(cycle_hrs);
            }
        }
    }

    // 3. 단계별 병목 정리 (done 제외)
    let stage_meta: HashMap<PipelineStage, &PipelineStageInfo> = stages.iter().map(|s| (s.key, s)).collect();
    let ordered_stages = [
        PipelineStage::Backlog,
        PipelineStage::Todo,
        PipelineStage::InProgress,
        PipelineStage::Review,
        PipelineStage::Qa,
    ];
    let stage_bottlenecks: Vec<StageBottleneck> = ordered_stages
        .iter()
        .map(|&st| {
            let durs = stage_durations.get(&st).map(|v| v.as_slice()).unwrap_or(&[]);
            let info = stage_meta.get(&st);
            StageBottleneck {
                stage: st,
                label: info.map(|i| i.label.clone()).unwrap_or_else(|| st.label().into()),
                avg_hours: avg_opt(durs).unwrap_or(0.0),
                median_hours: median_opt(durs).unwrap_or(0.0),
                sample_count: durs.len(),
                current_count: *stage_current.get(&st).unwrap_or(&0),
                wip_limit: info.and_then(|i| i.wip_limit),
            }
        })
        .collect();

    // 활성 단계(todo/in_progress/review/qa) 중 최장 평균 체류 단계를 병목으로 지목
    let bottleneck = stage_bottlenecks
        .iter()
        .filter(|b| b.stage != PipelineStage::Backlog && b.sample_count > 0 && b.avg_hours > 0.0)
        .max_by(|a, b| a.avg_hours.partial_cmp(&b.avg_hours).unwrap_or(std::cmp::Ordering::Equal));

    // 4. 주간 처리량 시계열
    let mut weekly_throughput = Vec::with_capacity(num_weeks as usize);
    for i in 0..num_weeks {
        let wk = first_monday + Duration::weeks(i);
        let (done_cnt, done_pts) = weekly_done.get(&wk).copied().unwrap_or((0, 0));
        let created_cnt = weekly_created.get(&wk).copied().unwrap_or(0);
        weekly_throughput.push(WeeklyThroughputPoint {
            week_start: wk.format("%Y-%m-%d").to_string(),
            label: wk.format("%m/%d").to_string(),
            created_tasks: created_cnt,
            completed_tasks: done_cnt,
            completed_points: done_pts,
        });
    }

    // 5. 사이클별 Velocity
    let mut sorted_cycles = cycles.to_vec();
    sorted_cycles.sort_by_key(|c| c.start_date);
    let mut by_cycle: HashMap<&str, (usize, usize, i64, i64)> = HashMap::new();
    for t in tasks {
        if let Some(cid) = t.cycle_id.as_deref() {
            let e = by_cycle.entry(cid).or_insert((0, 0, 0, 0));
            e.0 += 1;
            let pts = t.estimate.unwrap_or(0);
            e.2 += pts;
            if t.stage == PipelineStage::Done {
                e.1 += 1;
                e.3 += pts;
            }
        }
    }
    let cycle_velocity: Vec<CycleVelocityPoint> = sorted_cycles
        .into_iter()
        .rev()
        .take(10)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|c| {
            let (total_tasks, done_tasks, total_points, done_points) =
                by_cycle.get(c.id.as_str()).copied().unwrap_or((0, 0, 0, 0));
            let completion_pct = if total_tasks > 0 {
                ((done_tasks as f64 / total_tasks as f64) * 100.0).round() as i64
            } else {
                0
            };
            CycleVelocityPoint {
                id: c.id,
                name: c.name,
                status: c.status,
                start_date: c.start_date,
                end_date: c.end_date,
                total_tasks,
                done_tasks,
                total_points,
                done_points,
                completion_pct,
            }
        })
        .collect();

    // 6. 담당자별 업무 부하 (Workload)
    let mut wl_map: HashMap<Option<String>, (usize, usize, usize, i64, usize)> = HashMap::new();
    for t in tasks {
        let e = wl_map.entry(t.assignee_id.clone()).or_insert((0, 0, 0, 0, 0));
        match t.stage {
            PipelineStage::InProgress => {
                e.0 += 1;
                e.3 += t.estimate.unwrap_or(0);
            }
            PipelineStage::Review | PipelineStage::Qa => {
                e.1 += 1;
                e.3 += t.estimate.unwrap_or(0);
            }
            PipelineStage::Todo | PipelineStage::Backlog => {
                e.2 += 1;
                e.3 += t.estimate.unwrap_or(0);
            }
            PipelineStage::Done => {}
        }
        if t.stage != PipelineStage::Done && t.due_date.is_some_and(|d| d < today) {
            e.4 += 1;
        }
    }

    let mut workload: Vec<AssigneeWorkload> = wl_map
        .into_iter()
        .map(|(uid, (in_progress, review_qa, todo, active_points, overdue_count))| {
            let done_in_window = done_in_window_map.get(&uid).copied().unwrap_or(0);
            let (name, email, picture) = match uid.as_deref().and_then(|id| users_by_id.get(id)) {
                Some(u) => (
                    if u.name.trim().is_empty() { u.email.clone() } else { u.name.clone() },
                    u.email.clone(),
                    u.picture.clone(),
                ),
                None => ("미지정".into(), String::new(), None),
            };
            AssigneeWorkload {
                user_id: uid,
                name,
                email,
                picture,
                in_progress,
                review_qa,
                todo,
                done_in_window,
                active_points,
                overdue_count,
            }
        })
        .filter(|w| w.in_progress + w.review_qa + w.todo + w.done_in_window > 0)
        .collect();

    workload.sort_by(|a, b| {
        // 미지정은 항상 맨 아래
        match (a.user_id.is_some(), b.user_id.is_some()) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => (b.in_progress + b.review_qa)
                .cmp(&(a.in_progress + a.review_qa))
                .then_with(|| b.todo.cmp(&a.todo))
                .then_with(|| a.name.cmp(&b.name)),
        }
    });

    let active_wip = stage_current.get(&PipelineStage::InProgress).copied().unwrap_or(0)
        + stage_current.get(&PipelineStage::Review).copied().unwrap_or(0)
        + stage_current.get(&PipelineStage::Qa).copied().unwrap_or(0);
    let weeks_f = (days as f64 / 7.0).max(1.0);

    ProjectInsights {
        summary: InsightsSummary {
            window_days: days,
            total_tasks: tasks.len(),
            completed_in_window,
            active_wip,
            avg_cycle_time_hours: avg_opt(&cycle_times),
            median_cycle_time_hours: median_opt(&cycle_times),
            avg_lead_time_hours: avg_opt(&lead_times),
            median_lead_time_hours: median_opt(&lead_times),
            throughput_per_week: round1(completed_in_window as f64 / weeks_f),
            bottleneck_stage: bottleneck.map(|b| b.stage),
            bottleneck_label: bottleneck.map(|b| b.label.clone()),
        },
        stage_bottlenecks,
        weekly_throughput,
        cycle_velocity,
        workload,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{default_pipeline_stages, Priority};
    use serde_json::json;

    fn make_task(id: &str, num: i64, stage: PipelineStage, assignee: Option<&str>, created_at: DateTime<Utc>, updated_at: DateTime<Utc>, estimate: Option<i64>) -> Task {
        Task {
            id: id.into(),
            created_at,
            updated_at,
            project_id: "p1".into(),
            number: num,
            title: format!("Task {num}"),
            description: String::new(),
            stage,
            priority: Priority::Medium,
            parent_id: None,
            cycle_id: None,
            milestone_id: None,
            version: None,
            assignee_id: assignee.map(str::to_string),
            tags: vec![],
            start_date: None,
            due_date: None,
            estimate,
            checklist: vec![],
            created_by: "u1".into(),
            triage_status: None,
            triage_snooze_until: None,
            triage_source: String::new(),
            watcher_ids: vec![],
            via_client: None,
            deleted_at: None,
            deleted_by: None,
            custom_values: std::collections::HashMap::new(),
        }
    }

    fn stage_act(task_id: &str, old: &str, new: &str, at: DateTime<Utc>) -> TaskActivity {
        TaskActivity {
            id: format!("a-{task_id}-{new}"),
            created_at: at,
            updated_at: at,
            project_id: "p1".into(),
            task_id: task_id.into(),
            actor_id: "u1".into(),
            kind: "updated".into(),
            field: Some("stage".into()),
            old: json!(old),
            new: json!(new),
            via_client: None,
        }
    }

    #[test]
    fn computes_cycle_lead_time_bottleneck_and_workload() {
        let now = Utc::now();
        let t1_created = now - Duration::hours(48);
        let t1_inprog = now - Duration::hours(36);
        let t1_review = now - Duration::hours(24);
        let t1_done = now - Duration::hours(6);

        let t1 = make_task("t1", 1, PipelineStage::Done, Some("u1"), t1_created, t1_done, Some(3));
        let t2 = make_task("t2", 2, PipelineStage::Review, Some("u1"), now - Duration::hours(10), now - Duration::hours(10), Some(5));

        let acts = vec![
            stage_act("t1", "todo", "in_progress", t1_inprog),
            stage_act("t1", "in_progress", "review", t1_review),
            stage_act("t1", "review", "done", t1_done),
        ];

        let mut users = HashMap::new();
        users.insert(
            "u1".into(),
            User {
                id: "u1".into(),
                created_at: now,
                updated_at: now,
                email: "dev@example.com".into(),
                name: "김개발".into(),
                picture: None,
                last_login_at: None,
            },
        );

        let res = compute_project_insights(&[t1, t2], &acts, &[], &default_pipeline_stages(), &users, 30, now);
        assert_eq!(res.summary.completed_in_window, 1);
        assert_eq!(res.summary.active_wip, 1);
        // Lead time = 48 - 6 = 42h, Cycle time = 36 - 6 = 30h
        assert_eq!(res.summary.avg_lead_time_hours, Some(42.0));
        assert_eq!(res.summary.avg_cycle_time_hours, Some(30.0));
        // review dwell: t1(18h) + t2(10h) -> avg 14h (highest active stage!)
        assert_eq!(res.summary.bottleneck_stage, Some(PipelineStage::Review));
        assert_eq!(res.workload.len(), 1);
        assert_eq!(res.workload[0].name, "김개발");
        assert_eq!(res.workload[0].review_qa, 1);
        assert_eq!(res.workload[0].done_in_window, 1);
        assert_eq!(res.workload[0].active_points, 5);
    }
}
