import { describe, expect, it } from "vitest";
import { hasTaskKey, injectTaskKeyIntoChecklist, injectTaskKeyIntoSelection } from "./wikiToTask";

describe("wikiToTask", () => {
  it("detects existing project task keys", () => {
    expect(hasTaskKey("API 설계 마무리 (MW-12)", "MW")).toBe(true);
    expect(hasTaskKey("API 설계 마무리", "MW")).toBe(false);
    expect(hasTaskKey("OTHER-12 항목", "MW")).toBe(false);
  });

  it("injects task key into matching checklist line outside code blocks", () => {
    const md = [
      "```md",
      "- [ ] 배포 스크립트 점검",
      "```",
      "",
      "## 할 일",
      "- [ ] **배포 스크립트** 점검",
      "- [ ] 모니터링 설정",
    ].join("\n");

    const updated = injectTaskKeyIntoChecklist(md, "배포 스크립트 점검", "MW-21");
    expect(updated).toContain("```md\n- [ ] 배포 스크립트 점검\n```");
    expect(updated).toContain("- [ ] **배포 스크립트** 점검 (MW-21)");
  });

  it("injects task key right after selected text or falls back gracefully", () => {
    const md = "회의에서 결제 타임아웃 버그 수정이 필요하다고 결정했다.";
    expect(injectTaskKeyIntoSelection(md, "결제 타임아웃 버그 수정", "MW-30")).toBe(
      "회의에서 결제 타임아웃 버그 수정 (MW-30)이 필요하다고 결정했다.",
    );
    expect(injectTaskKeyIntoSelection(md, "존재하지 않는 텍스트", "MW-31")).toContain("- 관련 일감: MW-31");
  });
});

describe("위키 원문 보호", () => {
  it("긴 펜스의 예제와 물결표 안의 체크리스트를 건너뛴다", () => {
    const code = "~~~~md\n- [ ] 점검\n~~~~\n````md\n```\n- [ ] 점검\n````";
    expect(injectTaskKeyIntoChecklist(code + "\n- [ ] 점검", "점검", "MW-9")).toBe(code + "\n- [ ] 점검 (MW-9)");
  });
  it("일감 목록의 JSON과 인라인 코드는 보존하고 중복 요청은 키를 하나만 남긴다", () => {
    const example = '~~~mw-tasks\n{"preset":"today"}\n~~~\n`today`\n';
    const linked = example + "today (MW-8)";
    expect(injectTaskKeyIntoSelection(example + "today", "today", "MW-8")).toBe(linked);
    expect(injectTaskKeyIntoSelection(linked, "today", "MW-8")).toBe(linked);
  });
});
