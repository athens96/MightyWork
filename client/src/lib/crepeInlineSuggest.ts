import type { PipelineStage, Task, WikiPageSummary } from "../types";

export interface CrepeSuggestTrigger {
  kind: "wiki" | "task";
  query: string;
  /** 커서 앞 텍스트에서 교체해야 할 트리거 문자열 길이 (예: "[[설계" → 4, "MW-1" → 4) */
  triggerLen: number;
  rawText: string;
}

export interface CrepeSuggestItem {
  id: string;
  kind: "wiki" | "task";
  key?: string;
  label: string;
  meta?: string;
  stage?: PipelineStage;
  insertText: string;
}

export type CrepeCalloutTone = "note" | "tip" | "important" | "warning" | "caution" | "toggle";

const CALLOUT_HEADER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|TOGGLE\+?)\]/i;
const WIKI_TRIGGER_RE = /\[\[([^\[\]\n]{0,60})$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 현재 블록 내 커서 앞 텍스트에서 `[[...` 또는 `<PROJECT_KEY>-...` 인라인 자동완성 트리거를 감지한다.
 */
export function detectCrepeTrigger(textBeforeCursor: string, projectKey: string): CrepeSuggestTrigger | null {
  if (!textBeforeCursor) return null;

  const wm = WIKI_TRIGGER_RE.exec(textBeforeCursor);
  if (wm) {
    return {
      kind: "wiki",
      query: wm[1],
      triggerLen: wm[0].length,
      rawText: wm[0],
    };
  }

  if (projectKey) {
    const taskRe = new RegExp(`(?:^|[\\s(「『'"])(${escapeRe(projectKey)}-([^\\s\\[\\](){},.;:!?]{0,24}))$`, "i");
    const tm = taskRe.exec(textBeforeCursor);
    if (tm) {
      return {
        kind: "task",
        query: tm[2],
        triggerLen: tm[1].length,
        rawText: tm[1],
      };
    }
  }

  return null;
}

/**
 * 감지된 트리거에 맞는 위키 페이지 또는 일감 후보 목록을 점수 순으로 정렬해 반환한다.
 * 사용자가 이미 완전한 일감 키(예: `MW-42`) 입력을 마쳤고 유일 후보와 같다면 팝오버를 띄우지 않는다.
 */
export function filterCrepeSuggestions(
  trigger: CrepeSuggestTrigger,
  pages: Pick<WikiPageSummary, "id" | "title" | "aliases">[],
  tasks: Pick<Task, "id" | "number" | "title" | "stage">[],
  projectKey: string,
  excludePageId?: string,
  limit = 8,
): CrepeSuggestItem[] {
  const q = trigger.query.trim().toLowerCase();

  if (trigger.kind === "wiki") {
    const scored: { score: number; item: CrepeSuggestItem }[] = [];
    for (const p of pages) {
      if (p.id === excludePageId) continue;
      const titleLow = p.title.toLowerCase();
      const aliases = p.aliases ?? [];
      let score = 0;
      if (!q) {
        score = 1;
      } else if (titleLow.startsWith(q)) {
        score = 100;
      } else if (titleLow.includes(q)) {
        score = 60;
      } else if (aliases.some((a) => a.toLowerCase().includes(q))) {
        score = 40;
      } else {
        continue;
      }
      scored.push({
        score,
        item: {
          id: p.id,
          kind: "wiki",
          label: p.title,
          meta: aliases.length > 0 ? aliases.slice(0, 2).join(", ") : undefined,
          insertText: `[[${p.title}]]`,
        },
      });
    }
    scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
    return scored.slice(0, limit).map((x) => x.item);
  }

  const scored: { score: number; num: number; item: CrepeSuggestItem }[] = [];
  for (const t of tasks) {
    const key = `${projectKey}-${t.number}`;
    const numStr = String(t.number);
    const titleLow = t.title.toLowerCase();
    let score = 0;
    if (!q) {
      score = 1;
    } else if (numStr === q) {
      score = 120;
    } else if (numStr.startsWith(q)) {
      score = 90;
    } else if (titleLow.startsWith(q)) {
      score = 70;
    } else if (titleLow.includes(q)) {
      score = 45;
    } else {
      continue;
    }
    scored.push({
      score,
      num: t.number,
      item: {
        id: t.id,
        kind: "task",
        key,
        label: t.title,
        stage: t.stage,
        insertText: key,
      },
    });
  }
  scored.sort((a, b) => b.score - a.score || b.num - a.num);
  const items = scored.slice(0, limit).map((x) => x.item);

  // 이미 `MW-42` 입력이 완료됐고 유일 일치 후보라면 Enter 줄바꿈을 방해하지 않도록 자동 숨김
  if (items.length === 1 && items[0].insertText.toLowerCase() === trigger.rawText.toLowerCase()) {
    return [];
  }
  return items;
}

/** 인용구 첫 줄에서 `[!NOTE]` / `[!TOGGLE]` 등 콜아웃 헤더 종류와 길이를 판별한다. */
export function matchCrepeCalloutHeader(firstLineText: string): { kind: CrepeCalloutTone; markerLen: number } | null {
  const m = CALLOUT_HEADER_RE.exec(firstLineText);
  if (!m) return null;
  const raw = m[1].toLowerCase();
  const kind: CrepeCalloutTone = raw.startsWith("toggle") ? "toggle" : (raw as CrepeCalloutTone);
  return { kind, markerLen: m[0].length };
}

/** 텍스트 노드 내 `[[...]]` 위키 링크 및 `<KEY>-12` 일감 참조 범위를 찾는다. */
export function findInlineReferenceSpans(
  text: string,
  projectKey: string,
): { from: number; to: number; kind: "wiki" | "task" }[] {
  if (!text) return [];
  const taskPart = projectKey ? `|(?<![A-Za-z0-9_-])${escapeRe(projectKey)}-(\\d+)(?![A-Za-z0-9_])` : "";
  const re = new RegExp(`\\[\\[[^\\[\\]\\n]+?\\]\\]${taskPart}`, "g");
  const out: { from: number; to: number; kind: "wiki" | "task" }[] = [];
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    out.push({
      from: start,
      to: start + m[0].length,
      kind: m[0].startsWith("[[") ? "wiki" : "task",
    });
  }
  return out;
}
