import { describe, expect, it } from "vitest";
import { applyMarkdownFormat, extractHeadings, headingFromHash, headingsByLine, parseCalloutHeader, parseToggleHeader } from "./markdownHelpers";

describe("extractHeadings", () => {
  it("코드 펜스 내부의 # 주석은 무시하고 H1~H3 목차와 고유 ID를 생성한다", () => {
    const md = [
      "# 개요",
      "본문",
      "```bash",
      "# 이건 셸 주석",
      "```",
      "## **설계** 및 [[위키|링크]]",
      "### 상세",
      "### 상세",
      "#### H4는 제외",
    ].join("\n");

    expect(extractHeadings(md)).toEqual([
      { level: 1, text: "개요", id: "h-개요" },
      { level: 2, text: "설계 및 링크", id: "h-설계-및-링크" },
      { level: 3, text: "상세", id: "h-상세" },
      { level: 3, text: "상세", id: "h-상세-2" },
    ]);
  });
});

describe("parseCalloutHeader", () => {
  it("GitHub/Obsidian 콜아웃 종류와 커스텀 제목·본문을 파싱한다", () => {
    const w = parseCalloutHeader("[!WARNING] 배포 주의\n본문 둘째 줄");
    expect(w).not.toBeNull();
    expect(w!.meta.kind).toBe("warning");
    expect(w!.meta.label).toBe("주의");
    expect(w!.customTitle).toBe("배포 주의");
    expect(w!.rest).toBe("본문 둘째 줄");

    expect(parseCalloutHeader("[!tip]\n간단한 팁")?.meta.kind).toBe("tip");
    expect(parseCalloutHeader("일반 인용문")).toBeNull();
  });
});

describe("applyMarkdownFormat", () => {
  it("선택한 텍스트를 굵게 감싸고 선택 범위를 유지한다", () => {
    const r = applyMarkdownFormat("안녕 세상아", 3, 5, "bold");
    expect(r.next).toBe("안녕 **세상**아");
    expect(r.next.slice(r.selStart, r.selEnd)).toBe("세상");
  });

  it("콜아웃과 체크리스트를 줄 시작에 깔끔히 삽입한다", () => {
    const c = applyMarkdownFormat("첫 줄", 3, 3, "callout");
    expect(c.next).toContain("\n> [!NOTE]\n> ");

    const ck = applyMarkdownFormat("작업 A\n작업 B", 0, 9, "checklist");
    expect(ck.next).toBe("- [ ] 작업 A\n- [ ] 작업 B");

    const tg = applyMarkdownFormat("세부 내용", 0, 5, "toggle");
    expect(tg.next).toBe("> [!TOGGLE] 자세히 보기\n> 세부 내용");

    const mm = applyMarkdownFormat("", 0, 0, "mermaid");
    expect(mm.next).toContain("```mermaid\nflowchart LR");
  });
});

describe("parseToggleHeader", () => {
  it("접힘([!TOGGLE]) 및 기본 펼침([!TOGGLE+]) 토글 블록을 파싱한다", () => {
    const closed = parseToggleHeader("[!TOGGLE] 실행 로그\n첫 줄");
    expect(closed).toEqual({ open: false, title: "실행 로그", rest: "첫 줄" });

    const opened = parseToggleHeader("[!TOGGLE+] 요약\n내용");
    expect(opened).toEqual({ open: true, title: "요약", rest: "내용" });

    expect(parseToggleHeader("[!TOGGLE]\n제목 없음")?.title).toBe("세부 내용 보기");
    expect(parseToggleHeader("[!NOTE] 일반 콜아웃")).toBeNull();
  });
});

describe("문단 주소", () => {
  it("임베드 전후 같은 제목을 구분하고 반복 렌더에도 원문 줄의 주소가 바뀌지 않는다", () => {
    const seen = new Map<string, number>();
    const a = headingsByLine("## 소개", seen);
    const b = headingsByLine("본문\n## 소개", seen);
    expect(a.get(1)?.id).toBe("h-소개");
    expect(b.get(2)?.id).toBe("h-소개-2");
    expect(b.get(2)?.id).toBe("h-소개-2");
    expect(headingFromHash("#h-%EC%86%8C%EA%B0%9C")).toBe("h-소개");
    expect(headingFromHash("#h-%E0%A4%")).toBe("");
  });
  it("중복 제목과 숫자 접미사가 있는 실제 제목은 서로 다른 주소를 받는다", () => {
    const ids = extractHeadings("## 논의\n## 논의\n## 논의-2\n## 논의").map((h) => h.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids.slice(0, 2)).toEqual(["h-논의", "h-논의-2"]);
  });
  it("들여쓰기한 제목과 긴 코드 펜스가 있어도 목차가 일치한다", () => {
    expect(extractHeadings("  ## 안건\n~~~~\n~~~\n## 예제\n~~~~\n## 다음")).toEqual([
      { level: 2, text: "안건", id: "h-안건" },
      { level: 2, text: "다음", id: "h-다음" },
    ]);
  });
});
