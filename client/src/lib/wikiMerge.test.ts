import { describe, expect, it } from "vitest";
import { planWikiMerge, resolveWikiMerge, toDraft, type WikiDraft } from "./wikiMerge";

const doc = (content: string, fields: Partial<WikiDraft> = {}) => ({ ...toDraft(null), title: "회의", content, ...fields });

describe("위키 동시 편집 비교", () => {
  it("서로 다른 줄, 양 끝의 추가, 별도 속성과 마지막 빈 줄을 함께 보존한다", () => {
    const plan = planWikiMerge(
      doc("첫째\n둘째\n셋째\n"),
      doc("서론\n첫째\n새 둘째\n셋째\n", { tags: ["검토"] }),
      doc("새 첫째\n둘째\n완료\n", { status: "published" }),
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(resolveWikiMerge(plan, {})).toEqual(doc("서론\n새 첫째\n새 둘째\n완료\n", { tags: ["검토"], status: "published" }));
  });
  it("두 작성자가 같은 문장을 넣어도 한 번만 남긴다", () => {
    const plan = planWikiMerge(doc("제목"), doc("요약\n제목"), doc("요약\n제목\n추가"));
    expect(resolveWikiMerge(plan, {})?.content).toBe("요약\n제목\n추가");
  });
  it("겹치는 삭제와 수정, 같은 위치의 추가를 분리하고 선택 전에는 적용하지 않는다", () => {
    const plan = planWikiMerge(doc("가\n나\n다\n라"), doc("가\n라\n끝"), doc("가\n나\n변경\n라\n부록"));
    expect(plan.conflicts.map((c) => c.mine)).toEqual([[], ["끝"]]);
    expect(resolveWikiMerge(plan, { 0: "latest" })).toBeNull();
    expect(resolveWikiMerge(plan, { 0: "latest", 1: "both" })?.content).toBe("가\n나\n변경\n라\n끝\n부록");
    expect(resolveWikiMerge(plan, { 0: "mine", 1: "latest" })?.content).toBe("가\n라\n부록");
  });
  it("제목과 담당자 변경을 각각 고르고 자동 병합한 본문을 유지한다", () => {
    const plan = planWikiMerge(doc("기본"), doc("기본\n계획", { title: "내 문서", owner_id: "a" }),
      doc("공통\n기본", { title: "팀 문서", owner_id: "b" }));
    expect(plan.conflicts.map((c) => c.field)).toEqual(["title", "owner_id"]);
    expect(resolveWikiMerge(plan, { 0: "mine", 1: "latest" })).toEqual(doc("공통\n기본\n계획", { title: "내 문서", owner_id: "b" }));
  });
  it("기준 원고가 없는 오래된 초안은 차이를 임의로 합치지 않는다", () => {
    const plan = planWikiMerge(null, doc("메모"), doc("편집"));
    expect(plan.conflicts).toHaveLength(1);
    expect(resolveWikiMerge(plan, {})).toBeNull();
    expect(resolveWikiMerge(plan, { 0: "both" })?.content).toBe("메모\n편집");
  });
  it("빈 문서와 빈 줄이 있는 문서, 같은 줄 삽입, 한쪽의 전체 삭제를 구분한다", () => {
    const plan = planWikiMerge(doc(""), doc("아이디어"), doc("일정"));
    expect(plan.conflicts).toHaveLength(1);
    expect(resolveWikiMerge(plan, { 0: "latest" })?.content).toBe("일정");
    expect(resolveWikiMerge(planWikiMerge(doc("a\nb"), doc(""), doc("a\nb")), {})?.content).toBe("");
    expect(resolveWikiMerge(planWikiMerge(doc("a\nb"), doc("a\n\nb"), doc("a\nc")), {})?.content).toBe("a\n\nc");
  });
  it("큰 문서의 첫 줄과 끝 줄 수정은 메모리를 제한하면서 함께 보존한다", () => {
    const middle = Array.from({ length: 3000 }, (_, n) => String(n)).join("\n");
    const plan = planWikiMerge(doc("a\n" + middle + "\nb"), doc("x\n" + middle + "\nb"), doc("a\n" + middle + "\ny"));
    expect(resolveWikiMerge(plan, {})?.content).toBe("x\n" + middle + "\ny");
  });
});

it("임의의 서로 다른 두 줄 수정은 순서에 상관없이 보존한다", () => {
  const original = Array.from({ length: 12 }, (_, i) => "단락 " + i);
  for (let i = 0; i < original.length; i++) {
    for (let j = 0; j < original.length; j++) {
      if (i === j) continue;
      const mine = original.slice();
      const latest = original.slice();
      const expected = original.slice();
      expected[i] = mine[i] = "내 수정";
      expected[j] = latest[j] = "팀 수정";
      const plan = planWikiMerge(doc(original.join("\n")), doc(mine.join("\n")), doc(latest.join("\n")));
      expect(resolveWikiMerge(plan, {})?.content).toBe(expected.join("\n"));
    }
  }
});
