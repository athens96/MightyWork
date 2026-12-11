import { describe, expect, it } from "vitest";
import { annotateWordDiff, computeLineDiff, computeWordDiff } from "./wordDiff";

describe("wordDiff", () => {
  it("computes clean line diff between arbitrary versions", () => {
    const diff = computeLineDiff("첫 줄\n타임아웃 20초\n끝 줄", "첫 줄\n타임아웃 30초\n끝 줄");
    expect(diff).toEqual([
      { kind: "equal", text: "첫 줄" },
      { kind: "del", text: "타임아웃 20초" },
      { kind: "add", text: "타임아웃 30초" },
      { kind: "equal", text: "끝 줄" },
    ]);
  });

  it("highlights exact changed words inside modified lines", () => {
    const { delWords, addWords } = computeWordDiff("타임아웃 20초 설정", "타임아웃 30초 설정");
    expect(delWords.some((w) => w.kind === "del" && w.text.includes("20초"))).toBe(true);
    expect(addWords.some((w) => w.kind === "add" && w.text.includes("30초"))).toBe(true);
    expect(delWords.some((w) => w.kind === "equal" && w.text.includes("타임아웃"))).toBe(true);

    const rows = annotateWordDiff(computeLineDiff("A old B", "A new B"));
    expect(rows[0].words).toBeDefined();
    expect(rows[1].words).toBeDefined();
  });
});
