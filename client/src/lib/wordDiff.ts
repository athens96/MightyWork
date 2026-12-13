import type { DiffLine } from "../types";

export interface WordToken {
  kind: "equal" | "add" | "del";
  text: string;
}

export interface RenderedDiffRow {
  kind: "equal" | "add" | "del";
  text: string;
  words?: WordToken[];
}

/** 두 텍스트 간 줄 단위 LCS Diff 계산 (임의의 두 버전 vA ↔ vB 비교용) */
export function computeLineDiff(fromText: string, toText: string): DiffLine[] {
  const a = fromText ? fromText.replace(/\r\n/g, "\n").split("\n") : [];
  const b = toText ? toText.replace(/\r\n/g, "\n").split("\n") : [];
  return computeLineArrayDiff(a, b);
}

export function computeLineArrayDiff(a: string[], b: string[]): DiffLine[] {
  const m = a.length;
  const n = b.length;

  // 매우 큰 문서는 단순 선형 폴백으로 메모리 폭증 방지
  if (m * n > 250_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: "del", text })),
      ...b.map((text): DiffLine => ({ kind: "add", text })),
    ];
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "equal", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i] });
      i++;
    } else {
      out.push({ kind: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++] });
  while (j < n) out.push({ kind: "add", text: b[j++] });
  return out;
}

function tokenizeWords(line: string): string[] {
  return line.match(/(\s+|[^\s.,:;!?()[\]{}<>"'`]+|.)/g) ?? [];
}

/** 삭제 줄과 추가 줄 쌍의 단어 단위(inline) Diff 토큰을 계산한다. */
export function computeWordDiff(oldLine: string, newLine: string): { delWords: WordToken[]; addWords: WordToken[] } {
  const a = tokenizeWords(oldLine);
  const b = tokenizeWords(newLine);
  const m = a.length;
  const n = b.length;
  if (m * n > 25_000) {
    return {
      delWords: [{ kind: "del", text: oldLine }],
      addWords: [{ kind: "add", text: newLine }],
    };
  }

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const delWords: WordToken[] = [];
  const addWords: WordToken[] = [];
  const push = (arr: WordToken[], kind: WordToken["kind"], text: string) => {
    const last = arr[arr.length - 1];
    if (last && last.kind === kind) last.text += text;
    else arr.push({ kind, text });
  };

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push(delWords, "equal", a[i]);
      push(addWords, "equal", b[j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push(delWords, "del", a[i++]);
    } else {
      push(addWords, "add", b[j++]);
    }
  }
  while (i < m) push(delWords, "del", a[i++]);
  while (j < n) push(addWords, "add", b[j++]);
  return { delWords, addWords };
}

/** 인접한 del/add 묶음을 짝지어 단어 단위 하이라이트를 부여한다. */
export function annotateWordDiff(lines: DiffLine[]): RenderedDiffRow[] {
  const out: RenderedDiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== "del") {
      out.push(lines[i]);
      i++;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i].kind === "del") i++;
    const addStart = i;
    while (i < lines.length && lines[i].kind === "add") i++;
    const dels = lines.slice(delStart, addStart);
    const adds = lines.slice(addStart, i);
    const pairs = Math.min(dels.length, adds.length);

    const delRows: RenderedDiffRow[] = [];
    const addRows: RenderedDiffRow[] = [];
    for (let k = 0; k < pairs; k++) {
      const { delWords, addWords } = computeWordDiff(dels[k].text, adds[k].text);
      delRows.push({ kind: "del", text: dels[k].text, words: delWords });
      addRows.push({ kind: "add", text: adds[k].text, words: addWords });
    }
    for (let k = pairs; k < dels.length; k++) delRows.push(dels[k]);
    for (let k = pairs; k < adds.length; k++) addRows.push(adds[k]);
    out.push(...delRows, ...addRows);
  }
  return out;
}
