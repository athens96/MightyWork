export interface HeadingItem {
  level: 1 | 2 | 3;
  text: string;
  id: string;
}

export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

export interface CalloutMeta {
  kind: CalloutKind;
  label: string;
  tone: string;
}

export const CALLOUT_META: Record<CalloutKind, CalloutMeta> = {
  note: { kind: "note", label: "참고", tone: "tone-run" },
  tip: { kind: "tip", label: "팁", tone: "tone-done" },
  important: { kind: "important", label: "중요", tone: "tone-agent" },
  warning: { kind: "warning", label: "주의", tone: "tone-wait" },
  caution: { kind: "caution", label: "경고", tone: "tone-err" },
};

const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\n]*))?(?:\n([\s\S]*))?$/i;
const TOGGLE_RE = /^\[!TOGGLE(\+)?\](?:[ \t]+([^\n]*))?(?:\n([\s\S]*))?$/i;

/** 콜아웃 마커([!NOTE] 등) 파싱 */
export function parseCalloutHeader(text: string): { meta: CalloutMeta; customTitle: string; rest: string } | null {
  const m = CALLOUT_RE.exec(text.trimStart());
  if (!m) return null;
  const kind = m[1].toLowerCase() as CalloutKind;
  return {
    meta: CALLOUT_META[kind],
    customTitle: (m[2] ?? "").trim(),
    rest: m[3] ?? "",
  };
}

/** 접이식 토글 블록([!TOGGLE] / [!TOGGLE+]) 파싱 */
export function parseToggleHeader(text: string): { title: string; open: boolean; rest: string } | null {
  const m = TOGGLE_RE.exec(text.trimStart());
  if (!m) return null;
  return {
    open: m[1] === "+",
    title: (m[2] ?? "").trim() || "세부 내용 보기",
    rest: m[3] ?? "",
  };
}

/** 마크다운 인라인 문법 제거 후 순수 헤딩 텍스트 추출 */
export function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+#+\s*$/, "")
    .trim();
}

/** 한국어·영문·숫자를 보존하는 안정적인 헤딩 앵커 슬러그 생성 */
export function slugifyHeading(text: string, seen: Map<string, number>): string {
  const base =
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-") || "section";
  let number = (seen.get(base) ?? 0) + 1;
  let id = number === 1 ? base : `${base}-${number}`;
  while (seen.has(id)) id = `${base}-${++number}`;
  seen.set(base, number);
  seen.set(id, seen.get(id) ?? 1);
  return `h-${id}`;
}

interface MarkdownFence {
  start: number;
  end: number | null;
  marker: string;
}

/** 펜스 양 끝을 포함한 각 행의 소속 블록. 더 짧은 구분자는 코드 예제로 남겨 둔다. */
export function markdownFences(lines: string[]): (MarkdownFence | undefined)[] {
  let active: MarkdownFence | undefined;
  return lines.map((line, i) => {
    const match = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) return active;
    const [, marker, tail] = match;
    if (!active) {
      if (marker[0] === "`" && tail.includes("`")) return undefined;
      active = { start: i, end: null, marker };
      return active;
    }
    const block = active;
    if (marker.startsWith(block.marker) && !tail.trim()) {
      block.end = i;
      active = undefined;
    }
    return block;
  });
}

/** 코드 펜스를 제외하고 H1~H3 헤딩 목록을 추출해 자동 목차(TOC) 데이터 생성 */
export function extractHeadings(markdown: string): HeadingItem[] {
  return [...headingsByLine(markdown).values()];
}

/** 문서에서 한 번만 번호를 부여한다. React 렌더 횟수와 독립적인 1부터 시작하는 원문 줄 번호다. */
export function headingsByLine(markdown: string, seen = new Map<string, number>()) {
  const lines = markdown.split(/\r?\n/);
  const out = new Map<number, HeadingItem>();
  const fences = markdownFences(lines);
  for (const [index, line] of lines.entries()) {
    if (fences[index]) continue;
    const hm = /^ {0,3}(#{1,3})\s+(.+)$/.exec(line);
    if (!hm) continue;
    const level = hm[1].length as 1 | 2 | 3;
    const text = stripInlineMarkdown(hm[2]);
    if (!text) continue;
    out.set(index + 1, { level, text, id: slugifyHeading(text, seen) });
  }
  return out;
}

export function headingFromHash(hash: string) {
  try {
    return decodeURIComponent(hash.replace(/^#/, ""));
  } catch {
    return "";
  }
}

export type MarkdownFormatAction =
  | "h2"
  | "bold"
  | "italic"
  | "code"
  | "codeblock"
  | "checklist"
  | "table"
  | "callout"
  | "toggle"
  | "mermaid"
  | "link"
  | "hr";

/** 마크다운 에디터 선택 영역에 서식을 적용하고 새 커서 범위를 반환 */
export function applyMarkdownFormat(
  value: string,
  start: number,
  end: number,
  action: MarkdownFormatAction,
): { next: string; selStart: number; selEnd: number } {
  const before = value.slice(0, start);
  const selected = value.slice(start, end);
  const after = value.slice(end);
  const needLeadingNl = before.length > 0 && !before.endsWith("\n") ? "\n" : "";

  const wrap = (prefix: string, suffix: string, placeholder: string) => {
    const inner = selected || placeholder;
    const next = before + prefix + inner + suffix + after;
    const s = before.length + prefix.length;
    return { next, selStart: s, selEnd: s + inner.length };
  };

  switch (action) {
    case "bold":
      return wrap("**", "**", "굵게");
    case "italic":
      return wrap("*", "*", "기울임");
    case "code":
      return wrap("`", "`", "code");
    case "link":
      return wrap("[", "](https://)", selected ? selected : "링크 텍스트");
    case "h2": {
      const inner = selected || "소제목";
      const prefix = `${needLeadingNl}## `;
      const next = before + prefix + inner + after;
      const s = before.length + prefix.length;
      return { next, selStart: s, selEnd: s + inner.length };
    }
    case "checklist": {
      const lines = (selected || "할 일 항목").split("\n").map((l) => (l.startsWith("- [ ] ") ? l : `- [ ] ${l}`));
      const block = `${needLeadingNl}${lines.join("\n")}`;
      const next = before + block + after;
      const s = before.length + needLeadingNl.length + 6;
      return { next, selStart: s, selEnd: before.length + block.length };
    }
    case "codeblock": {
      const inner = selected || "// 코드 입력";
      const prefix = `${needLeadingNl}\`\`\`\n`;
      const suffix = "\n```";
      const next = before + prefix + inner + suffix + after;
      const s = before.length + prefix.length;
      return { next, selStart: s, selEnd: s + inner.length };
    }
    case "callout": {
      const inner = selected || "중요한 참고 내용을 입력하세요.";
      const prefix = `${needLeadingNl}> [!NOTE]\n> `;
      const body = inner.split("\n").join("\n> ");
      const next = before + prefix + body + after;
      const s = before.length + prefix.length;
      return { next, selStart: s, selEnd: s + body.length };
    }
    case "toggle": {
      const inner = selected || "세부 내용을 입력하세요.";
      const prefix = `${needLeadingNl}> [!TOGGLE] 자세히 보기\n> `;
      const body = inner.split("\n").join("\n> ");
      const next = before + prefix + body + after;
      const s = before.length + prefix.length;
      return { next, selStart: s, selEnd: s + body.length };
    }
    case "mermaid": {
      const inner = selected || "flowchart LR\n  A[요청] --> B[처리] --> C[완료]";
      const prefix = `${needLeadingNl}\`\`\`mermaid\n`;
      const suffix = "\n```";
      const next = before + prefix + inner + suffix + after;
      const s = before.length + prefix.length;
      return { next, selStart: s, selEnd: s + inner.length };
    }
    case "table": {
      const tpl = `${needLeadingNl}| 항목 | 설명 | 비고 |\n| --- | --- | --- |\n| 내용 | 설명 | - |\n`;
      const next = before + tpl + after;
      const pos = before.length + tpl.length;
      return { next, selStart: pos, selEnd: pos };
    }
    case "hr": {
      const tpl = `${needLeadingNl}\n---\n\n`;
      const next = before + tpl + after;
      const pos = before.length + tpl.length;
      return { next, selStart: pos, selEnd: pos };
    }
  }
}
