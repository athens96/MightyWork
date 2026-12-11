import { describe, expect, it } from "vitest";
import { extractWikiExcerpt } from "./wikiPreviewCache";

describe("extractWikiExcerpt", () => {
  it("strips markdown syntax, code fences, and callout markers cleanly", () => {
    const md = [
      "# 설계 개요",
      "",
      "> [!NOTE]",
      "> 핵심 [[아키텍처|시스템 구조]] 와 [링크](https://example.com) 참고",
      "",
      "```ts",
      "const hidden = 123;",
      "```",
      "",
      "- [x] 첫 번째 완료 항목",
    ].join("\n");

    const out = extractWikiExcerpt(md);
    expect(out).toContain("설계 개요");
    expect(out).toContain("시스템 구조");
    expect(out).toContain("링크");
    expect(out).toContain("[코드]");
    expect(out).not.toContain("const hidden");
    expect(out).not.toContain("[!NOTE]");
    expect(out).not.toContain("[[");
  });

  it("truncates long excerpts with ellipsis", () => {
    const longText = "가나다라마바사아자차 ".repeat(40);
    const out = extractWikiExcerpt(longText, 50);
    expect(out.length).toBeLessThanOrEqual(51);
    expect(out.endsWith("…")).toBe(true);
  });

  it("returns empty string for empty input", () => {
    expect(extractWikiExcerpt("")).toBe("");
  });
});
