import { describe, expect, it } from "vitest";
import {
  detectCrepeTrigger,
  filterCrepeSuggestions,
  findInlineReferenceSpans,
  matchCrepeCalloutHeader,
} from "./crepeInlineSuggest";

const PAGES = [
  { id: "p1", title: "경쟁 툴 벤치마킹 및 로드맵", aliases: ["벤치마킹", "로드맵"] },
  { id: "p2", title: "인증 아키텍처", aliases: ["SSO"] },
  { id: "p3", title: "현재 편집 중인 문서", aliases: [] },
];

const TASKS = [
  { id: "t1", number: 4, title: "GitHub PR 연동", stage: "done" as const },
  { id: "t2", number: 42, title: "위키 Milkdown Crepe 에디터 도입", stage: "done" as const },
  { id: "t3", number: 45, title: "Crepe 인라인 자동완성", stage: "in_progress" as const },
];

describe("detectCrepeTrigger", () => {
  it("detects [[ wiki link trigger and ignores closed links", () => {
    expect(detectCrepeTrigger("관련: [[인증", "MW")).toEqual({
      kind: "wiki",
      query: "인증",
      triggerLen: 4,
      rawText: "[[인증",
    });
    expect(detectCrepeTrigger("관련: [[인증]] 다음 글", "MW")).toBeNull();
  });

  it("detects <KEY>- task trigger with empty, numeric, or title query", () => {
    expect(detectCrepeTrigger("MW-", "MW")).toEqual({
      kind: "task",
      query: "",
      triggerLen: 3,
      rawText: "MW-",
    });
    expect(detectCrepeTrigger("참고 (mw-에디터", "MW")).toEqual({
      kind: "task",
      query: "에디터",
      triggerLen: 6,
      rawText: "mw-에디터",
    });
    expect(detectCrepeTrigger("MW-42 다음 단어", "MW")).toBeNull();
  });
});

describe("filterCrepeSuggestions", () => {
  it("matches wiki pages by title and alias while excluding current page", () => {
    const t = detectCrepeTrigger("[[SSO", "MW")!;
    const items = filterCrepeSuggestions(t, PAGES, TASKS, "MW", "p3");
    expect(items.map((i) => i.insertText)).toEqual(["[[인증 아키텍처]]"]);

    const all = filterCrepeSuggestions(detectCrepeTrigger("[[", "MW")!, PAGES, TASKS, "MW", "p3");
    expect(all.some((i) => i.id === "p3")).toBe(false);
    expect(all).toHaveLength(2);
  });

  it("matches tasks by number prefix or title and hides when exact single key is already complete", () => {
    const prefix = filterCrepeSuggestions(detectCrepeTrigger("MW-4", "MW")!, PAGES, TASKS, "MW");
    expect(prefix.map((i) => i.insertText)).toEqual(["MW-4", "MW-45", "MW-42"]);

    const byTitle = filterCrepeSuggestions(detectCrepeTrigger("MW-에디터", "MW")!, PAGES, TASKS, "MW");
    expect(byTitle.map((i) => i.insertText)).toEqual(["MW-42"]);

    // 이미 MW-42 가 유일 후보와 완전히 일치하면 자동 숨김 (Enter 줄바꿈 방해 방지)
    const completed = filterCrepeSuggestions(detectCrepeTrigger("MW-42", "MW")!, PAGES, TASKS, "MW");
    expect(completed).toEqual([]);
  });
});

describe("matchCrepeCalloutHeader & findInlineReferenceSpans", () => {
  it("recognizes callout and toggle markers", () => {
    expect(matchCrepeCalloutHeader("[!NOTE] 안내")).toEqual({ kind: "note", markerLen: 7 });
    expect(matchCrepeCalloutHeader("[!TOGGLE+] 기본 열림")).toEqual({ kind: "toggle", markerLen: 10 });
    expect(matchCrepeCalloutHeader("일반 인용")).toBeNull();
  });

  it("finds [[wikilink]] and MW-n spans accurately", () => {
    const spans = findInlineReferenceSpans("문서 [[인증 아키텍처|SSO]] 와 MW-45 참고", "MW");
    expect(spans).toEqual([
      { from: 3, to: 18, kind: "wiki" },
      { from: 21, to: 26, kind: "task" },
    ]);
  });
});
