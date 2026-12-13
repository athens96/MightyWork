import type { Task } from "../types";

export interface HierarchyRow {
  task: Task;
  parent: string | null;
  depth: number;
  matched: boolean;
  matchedBelow: number;
  children: HierarchyRow[];
  total: number;
  done: number;
}

export function buildTaskHierarchy(tasks: Task[], matching: Task[]) {
  const nodes = new Map<string, HierarchyRow>();
  for (const task of tasks) {
    nodes.set(task.id, {
      task, parent: task.parent_id, depth: 0, matched: false, matchedBelow: 0, children: [], total: 0, done: 0,
    });
  }

  // 한 번의 상향 순회로 누락·순환 연결을 끊고, 하위에서 상위 순서로 집계할 수 있게 정렬한다.
  const seen = new Set<string>();
  const ordered: HierarchyRow[] = [];
  for (const node of nodes.values()) {
    if (seen.has(node.task.id)) continue;
    const chain: HierarchyRow[] = [];
    const visiting = new Set<string>();
    let cursor: HierarchyRow | undefined = node;
    while (cursor && !seen.has(cursor.task.id)) {
      visiting.add(cursor.task.id);
      chain.push(cursor);
      const parent: HierarchyRow | undefined = cursor.parent ? nodes.get(cursor.parent) : undefined;
      if (!parent || parent.task.project_id !== cursor.task.project_id || visiting.has(parent.task.id)) {
        cursor.parent = null;
        break;
      }
      cursor = parent;
    }
    while (chain.length) {
      const current = chain.pop()!;
      const parent = current.parent ? nodes.get(current.parent) : undefined;
      current.depth = parent ? parent.depth + 1 : 0;
      seen.add(current.task.id);
      ordered.push(current);
    }
  }
  // 검색 순서대로 부모 경로를 한 번만 포함한다. 경로 행은 일괄 편집 대상이 아니다.
  const included = new Set<string>();
  const roots: HierarchyRow[] = [];
  for (const match of matching) {
    let row = nodes.get(match.id);
    if (!row) continue;
    row.matched = true;
    while (row && !included.has(row.task.id)) {
      included.add(row.task.id);
      const parent: HierarchyRow | undefined = row.parent ? nodes.get(row.parent) : undefined;
      if (parent) parent.children.push(row);
      else roots.push(row);
      row = parent;
    }
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const node = ordered[i];
    const parent = node.parent ? nodes.get(node.parent) : undefined;
    if (!parent) continue;
    parent.total += node.total + 1;
    parent.done += node.done + Number(node.task.stage === "done");
    parent.matchedBelow += node.matchedBelow + Number(node.matched);
  }
  return { roots, nodes, contextCount: included.size - matching.length };
}

export function flattenTaskHierarchy(tree: ReturnType<typeof buildTaskHierarchy>, collapsed: Set<string>) {
  const rows: HierarchyRow[] = [];
  const stack = tree.roots.slice().reverse();
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    if (collapsed.has(row.task.id)) continue;
    for (let i = row.children.length - 1; i >= 0; i--) stack.push(row.children[i]);
  }
  return rows;
}

export function parentOptions(tasks: Task[], subject: Task) {
  const sameProject = tasks.filter((t) => t.project_id === subject.project_id);
  const children = new Map<string, string[]>();
  for (const t of sameProject) {
    if (!t.parent_id) continue;
    const group = children.get(t.parent_id) ?? [];
    group.push(t.id);
    children.set(t.parent_id, group);
  }
  const excluded = new Set([subject.id]);
  for (const id of excluded) {
    for (const child of children.get(id) ?? []) excluded.add(child);
  }
  return sameProject.filter((t) => !excluded.has(t.id));
}
