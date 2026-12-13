import type { PipelineStageInfo, Task, TaskBulkRequest, TaskUpdate } from "../types";
import { PRIORITY_LABEL } from "../features/tasks/tones";

export interface UndoEntry {
  id: number;
  message: string;
  undo: () => Promise<void>;
}

/**
 * 일감 변경 전 스냅샷과 변경 패치(body)로부터 원상복구용 역패치를 생성한다.
 * 실제로 변경된 필드만 포함한다.
 */
export function buildInverseTaskPatch(prev: Task, body: TaskUpdate): TaskUpdate | null {
  const inverse: TaskUpdate = {};
  let changed = false;

  if (body.stage !== undefined && body.stage !== prev.stage) {
    inverse.stage = prev.stage;
    changed = true;
  }
  if (body.priority !== undefined && body.priority !== prev.priority) {
    inverse.priority = prev.priority;
    changed = true;
  }
  if (body.assignee_id !== undefined && body.assignee_id !== prev.assignee_id) {
    inverse.assignee_id = prev.assignee_id;
    changed = true;
  }
  if (body.parent_id !== undefined && body.parent_id !== prev.parent_id) {
    inverse.parent_id = prev.parent_id;
    changed = true;
  }
  if (body.version !== undefined && body.version !== prev.version) {
    inverse.version = prev.version;
    changed = true;
  }
  if (body.start_date !== undefined && body.start_date !== prev.start_date) {
    inverse.start_date = prev.start_date;
    changed = true;
  }
  if (body.due_date !== undefined && body.due_date !== prev.due_date) {
    inverse.due_date = prev.due_date;
    changed = true;
  }
  if (body.cycle_id !== undefined && body.cycle_id !== prev.cycle_id) {
    inverse.cycle_id = prev.cycle_id;
    changed = true;
  }
  if (body.milestone_id !== undefined && body.milestone_id !== prev.milestone_id) {
    inverse.milestone_id = prev.milestone_id;
    changed = true;
  }
  if (body.tags !== undefined && JSON.stringify(body.tags) !== JSON.stringify(prev.tags)) {
    inverse.tags = [...prev.tags];
    changed = true;
  }
  if (body.title !== undefined && body.title !== prev.title) {
    inverse.title = prev.title;
    changed = true;
  }

  return changed ? inverse : null;
}

/** 서버가 응답한 실제 값과 요청한 필드의 교집합만 되돌린다. */
export function bulkInverse(before: Task, after: Task, patch: Omit<TaskBulkRequest, "task_ids">) {
  const changed: TaskUpdate = {};
  for (const key of ["stage", "priority", "assignee_id", "cycle_id", "milestone_id", "version", "due_date"] as const) {
    if (patch[key] !== undefined) Object.assign(changed, { [key]: after[key] });
  }
  if (patch.add_tags || patch.remove_tags) changed.tags = after.tags;
  return buildInverseTaskPatch(before, changed);
}

export function canUndoTask(after: Task, current: Task | undefined, inverse: TaskUpdate) {
  if (!current || after.project_id !== current.project_id || after.id !== current.id) return false;
  return (Object.keys(inverse) as (keyof TaskUpdate)[]).every((key) =>
    JSON.stringify(after[key]) === JSON.stringify(current[key]));
}

/** 사용자에게 보여줄 간결한 한국어 실행 취소 토스트 문구를 생성한다. */
export function describeTaskPatch(
  taskKey: string,
  body: TaskUpdate,
  opts: { stages?: PipelineStageInfo[]; assigneeName?: string | null } = {},
): string {
  if (body.stage !== undefined) {
    const label = opts.stages?.find((s) => s.key === body.stage)?.label ?? body.stage;
    return `${taskKey} → '${label}' 단계로 이동했습니다`;
  }
  if (body.priority !== undefined) {
    return `${taskKey} 우선순위를 '${PRIORITY_LABEL[body.priority]}'(으)로 변경했습니다`;
  }
  if (body.assignee_id !== undefined) {
    return body.assignee_id
      ? `${taskKey} 담당자를 '${opts.assigneeName || "지정됨"}'(으)로 변경했습니다`
      : `${taskKey} 담당자 지정을 해제했습니다`;
  }
  if (body.parent_id !== undefined) {
    return body.parent_id ? `${taskKey}의 상위 일감을 변경했습니다` : `${taskKey}을 최상위로 옮겼습니다`;
  }
  if (body.version !== undefined) {
    return body.version ? `${taskKey} 버전을 '${body.version}'(으)로 지정했습니다` : `${taskKey} 버전을 해제했습니다`;
  }
  if (body.due_date !== undefined || body.start_date !== undefined) {
    if (body.due_date === null) return `${taskKey} 마감일을 해제했습니다`;
    if (body.due_date) return `${taskKey} 마감일을 ${body.due_date}(으)로 변경했습니다`;
    return `${taskKey} 일정을 변경했습니다`;
  }
  if (body.tags !== undefined) {
    return `${taskKey} 레이블을 업데이트했습니다`;
  }
  return `${taskKey}을(를) 수정했습니다`;
}

/** 오늘 기준으로 N일 뒤 YYYY-MM-DD 문자열 반환 (로컬 날짜 기준) */
export function offsetLocalYmd(days: number, base = new Date()): string {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 다음 주 월요일 YYYY-MM-DD 반환 */
export function nextMondayYmd(base = new Date()): string {
  const dow = base.getDay(); // 0=일..6=토
  const delta = dow === 0 ? 1 : 8 - dow;
  return offsetLocalYmd(delta, base);
}
