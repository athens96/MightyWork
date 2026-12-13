import { CalendarIcon, ClockIcon, LinkIcon } from "../../components/icons";
import { type StageGroupKey } from "../../lib/taskGrouping";
import type { selectTaskView, TaskView } from "../../lib/taskView";
import type { PipelineStageInfo } from "../../types";
import "./taskViews.css";

type OverviewProps = Pick<ReturnType<typeof selectTaskView>, "stageCounts" | "attention"> & {
  stages: PipelineStageInfo[];
  view: TaskView;
  onFilter: (key: string, value: string) => void;
};

export function stageFilterLabel(key: StageGroupKey, stages: PipelineStageInfo[]) {
  const label = (stage: string) => stages.find((s) => s.key === stage)?.label;
  if (key === "open") return "미완료";
  if (key === "review_qa") return [label("review") ?? "리뷰", label("qa") ?? "QA"].join(" · ");
  if (key === "todo_backlog") return "대기 중";
  return label(key) ?? (key === "in_progress" ? "진행 중" : key === "done" ? "완료" : key);
}

export function TaskOverview({ stages, stageCounts, attention, view, onFilter }: OverviewProps) {
  const groups = [
    { key: "todo_backlog", count: stageCounts.todo + stageCounts.backlog, tone: "var(--stop)" },
    { key: "in_progress", count: stageCounts.in_progress, tone: "var(--run)" },
    { key: "review_qa", count: stageCounts.review + stageCounts.qa, tone: "var(--agent)" },
    { key: "done", count: stageCounts.done, tone: "var(--done)" },
  ] as const;
  const total = groups.reduce((sum, g) => sum + g.count, 0);
  const alerts = [
    { key: "due", value: "today", label: "오늘 마감", count: attention.today, active: view.dueFilter === "today", Icon: CalendarIcon },
    { key: "due", value: "overdue", label: "마감 지남", count: attention.overdue, active: view.dueFilter === "overdue", Icon: ClockIcon },
    { key: "blocked", value: "1", label: "차단됨", count: attention.blocked, active: view.blocked, Icon: LinkIcon },
  ];
  return (
    <section className="task-overview" aria-label="일감 현황 빠른 필터">
      <div className="task-overview-stages">
        {groups.map(({ key, count, tone }) => {
          const active = view.stageGroup === key;
          const label = stageFilterLabel(key, stages);
          return (
            <button
              type="button"
              key={key}
              aria-pressed={active}
              onClick={() => onFilter("sg", active ? "" : key)}
              title={active ? "단계 필터 해제" : key === "todo_backlog" ? "백로그와 할 일만 보기" : `${label} 일감만 보기`}
            >
              <span>{label}</span><strong>{count}</strong>
              <span className="overview-track" aria-hidden="true">
                <i style={{ width: `${total ? (count / total) * 100 : 0}%`, backgroundColor: tone }} />
              </span>
            </button>
          );
        })}
      </div>
      <div className="task-overview-alerts">
        {alerts.map(({ key, value, label, count, active, Icon }) => (
          <button
            type="button"
            key={label}
            className={count > 0 ? `has-${key === "due" ? value : key}` : undefined}
            aria-pressed={active}
            onClick={() => onFilter(key, active ? "" : value)}
            title={active ? `${label} 필터 해제` : `${label} · 미완료 일감만 보기`}
          >
            <Icon size={15} /><span>{label}</span><strong>{count}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}
