import { describe, expect, it } from "vitest";
import { getWikiVerifyState, isWikiPageStale, renderWikiTemplateText } from "./wikiHealth";

const NOW = Date.parse("2026-12-11T00:00:00Z");

describe("getWikiVerifyState & isWikiPageStale", () => {
  it("treats recently verified old documents as fresh until expiry", () => {
    const oldButVerified = {
      status: "published" as const,
      updated_at: "2025-01-01T00:00:00Z", // > 1년 전 수정
      verified_at: "2026-12-01T00:00:00Z", // 10일 전 검증
      verify_valid_days: 90,
    };
    const state = getWikiVerifyState(oldButVerified, NOW);
    expect(state.status).toBe("verified");
    expect(state.daysLeft).toBe(80);
    expect(isWikiPageStale(oldButVerified, NOW)).toBe(false);
  });

  it("marks expired verified documents as stale even if updated recently", () => {
    const expired = {
      status: "published" as const,
      updated_at: "2026-11-20T00:00:00Z",
      verified_at: "2026-10-01T00:00:00Z", // 71일 전 검증
      verify_valid_days: 30, // 30일 유효 → 만료
    };
    expect(getWikiVerifyState(expired, NOW).status).toBe("expired");
    expect(isWikiPageStale(expired, NOW)).toBe(true);
  });

  it("falls back to 90-day updated_at rule for unverified documents and skips deprecated", () => {
    const staleUnverified = {
      status: "published" as const,
      updated_at: "2026-08-01T00:00:00Z",
      verified_at: null,
      verify_valid_days: null,
    };
    expect(isWikiPageStale(staleUnverified, NOW)).toBe(true);
    expect(isWikiPageStale({ ...staleUnverified, status: "deprecated" as const }, NOW)).toBe(false);
  });
});

describe("renderWikiTemplateText", () => {
  it("replaces {{date}} placeholders cleanly", () => {
    expect(renderWikiTemplateText("주간 회의 {{date}} ({{ DATE }})", "2026-12-11")).toBe(
      "주간 회의 2026-12-11 (2026-12-11)",
    );
  });
});
