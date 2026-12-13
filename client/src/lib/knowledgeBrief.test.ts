import { describe, expect, it } from "vitest";
import type { BriefEvidence, BriefPassage, BriefSource, SummaryItem } from "../api/knowledgeBrief";
import { actionItems, briefPath, copyContext, draftMarkdown, needsReview, selectedEvidence, sourceStatus } from "./knowledgeBrief";

const passage = (kind: BriefPassage["kind"], text: string): BriefPassage => ({ kind, text, item_id: "internal-comment", updated_at: null });
const task: BriefSource = {
  ref: "S1", kind: "task", id: "issue", key: "MW-3", title: "로그인 정책 적용", link: "/projects/p/tasks/issue",
  status: "in_progress", category: null, verification: null, updated_at: "2026-12-12T00:00:00Z",
  reason: "focus", passages: [passage("open", "기기별 테스트"), passage("done", "실험 완료")],
};
const wiki: BriefSource = {
  ...task, ref: "S3", kind: "wiki", id: "doc", key: null, title: "인증 정책", link: "/projects/p/wiki/doc",
  status: "published", category: "decision", verification: "expired",
  passages: [passage("open", "기기별 테스트 [S1]"), passage("decision", "30분 후 만료"), passage("comment", "![그림](https://example.org/a) @사람 ![[다른 자료]]")],
};
const evidence: BriefEvidence = {
  question: "로그인 절차", sources: [task, { ...task, ref: "S2", title: "제외된 항목" }, wiki],
  connections: [{ source: "S1", target: "S3", kind: "link" }, { source: "S1", target: "S2", kind: "blocks" }],
};
const summary: SummaryItem[] = [{ kind: "answer", text: "인증은 30분간 유지됩니다.", source: "S3", quote: "30분 후 만료" }];
const selection = selectedEvidence(evidence, new Set(["S1", "S3"]));

describe("지식 브리핑", () => {
  it("선택이 바뀌면 원래 인용 번호를 유지하며 제외한 원문과 연결은 내보내지 않는다", () => {
    const value = copyContext(selection, "https://work.example");
    expect(value).toContain("https://work.example/projects/p/wiki/doc");
    expect(value).toContain("S3");
    for (const hidden of ["S2", "제외된 항목", "blocks", "internal-comment"]) expect(value).not.toContain(hidden);
    expect(selectedEvidence(evidence, new Set()).connections).toEqual([]);
  });

  it("초안의 할 일과 원문을 함께 선택해도 같은 항목을 한 번만 제안한다", () => {
    expect(actionItems(selection, summary)).toEqual(["기기별 테스트"]);
    expect(draftMarkdown(selection, summary).match(/- \[ \]/g)).toHaveLength(1);
    expect(draftMarkdown(selection, summary, false)).not.toContain("- [ ]");
  });

  it("원문 링크·검증 상태·AI 인용은 보존하고 본문 속 이미지와 멘션은 다시 실행하지 않는다", () => {
    const text = draftMarkdown(selection, summary);
    for (const value of ["MW-3", "[[인증 정책]]", "검증 만료", "30분 후 만료", "[S3]", "AI 요약"]) expect(text).toContain(value);
    for (const hidden of ["![그림]", "![[다른 자료]]", "@사람", "제외된 항목"]) expect(text).not.toContain(hidden);
    expect(sourceStatus(task)).toBe("진행 중");
    expect(sourceStatus(wiki)).toBe("확정 · 검증 만료");
    expect(sourceStatus({ ...wiki, verification: "changed" })).toBe("확정 · 검증 후 수정");
    expect(needsReview({ ...wiki, verification: "stale" })).toBe(true);
    expect(needsReview({ ...wiki, verification: "verified" })).toBe(false);
  });

  it("원문에서 이동할 때 제목이나 본문을 URL에 넣지 않는다", () => {
    const url = new URL(briefPath("p", "wiki", "doc"), "https://work.example");
    expect(url.searchParams.get("focus")).toBe("wiki:doc");
    expect(url.searchParams.get("q")).toBeNull();
  });

  it("추천을 열어도 댓글·연결 자료 제외 설정을 유지한다", () => {
    const url = new URL(briefPath("p", "task", "issue", { comments: false, linked: false }), "https://work.example");
    expect(url.searchParams.get("comments")).toBe("0");
    expect(url.searchParams.get("linked")).toBe("0");
  });

  it("다시 인용해도 과거 출처 번호를 걷어 내고 같은 결정에 근거를 모은다", () => {
    const saved: BriefSource = { ...wiki, ref: "S5", id: "draft", status: "draft", title: "요약",
      passages: [passage("decision", "- 30분 후 만료 [S8]"), passage("body", "[[로그인#정책|인증 절차]]를 확인한다.")] };
    const text = draftMarkdown({ ...selection, sources: [wiki, saved], connections: [] }, []);
    expect(text).toContain("### 결정 기록\n- 30분 후 만료 [S3] [S5]");
    expect(text.match(/30분 후 만료/g)).toHaveLength(1);
    expect(text).not.toContain("S8");
    expect(text).toContain("인증 절차를 확인한다.");
  });
});
