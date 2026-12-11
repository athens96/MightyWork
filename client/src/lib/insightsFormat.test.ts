import { describe, expect, it } from "vitest";
import { formatDurationHours } from "./insightsFormat";

describe("formatDurationHours", () => {
  it("formats null, minutes, hours, and days cleanly", () => {
    expect(formatDurationHours(null)).toBe("—");
    expect(formatDurationHours(0.5)).toBe("30분");
    expect(formatDurationHours(0.01)).toBe("1분");
    expect(formatDurationHours(12.34)).toBe("12.3시간");
    expect(formatDurationHours(36)).toBe("1.5일");
  });
});
