import { describe, expect, it } from "vitest";
import type { SavedView, TaskRef } from "../types";
import { insertTaskBlock, linkedTaskRefs, parseTaskBlock, resolveTaskBlock, taskBlockMarkdown } from "./wikiTaskBlock";
import { normalizeCrepeMarkdown } from "./wikiCrepeMarkdown";

const view: SavedView = {
  id: "v1", project_id: "p", name: "검토 일감", layout: "calendar",
  filters: { day: "2028-02-29", cf_area: "웹", sg: "review_qa" }, created_by: "me", created_at: "",
};

describe("위키 실시간 일감 목록", () => {
  it("편집기 간 전환에서 블록을 보존하고 같은 프로젝트의 저장된 뷰만 연다", () => {
    const spec = { view: "v1", limit: 8 };
    const md = taskBlockMarkdown(spec);
    expect(normalizeCrepeMarkdown(md)).toBe(md);
    expect(parseTaskBlock(md.split("\n")[1])).toEqual(spec);
    expect(resolveTaskBlock(spec, "other", [view])).toBeNull();
    expect(resolveTaskBlock(spec, "p", [])).toBeNull();
    const resolved = resolveTaskBlock(spec, "p", [view]);
    expect(resolved?.label).toBe(view.name);
    expect(Object.fromEntries(resolved!.params)).toEqual({ view: "calendar", ...view.filters });
  });
  it("알 수 없는 조건, 범위 밖 행 수, 중복 선택과 외부 경로를 거부한다", () => {
    for (const raw of ["{}", "null", "bad", '{"preset":"__proto__"}', '{"view":"https://test"}',
      '{"view":"v1","preset":"open"}', '{"preset":"today","limit":0}', '{"preset":"mine","limit":31}',
      '{"preset":"mine","limit":2.1}', '{"preset":"today","q":"ignored"}']) {
      expect(parseTaskBlock(raw)).toBeNull();
    }
    expect(parseTaskBlock('{"preset":"mine"}')).toEqual({ preset: "mine", limit: 5 });
    expect(resolveTaskBlock({ preset: "mine", limit: 5 }, "p", [])?.params.get("assignee")).toBe("me");
  });
  it("위키와 일감 양쪽에 있는 연결은 한 번만 세고 방향을 표시한다", () => {
    const ref = (number: number): TaskRef => ({ id: String(number), number, title: "테스트", stage: "todo" });
    const { refs, source } = linkedTaskRefs({
      outgoing: [], backlinks: [], tasks: [ref(2), ref(1)], incoming_tasks: [ref(2), ref(3)], missing_tasks: [9],
    });
    expect(refs.map((t) => t.number)).toEqual([2, 1, 3]);
    expect(refs.map((t) => source(t.id))).toEqual(["양방향", "본문 언급", "일감에서 참조"]);
  });
  it("원문 삽입은 현재 줄과 이후 본문을 보존한다", () => {
    const block = taskBlockMarkdown({ preset: "open", limit: 5 });
    expect(insertTaskBlock("앞 문장\n뒷 문장", 1, block).content).toBe(`앞 문장\n\n${block}\n\n뒷 문장`);
    expect(insertTaskBlock("", 0, block).content).toBe(block + "\n\n");
  });
});

it("코드 내부에서 목록을 삽입하면 닫는 펜스 뒤 또는 미완성 코드 앞에 삽입한다", () => {
  const block = taskBlockMarkdown({ preset: "open", limit: 3 });
  const example = "~~~md\n예시\n~~~";
  expect(insertTaskBlock(example + "\n끝", 7, block).content).toBe(example + "\n\n" + block + "\n\n끝");
  expect(insertTaskBlock("~~~md\n예시", 7, block).content).toBe(block + "\n\n~~~md\n예시");
});
