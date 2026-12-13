import { markdownFences } from "./markdownHelpers";
import type { PageLinks, SavedView, TaskRef } from "../types";
import { taskViewParams } from "./taskView";

export const TASK_PRESETS = {
  open: { label: "미완료 일감", filters: { sg: "open", sort: "priority" } },
  mine: { label: "내 미완료 일감", filters: { assignee: "me", sg: "open", sort: "due" } },
  today: { label: "오늘 마감", filters: { due: "today", sort: "priority" } },
  next7: { label: "다가오는 7일", filters: { due: "next7", sort: "due" } },
  overdue: { label: "마감 지남", filters: { due: "overdue", sort: "due" } },
  blocked: { label: "차단된 일감", filters: { blocked: "1", sort: "priority" } },
  review: { label: "리뷰 · QA 대기", filters: { sg: "review_qa", sort: "updated" } },
  watching: { label: "내가 구독 중인 일감", filters: { by: "watching", sort: "updated" } },
} satisfies Record<string, { label: string; filters: Record<string, string> }>;

export type TaskPreset = keyof typeof TASK_PRESETS;
export type TaskBlockSpec = ({ preset: TaskPreset } | { view: string }) & { limit: number };
export const MAX_TASK_ROWS = 30;
export const DEFAULT_TASK_ROWS = 5;

export function taskBlockMarkdown(spec: TaskBlockSpec): string {
  return ["```mw-tasks", JSON.stringify(spec), "```"].join("\n");
}

/** 지원하지 않는 설정을 전체 일감 조회로 해석하지 않는다. */
export function parseTaskBlock(raw: string): TaskBlockSpec | null {
  if (raw.length > 512) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Object.keys(data).some((k) => !["limit", "view", "preset"].includes(k))) return null;
    const limit = data.limit === undefined ? DEFAULT_TASK_ROWS : data.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TASK_ROWS) return null;
    if (typeof data.preset === "string" && !("view" in data) && Object.hasOwn(TASK_PRESETS, data.preset)) {
      return { preset: data.preset as TaskPreset, limit };
    }
    if (typeof data.view === "string" && !("preset" in data) && /^[a-zA-Z0-9_-]{1,128}$/.test(data.view)) {
      return { view: data.view, limit };
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveTaskBlock(spec: TaskBlockSpec, projectId: string, views: SavedView[]) {
  if ("preset" in spec) {
    const { label, filters } = TASK_PRESETS[spec.preset];
    return { label, params: taskViewParams({ layout: "list", filters: { done: "all", ...filters } }) };
  }
  const view = views.find((v) => v.id === spec.view && v.project_id === projectId);
  if (!view) return null;
  return { label: view.name, params: taskViewParams(view) };
}

export function linkedTaskRefs(links: PageLinks) {
  const refs = new Map<string, TaskRef>();
  const mentioned = new Set<string>();
  const incoming = new Set<string>();
  for (const task of links.tasks) {
    refs.set(task.id, task);
    mentioned.add(task.id);
  }
  for (const task of links.incoming_tasks ?? []) {
    refs.set(task.id, task);
    incoming.add(task.id);
  }
  const source = (id: string) => mentioned.has(id) ? incoming.has(id) ? "양방향" : "본문 언급" : "일감에서 참조";
  return { refs: Array.from(refs.values()), source };
}

/** 원문 편집 중 선택한 텍스트는 보존하고 커서가 있는 줄 다음에 독립 블록을 추가한다. */
export function insertTaskBlock(content: string, cursor: number, block: string) {
  const lines = content.split("\n");
  const line = content.slice(0, Math.max(0, cursor)).split("\n").length - 1;
  const fence = markdownFences(lines)[line];
  const count = fence ? (fence.end === null ? fence.start : fence.end + 1) : line + 1;
  const position = lines.slice(0, count).join("\n").length;
  const prefix = content.slice(0, position);
  const suffix = content.slice(position);
  const before = prefix && !prefix.endsWith("\n") ? "\n\n" : prefix ? "\n" : "";
  const after = suffix.startsWith("\n") ? "\n" : "\n\n";
  const inserted = prefix + before + block + after;
  return { content: inserted + suffix, cursor: inserted.length };
}
