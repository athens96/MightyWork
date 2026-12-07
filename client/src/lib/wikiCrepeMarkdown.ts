/**
 * Milkdown Crepe (ProseMirror + remark-stringify) 직렬화 결과를 MightyWork 위키 마크다운으로 정규화한다.
 *
 * remark-stringify 는 일반 텍스트 안의 `[` `]` 를 `\[` `\]` 로 이스케이프하므로,
 * 코드 블록(``` / ~~~)과 인라인 코드(`...`) 바깥의 MightyWork 전용 문법만 안전하게 복원한다:
 * - 위키 링크: `\[\[페이지 제목\]\]`, `\[\[페이지\|표시 텍스트\]\]` → `[[페이지 제목]]`, `[[페이지|표시 텍스트]]`
 * - 콜아웃/토글 헤더: `> \[!NOTE\]`, `> \[!TOGGLE 제목\]` → `> [!NOTE]`, `> [!TOGGLE 제목]`
 */

const CALLOUT_KINDS = "NOTE|TIP|IMPORTANT|WARNING|CAUTION|TOGGLE\\+?";
const ESCAPED_CALLOUT_LINE_RE = new RegExp(
  `^((?:>\\s*)+)\\\\\\[!(${CALLOUT_KINDS})(?:\\s+((?:[^\\\\\\r\\n\\]]|\\\\(?!\\]))*?))?\\\\?\\](.*)$`,
  "i",
);

/** 인라인 코드(`...`) 구간을 건드리지 않고 일반 텍스트 세그먼트에만 변환 함수를 적용한다. */
function transformOutsideInlineCode(line: string, fn: (segment: string) => string): string {
  let out = "";
  let i = 0;
  let plainStart = 0;
  const n = line.length;

  while (i < n) {
    if (line[i] === "`") {
      // 여는 백틱 연속 개수
      let ticks = 0;
      while (i + ticks < n && line[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      const closeIdx = line.indexOf(delim, i + ticks);
      if (closeIdx !== -1) {
        if (i > plainStart) out += fn(line.slice(plainStart, i));
        out += line.slice(i, closeIdx + ticks);
        i = closeIdx + ticks;
        plainStart = i;
        continue;
      }
      i += ticks;
      continue;
    }
    i++;
  }

  if (plainStart < n) out += fn(line.slice(plainStart));
  return out;
}

function unescapeWikiLinksInSegment(segment: string): string {
  // remark-stringify 는 보통 여는 괄호만 이스케이프(\[\[...]])하거나 양쪽 모두(\[\[...\]\]) 이스케이프한다.
  return segment.replace(/\\\[\\?\[((?:[^\\\r\n[\]]|\\(?!\]))+?)\\?\]\\?\]/g, (_match, inner: string) => {
    const cleaned = inner.replace(/\\\|/g, "|");
    return `[[${cleaned}]]`;
  });
}

function unescapeCalloutHeaderLine(line: string): string {
  // 예: "> \[!NOTE]", "> \[!NOTE\]", "> \[!TOGGLE 상세 내용]", "> \[!NOTE] 커스텀 제목"
  const m = ESCAPED_CALLOUT_LINE_RE.exec(line);
  if (!m) return line;
  const [, prefix, kind, inside, tail = ""] = m;
  const cleanedInside = inside ? ` ${inside.replace(/\\([[\]|*_])/g, "$1")}` : "";
  return `${prefix}[!${kind.toUpperCase()}${cleanedInside}]${tail}`;
}

export function normalizeCrepeMarkdown(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  const out = lines.map((line) => {
    const trimmed = line.replace(/^(?:>\s*)*/, "").trimStart();
    if (!fenceChar) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed);
      if (open) {
        fenceChar = open[1][0] as "`" | "~";
        fenceLen = open[1].length;
        return line;
      }
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        fenceChar = null;
        fenceLen = 0;
      }
      return line;
    }

    const withCallout = unescapeCalloutHeaderLine(line);
    return transformOutsideInlineCode(withCallout, unescapeWikiLinksInSegment);
  });

  // ProseMirror 가 빈 문서를 직렬화할 때 남기는 공백/줄바꿈 정리
  return out.join("\n").replace(/\n+$/, (m) => (normalized.endsWith("\n") && out.some((l) => l.trim() !== "") ? "\n" : m.length > 0 && out.every((l) => l.trim() === "") ? "" : m));
}
