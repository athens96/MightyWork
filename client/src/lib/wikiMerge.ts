import type { WikiPage } from "../types";
import { computeLineArrayDiff } from "./wordDiff";

export type WikiDraft = Pick<WikiPage, "title" | "content" | "parent_id" | "aliases" | "page_type" | "status" | "owner_id" | "tags">;

export function toDraft(page: WikiDraft | null): WikiDraft {
  return {
    title: page?.title ?? "",
    content: page?.content ?? "",
    parent_id: page?.parent_id ?? null,
    aliases: page?.aliases ?? [],
    page_type: page?.page_type ?? null,
    status: page?.status ?? null,
    owner_id: page?.owner_id ?? null,
    tags: page?.tags ?? [],
  };
}

const fields = ["title", "parent_id", "aliases", "page_type", "status", "owner_id", "tags"] as const;
type Property = (typeof fields)[number];
type Side = "mine" | "latest";
export type MergeChoice = Side | "both";
export type MergeConflict =
  | { field: "content"; line: number; original: string[]; mine: string[]; latest: string[] }
  | { field: Property; original: WikiDraft[Property]; mine: WikiDraft[Property]; latest: WikiDraft[Property] };

interface MergePlan {
  draft: WikiDraft;
  parts: (string[] | number)[];
  conflicts: MergeConflict[];
}

interface Change {
  side: Side;
  start: number;
  end: number;
  lines: string[];
}

function linesOf(text: string) {
  return text ? text.split(/\r?\n/) : [];
}

function same(a: unknown, b: unknown) {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));
}

export function sameWikiDraft(a: WikiDraft, b: WikiDraft) {
  return a.content === b.content && fields.every((key) => same(a[key], b[key]));
}

/** 변경이 없는 앞뒤를 먼저 잘라 큰 원고에서도 실제 수정 구간만 비교한다. */
function changes(base: string[], next: string[], side: Side): Change[] {
  let start = 0;
  let end = base.length;
  let nextEnd = next.length;
  while (start < end && start < nextEnd && base[start] === next[start]) start++;
  while (end > start && nextEnd > start && base[end - 1] === next[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  if (end === start && nextEnd === start) return [];
  if (end === start || nextEnd === start) {
    return [{ side, start, end, lines: next.slice(start, nextEnd) }];
  }

  const result: Change[] = [];
  let current: Change | null = null;
  let cursor = start;
  for (const row of computeLineArrayDiff(base.slice(start, end), next.slice(start, nextEnd))) {
    if (row.kind === "equal") {
      current = null;
      cursor++;
      continue;
    }
    if (!current) {
      current = { side, start: cursor, end: cursor, lines: [] };
      result.push(current);
    }
    if (row.kind === "del") current.end = ++cursor;
    else current.lines.push(row.text);
  }
  return result;
}

function renderRegion(base: string[], start: number, end: number, edits: Change[], side: Side) {
  const result: string[] = [];
  let cursor = start;
  for (const edit of edits) {
    if (edit.side !== side) continue;
    while (cursor < edit.start) result.push(base[cursor++]);
    for (const line of edit.lines) result.push(line);
    cursor = edit.end;
  }
  while (cursor < end) result.push(base[cursor++]);
  return result;
}

export function planWikiMerge(base: WikiDraft | null, mine: WikiDraft, latest: WikiDraft): MergePlan {
  const draft = { ...mine };
  const conflicts: MergeConflict[] = [];
  const parts: MergePlan["parts"] = [];
  const plan = { draft, conflicts, parts };
  for (const field of fields) {
    if (same(mine[field], latest[field]) || (base && same(latest[field], base[field]))) continue;
    if (base && same(mine[field], base[field])) {
      Object.assign(draft, { [field]: latest[field] });
    } else {
      conflicts.push({ field, original: base?.[field] ?? null, mine: mine[field], latest: latest[field] });
    }
  }

  const local = linesOf(mine.content);
  const remote = linesOf(latest.content);
  if (same(local, remote)) {
    parts.push(local);
    return plan;
  }
  if (!base) {
    parts.push(conflicts.length);
    conflicts.push({ field: "content", line: 1, original: [], mine: local, latest: remote });
    return plan;
  }
  const original = linesOf(base.content);
  const edits = [...changes(original, local, "mine"), ...changes(original, remote, "latest")]
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let cursor = 0;
  let i = 0;
  while (i < edits.length) {
    const first = edits[i++];
    const { start } = first;
    let { end } = first;
    const group = [first];
    // 인접한 줄은 독립적이다. 동일 위치에 삽입된 두 변경과 겹치는 구간만 묶는다.
    while (i < edits.length && (edits[i].start < end || (start === end && edits[i].start === start && edits[i].end === start))) {
      end = Math.max(end, edits[i].end);
      group.push(edits[i++]);
    }
    if (start > cursor) parts.push(original.slice(cursor, start));
    if (group.length === 1) {
      parts.push(first.lines);
    } else {
      const a = renderRegion(original, start, end, group, "mine");
      const b = renderRegion(original, start, end, group, "latest");
      if (same(a, b)) parts.push(a);
      else {
        parts.push(conflicts.length);
        conflicts.push({ field: "content", line: start + 1, original: original.slice(start, end), mine: a, latest: b });
      }
    }
    cursor = end;
  }
  if (cursor < original.length) parts.push(original.slice(cursor));
  return plan;
}

export function resolveWikiMerge(plan: MergePlan, choices: Partial<Record<number, MergeChoice>>): WikiDraft | null {
  const draft = { ...plan.draft };
  const regions: string[][] = [];
  for (const [i, conflict] of plan.conflicts.entries()) {
    const choice = choices[i];
    if (!choice) return null;
    if (conflict.field === "content") {
      regions[i] = choice === "both" ? conflict.mine.concat(conflict.latest) : conflict[choice];
    } else {
      if (choice === "both") return null;
      Object.assign(draft, { [conflict.field]: conflict[choice] });
    }
  }
  draft.content = plan.parts.flatMap((part) => typeof part === "number" ? regions[part] : part).join("\n");
  return draft;
}
