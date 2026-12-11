import { useCallback, useEffect, useState } from "react";
import { insightsApi } from "../../api";
import { Avatar } from "../../components/Avatar";
import { RefreshButton } from "../../components/RefreshButton";
import { formatDurationHours } from "../../lib/insightsFormat";
import { useAutoRefresh } from "../../lib/useAutoRefresh";
import type { CycleVelocityPoint, Project, ProjectInsights, WeeklyThroughputPoint } from "../../types";
import { STAGE_TONE } from "../tasks/tones";

const WINDOW_OPTIONS = [
  { days: 14, label: "14일" },
  { days: 30, label: "30일" },
  { days: 90, label: "90일" },
  { days: 365, label: "1년" },
] as const;

/** 주간 생성 vs 완료 SVG 그룹 막대 차트 */
function WeeklyThroughputChart({ data }: { data: WeeklyThroughputPoint[] }) {
  if (data.length === 0) return <div className="empty">집계할 주간 데이터가 없습니다.</div>;
  const W = 520;
  const H = 190;
  const padL = 28;
  const padR = 12;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.created_tasks, d.completed_tasks)));
  const slotW = plotW / data.length;
  const barW = Math.min(18, Math.max(7, slotW * 0.3));

  return (
    <div className="insights-svg-wrap">
      <div className="insights-legend">
        <span>
          <i className="legend-dot is-created" /> 생성
        </span>
        <span>
          <i className="legend-dot is-done" /> 완료
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="insights-svg" role="img" aria-label="주간 생성 및 완료 추이">
        {[0, 0.5, 1].map((r) => {
          const y = padT + plotH * (1 - r);
          const v = Math.round(maxVal * r);
          return (
            <g key={r}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} className="bd-grid" />
              <text x={padL - 5} y={y + 3} textAnchor="end" className="bd-axis">
                {v}
              </text>
            </g>
          );
        })}
        {data.map((pt, i) => {
          const cx = padL + slotW * i + slotW / 2;
          const hCreated = (pt.created_tasks / maxVal) * plotH;
          const hDone = (pt.completed_tasks / maxVal) * plotH;
          return (
            <g key={pt.week_start}>
              <rect
                x={cx - barW - 1.5}
                y={padT + plotH - hCreated}
                width={barW}
                height={Math.max(0, hCreated)}
                rx={3}
                className="ins-bar-created"
              >
                <title>{`${pt.week_start} 주간 생성: ${pt.created_tasks}건`}</title>
              </rect>
              <rect
                x={cx + 1.5}
                y={padT + plotH - hDone}
                width={barW}
                height={Math.max(0, hDone)}
                rx={3}
                className="ins-bar-done"
              >
                <title>{`${pt.week_start} 주간 완료: ${pt.completed_tasks}건 (${pt.completed_points}pt)`}</title>
              </rect>
              {pt.completed_tasks > 0 && (
                <text x={cx + 1.5 + barW / 2} y={padT + plotH - hDone - 4} textAnchor="middle" className="ins-bar-val">
                  {pt.completed_tasks}
                </text>
              )}
              <text x={cx} y={H - 8} textAnchor="middle" className="bd-axis">
                {pt.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** 사이클별 Velocity SVG 막대 차트 */
function CycleVelocityChart({ data }: { data: CycleVelocityPoint[] }) {
  if (data.length === 0) {
    return <div className="empty">생성된 사이클이 없습니다. '주간 처리량' 보기로 프로젝트 흐름을 확인하세요.</div>;
  }
  const usePoints = data.some((c) => c.total_points > 0);
  const W = 520;
  const H = 190;
  const padL = 30;
  const padR = 12;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...data.map((c) => (usePoints ? c.total_points : c.total_tasks)));
  const slotW = plotW / data.length;
  const barW = Math.min(28, Math.max(12, slotW * 0.48));

  return (
    <div className="insights-svg-wrap">
      <div className="insights-legend">
        <span>
          <i className="legend-dot is-created" /> 계획 ({usePoints ? "pt" : "건"})
        </span>
        <span>
          <i className="legend-dot is-done" /> 완료 ({usePoints ? "pt" : "건"})
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="insights-svg" role="img" aria-label="사이클별 Velocity 차트">
        {[0, 0.5, 1].map((r) => {
          const y = padT + plotH * (1 - r);
          const v = Math.round(maxVal * r);
          return (
            <g key={r}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} className="bd-grid" />
              <text x={padL - 5} y={y + 3} textAnchor="end" className="bd-axis">
                {v}
              </text>
            </g>
          );
        })}
        {data.map((c, i) => {
          const cx = padL + slotW * i + slotW / 2;
          const total = usePoints ? c.total_points : c.total_tasks;
          const done = usePoints ? c.done_points : c.done_tasks;
          const hTotal = (total / maxVal) * plotH;
          const hDone = (done / maxVal) * plotH;
          const shortName = c.name.length > 9 ? `${c.name.slice(0, 8)}…` : c.name;
          return (
            <g key={c.id}>
              <rect
                x={cx - barW / 2}
                y={padT + plotH - hTotal}
                width={barW}
                height={Math.max(0, hTotal)}
                rx={4}
                className="ins-bar-created"
              >
                <title>{`${c.name}: 완료 ${c.done_tasks}/${c.total_tasks}건 (${c.completion_pct}%)`}</title>
              </rect>
              <rect
                x={cx - barW / 2}
                y={padT + plotH - hDone}
                width={barW}
                height={Math.max(0, hDone)}
                rx={4}
                className="ins-bar-done"
              >
                <title>{`${c.name}: 완료 ${done}${usePoints ? "pt" : "건"} (${c.completion_pct}%)`}</title>
              </rect>
              <text x={cx} y={padT + plotH - hTotal - 4} textAnchor="middle" className="ins-bar-val">
                {c.completion_pct}%
              </text>
              <text x={cx} y={H - 8} textAnchor="middle" className="bd-axis">
                {shortName}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** MW-48: 흐름 인사이트 대시보드 (Cycle/Lead Time · 단계별 병목 · Velocity · 담당자 부하) */
export function InsightsSection({ project }: { project: Project }) {
  const [days, setDays] = useState<number>(30);
  const [velocityTab, setVelocityTab] = useState<"weekly" | "cycles">("weekly");
  const [data, setData] = useState<ProjectInsights | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(
    async (showLoader = false) => {
      if (showLoader) setLoading(true);
      try {
        setData(await insightsApi.get(project.id, days));
      } finally {
        if (showLoader) setLoading(false);
      }
    },
    [project.id, days],
  );

  useEffect(() => {
    void reload(true);
  }, [reload]);

  const { refreshing, lastUpdated, refresh } = useAutoRefresh(() => reload(false), {
    intervalMs: 60_000,
    shortcutKey: true,
  });

  if (loading && !data) {
    return <div className="empty">흐름 인사이트를 집계하는 중…</div>;
  }
  if (!data) {
    return <div className="empty">인사이트 데이터를 불러오지 못했습니다.</div>;
  }

  const { summary, stage_bottlenecks, weekly_throughput, cycle_velocity, workload } = data;
  const maxStageHours = Math.max(1, ...stage_bottlenecks.map((b) => b.avg_hours));
  const maxWorkload = Math.max(1, ...workload.map((w) => w.in_progress + w.review_qa + w.todo));

  return (
    <div className="insights-page">
      <div className="insights-toolbar">
        <div>
          <h2 className="insights-title">흐름 인사이트</h2>
          <p className="muted insights-sub">
            최근 {summary.window_days}일 기준 · TaskActivity 이력과 현재 보드 상태에서 실시간 집계
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <div className="segment" role="group" aria-label="집계 기간">
            {WINDOW_OPTIONS.map((opt) => (
              <button key={opt.days} type="button" aria-pressed={days === opt.days} onClick={() => setDays(opt.days)}>
                {opt.label}
              </button>
            ))}
          </div>
          <RefreshButton compact refreshing={refreshing} lastUpdated={lastUpdated} onClick={refresh} shortcut />
        </div>
      </div>

      {/* 4 KPI 카드 */}
      <div className="insights-kpi-grid">
        <div className="card insights-kpi">
          <span className="insights-kpi-label">평균 Cycle Time</span>
          <strong className="insights-kpi-val">{formatDurationHours(summary.avg_cycle_time_hours)}</strong>
          <span className="muted insights-kpi-hint">
            중앙값 {formatDurationHours(summary.median_cycle_time_hours)} · 작업 착수→완료
          </span>
        </div>
        <div className="card insights-kpi">
          <span className="insights-kpi-label">평균 Lead Time</span>
          <strong className="insights-kpi-val">{formatDurationHours(summary.avg_lead_time_hours)}</strong>
          <span className="muted insights-kpi-hint">
            중앙값 {formatDurationHours(summary.median_lead_time_hours)} · 생성→완료
          </span>
        </div>
        <div className="card insights-kpi">
          <span className="insights-kpi-label">기간 내 완료</span>
          <strong className="insights-kpi-val">{summary.completed_in_window}건</strong>
          <span className="muted insights-kpi-hint">
            주간 평균 {summary.throughput_per_week}건 · 전체 {summary.total_tasks}건
          </span>
        </div>
        <div className="card insights-kpi">
          <span className="insights-kpi-label">진행 중 WIP · 병목</span>
          <strong className="insights-kpi-val">{summary.active_wip}건</strong>
          <span className="muted insights-kpi-hint">
            {summary.bottleneck_label ? (
              <>
                최장 체류 <span className="pill tone-wait">{summary.bottleneck_label}</span>
              </>
            ) : (
              "병목 이력 집계 중"
            )}
          </span>
        </div>
      </div>

      {/* 병목 + 처리량/Velocity 차트 */}
      <div className="insights-charts-grid">
        <section className="card insights-card">
          <header className="insights-card-head">
            <h3>단계별 평균 체류 시간 (병목 분석)</h3>
            <span className="muted">현재 진행·대기 구간 포함</span>
          </header>
          <div className="bottleneck-list">
            {stage_bottlenecks.map((b) => {
              const isBottleneck = summary.bottleneck_stage === b.stage;
              const overWip = b.wip_limit != null && b.current_count > b.wip_limit;
              const pct = b.avg_hours > 0 ? Math.max(4, Math.round((b.avg_hours / maxStageHours) * 100)) : 0;
              return (
                <div key={b.stage} className={`bottleneck-row ${isBottleneck ? "is-bottleneck" : ""}`}>
                  <div className="bottleneck-meta">
                    <span className={`pill ${STAGE_TONE[b.stage]}`}>{b.label}</span>
                    {isBottleneck && <span className="pill tone-wait">병목</span>}
                    <span className={`muted mono ${overWip ? "text-err" : ""}`}>
                      현재 {b.current_count}
                      {b.wip_limit != null ? `/${b.wip_limit}` : "건"}
                    </span>
                    <span className="spacer" />
                    <strong className="mono">{b.sample_count > 0 ? formatDurationHours(b.avg_hours) : "—"}</strong>
                    {b.sample_count > 0 && (
                      <span className="muted" style={{ fontSize: 11 }}>
                        (중앙 {formatDurationHours(b.median_hours)} · {b.sample_count}건)
                      </span>
                    )}
                  </div>
                  <div className="bottleneck-track">
                    <div
                      className={`bottleneck-fill ${isBottleneck ? "is-bottleneck" : STAGE_TONE[b.stage]}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card insights-card">
          <header className="insights-card-head">
            <h3>처리량 · Velocity 추이</h3>
            <div className="segment">
              <button type="button" aria-pressed={velocityTab === "weekly"} onClick={() => setVelocityTab("weekly")}>
                주간 처리량
              </button>
              <button type="button" aria-pressed={velocityTab === "cycles"} onClick={() => setVelocityTab("cycles")}>
                사이클 ({cycle_velocity.length})
              </button>
            </div>
          </header>
          {velocityTab === "weekly" ? (
            <WeeklyThroughputChart data={weekly_throughput} />
          ) : (
            <CycleVelocityChart data={cycle_velocity} />
          )}
        </section>
      </div>

      {/* 담당자별 업무 부하 */}
      <section className="card insights-card">
        <header className="insights-card-head">
          <h3>담당자별 업무 부하 (Workload)</h3>
          <div className="insights-legend">
            <span>
              <i className="legend-dot is-run" /> 진행 중
            </span>
            <span>
              <i className="legend-dot is-review" /> 리뷰·QA
            </span>
            <span>
              <i className="legend-dot is-todo" /> 할 일·백로그
            </span>
          </div>
        </header>
        {workload.length === 0 ? (
          <div className="empty">집계할 일감이 없습니다.</div>
        ) : (
          <div className="workload-list">
            {workload.map((w) => {
              const activeTotal = w.in_progress + w.review_qa + w.todo;
              const pRun = (w.in_progress / maxWorkload) * 100;
              const pRev = (w.review_qa / maxWorkload) * 100;
              const pTodo = (w.todo / maxWorkload) * 100;
              return (
                <div key={w.user_id ?? "__unassigned__"} className="workload-row">
                  <div className="workload-user">
                    <Avatar
                      user={
                        w.user_id
                          ? { id: w.user_id, name: w.name, email: w.email, picture: w.picture, created_at: "", updated_at: "", last_login_at: null }
                          : undefined
                      }
                      size={24}
                    />
                    <div className="workload-name">
                      <strong>{w.name}</strong>
                      {w.overdue_count > 0 && <span className="pill tone-err">지연 {w.overdue_count}</span>}
                    </div>
                  </div>
                  <div className="workload-bar-wrap" title={`진행 ${w.in_progress} · 리뷰/QA ${w.review_qa} · 대기 ${w.todo}`}>
                    <div className="workload-bar">
                      {pRun > 0 && <span className="wl-seg is-run" style={{ width: `${pRun}%` }} />}
                      {pRev > 0 && <span className="wl-seg is-review" style={{ width: `${pRev}%` }} />}
                      {pTodo > 0 && <span className="wl-seg is-todo" style={{ width: `${pTodo}%` }} />}
                    </div>
                  </div>
                  <div className="workload-nums mono">
                    <span>활성 {activeTotal}</span>
                    {w.active_points > 0 && <span className="muted">{w.active_points}pt</span>}
                    <span className="pill tone-done">완료 {w.done_in_window}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
