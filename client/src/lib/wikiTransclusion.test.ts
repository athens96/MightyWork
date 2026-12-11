import { describe, expect, it } from "vitest";
import { extractMarkdownSection, splitWikiEmbedBlocks } from "./wikiTransclusion";

describe("extractMarkdownSection", () => {
  const DOC = [
    "# 개요",
    "전체 소개",
    "",
    "## 인증 정책",
    "JWT 토큰을 사용합니다.",
    "### 세부 규칙",
    "- 만료 15분",
    "```bash",
    "## 코드 안 헤딩은 무시",
    "```",
    "",
    "## 배포 절차",
    "자동 배포를 사용합니다.",
  ].join("\n");

  it("extracts matching heading including nested subheadings until next peer heading", () => {
    const sec = extractMarkdownSection(DOC, "인증 정책");
    expect(sec).not.toBeNull();
    expect(sec).toContain("## 인증 정책");
    expect(sec).toContain("### 세부 규칙");
    expect(sec).toContain("## 코드 안 헤딩은 무시");
    expect(sec).not.toContain("## 배포 절차");
  });

  it("returns null when heading does not exist", () => {
    expect(extractMarkdownSection(DOC, "없는 섹션")).toBeNull();
  });
});

describe("splitWikiEmbedBlocks", () => {
  it("splits standalone ![[page#section]] embeds while ignoring fenced code blocks", () => {
    const md = [
      "위 본문",
      "",
      "![[공통 정책#인증 정책]]",
      "",
      "```md",
      "![[코드 안 임베드는 그대로]]",
      "```",
      "",
      "![[전체 문서]]",
    ].join("\n");

    const segs = splitWikiEmbedBlocks(md);
    expect(segs).toEqual([
      { kind: "markdown", content: "위 본문\n" },
      { kind: "embed", target: "공통 정책", heading: "인증 정책", raw: "![[공통 정책#인증 정책]]" },
      { kind: "markdown", content: "\n```md\n![[코드 안 임베드는 그대로]]\n```\n" },
      { kind: "embed", target: "전체 문서", heading: null, raw: "![[전체 문서]]" },
    ]);
  });
});
