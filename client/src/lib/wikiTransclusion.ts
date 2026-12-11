import { slugifyHeading, stripInlineMarkdown } from "./markdownHelpers";

export type MarkdownSegment =
  | { kind: "markdown"; content: string }
  | { kind: "embed"; target: string; heading: string | null; raw: string };

const EMBED_LINE_RE = /^\s*!\[\[([^\[\]|#\n]+?)(?:#([^\[\]|\n]+?))?(?:\|[^\[\]\n]*)?\]\]\s*$/;

function normHeading(s: string): string {
  return stripInlineMarkdown(s).replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

/**
 * 마크다운 본문에서 특정 헤딩 섹션(`# 헤딩` ~ 다음 동급/상위 헤딩 직전)을 추출한다.
 * 코드 펜스 내부의 `#` 은 무시한다.
 */
export function extractMarkdownSection(markdown: string, headingQuery: string): string | null {
  const targetNorm = normHeading(headingQuery);
  const targetSlug = slugifyHeading(headingQuery.trim(), new Map());
  if (!targetNorm) return null;

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let fenceChar: string | null = null;
  let startIdx = -1;
  let startLevel = 0;
  let endIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const ch = fence[1][0];
      if (!fenceChar) fenceChar = ch;
      else if (fenceChar === ch) fenceChar = null;
      continue;
    }
    if (fenceChar) continue;

    const hm = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!hm) continue;
    const level = hm[1].length;
    const text = hm[2];

    if (startIdx === -1) {
      const textNorm = normHeading(text);
      const textSlug = slugifyHeading(stripInlineMarkdown(text), new Map());
      if (textNorm === targetNorm || textSlug === targetSlug) {
        startIdx = i;
        startLevel = level;
      }
    } else if (level <= startLevel) {
      endIdx = i;
      break;
    }
  }

  if (startIdx === -1) return null;
  return lines.slice(startIdx, endIdx).join("\n").trim();
}

/**
 * 마크다운 문서를 일반 본문 세그먼트와 단독 `![[문서]]` / `![[문서#섹션]]` 임베드 블록으로 분할한다.
 * 코드 펜스 내부는 건드리지 않는다.
 */
export function splitWikiEmbedBlocks(markdown: string): MarkdownSegment[] {
  if (!markdown || !markdown.includes("![[")) {
    return [{ kind: "markdown", content: markdown }];
  }

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: MarkdownSegment[] = [];
  let buf: string[] = [];
  let fenceChar: string | null = null;

  const flush = () => {
    if (buf.length > 0) {
      out.push({ kind: "markdown", content: buf.join("\n") });
      buf = [];
    }
  };

  for (const line of lines) {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const ch = fence[1][0];
      if (!fenceChar) fenceChar = ch;
      else if (fenceChar === ch) fenceChar = null;
      buf.push(line);
      continue;
    }
    if (!fenceChar) {
      const m = EMBED_LINE_RE.exec(line);
      if (m) {
        flush();
        out.push({
          kind: "embed",
          target: m[1].trim(),
          heading: m[2]?.trim() || null,
          raw: line.trim(),
        });
        continue;
      }
    }
    buf.push(line);
  }
  flush();
  return out;
}
