import { describe, expect, it } from "vitest";
import { normalizeCrepeMarkdown } from "./wikiCrepeMarkdown";

describe("normalizeCrepeMarkdown", () => {
  it("unescapes [[wiki links]] and [[target|label]] outside code", () => {
    const input = "관련 문서: \\[\\[경쟁 툴 벤치마킹\\]\\] 와 \\[\\[아키텍처\\|설계 문서\\]\\] 참고";
    expect(normalizeCrepeMarkdown(input)).toBe("관련 문서: [[경쟁 툴 벤치마킹]] 와 [[아키텍처|설계 문서]] 참고");
  });

  it("unescapes Milkdown remark-stringify opening-bracket-only escapes", () => {
    const input = [
      "여기에 \\[\\[연결 대상 문서]] 와 \\[\\[연결 대상 문서|별칭 링크]] 그리고 `[[코드안링크]]`가 있습니다.",
      "",
      "> \\[!NOTE]",
      "> 중요 안내입니다",
      "",
      "> \\[!TOGGLE] 세부 사항",
      "> 숨겨진 내용입니다",
      "",
      "> \\[!TOGGLE+] 기본 열림 제목",
      "> 열린 내용입니다",
    ].join("\n");

    expect(normalizeCrepeMarkdown(input)).toBe(
      [
        "여기에 [[연결 대상 문서]] 와 [[연결 대상 문서|별칭 링크]] 그리고 `[[코드안링크]]`가 있습니다.",
        "",
        "> [!NOTE]",
        "> 중요 안내입니다",
        "",
        "> [!TOGGLE] 세부 사항",
        "> 숨겨진 내용입니다",
        "",
        "> [!TOGGLE+] 기본 열림 제목",
        "> 열린 내용입니다",
      ].join("\n"),
    );
  });

  it("unescapes GitHub/Obsidian callouts and MightyWork toggle blocks", () => {
    const input = [
      "> \\[!NOTE\\]",
      "> 안내 내용",
      "",
      "> \\[!TOGGLE 상세 체크리스트\\]",
      "> - [x] 항목 1",
      "",
      "> \\[!WARNING\\] 주의 제목",
      "> 조심하세요",
    ].join("\n");

    expect(normalizeCrepeMarkdown(input)).toBe(
      [
        "> [!NOTE]",
        "> 안내 내용",
        "",
        "> [!TOGGLE 상세 체크리스트]",
        "> - [x] 항목 1",
        "",
        "> [!WARNING] 주의 제목",
        "> 조심하세요",
      ].join("\n"),
    );
  });

  it("does NOT modify escaped brackets inside fenced code blocks or inline code", () => {
    const input = [
      "인라인 코드 `\\[\\[그대로\\]\\]` 와 일반 \\[\\[복원됨\\]\\]",
      "",
      "```md",
      "\\[\\[코드블록 안은 그대로\\]\\]",
      "> \\[!NOTE\\]",
      "```",
      "",
      "~~~txt",
      "\\[\\[물결 펜스도 그대로\\]\\]",
      "~~~",
    ].join("\n");

    expect(normalizeCrepeMarkdown(input)).toBe(
      [
        "인라인 코드 `\\[\\[그대로\\]\\]` 와 일반 [[복원됨]]",
        "",
        "```md",
        "\\[\\[코드블록 안은 그대로\\]\\]",
        "> \\[!NOTE\\]",
        "```",
        "",
        "~~~txt",
        "\\[\\[물결 펜스도 그대로\\]\\]",
        "~~~",
      ].join("\n"),
    );
  });

  it("preserves already clean markdown idempotently", () => {
    const clean = "# 제목\n\n[[페이지]] MW-42\n\n> [!TOGGLE 열기]\n> 내용\n";
    expect(normalizeCrepeMarkdown(clean)).toBe(clean);
  });

  it("normalizes empty whitespace-only output to empty string", () => {
    expect(normalizeCrepeMarkdown("\n\n")).toBe("");
    expect(normalizeCrepeMarkdown("")).toBe("");
  });
});
