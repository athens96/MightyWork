import { beforeEach, describe, expect, it } from "vitest";
import { clearDraft, loadDraft, saveDraft } from "./draftStorage";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  },
  configurable: true,
});

describe("draftStorage", () => {
  beforeEach(() => {
    store.clear();
  });

  it("saves, loads, and clears typed drafts", () => {
    expect(loadDraft("wiki:p1:w1")).toBeNull();
    saveDraft("wiki:p1:w1", { title: "초안", content: "본문" }, "2026-11-22T00:00:00Z");

    const loaded = loadDraft<{ title: string; content: string }>("wiki:p1:w1");
    expect(loaded?.data).toEqual({ title: "초안", content: "본문" });
    expect(loaded?.baseUpdatedAt).toBe("2026-11-22T00:00:00Z");
    expect(typeof loaded?.savedAt).toBe("number");

    clearDraft("wiki:p1:w1");
    expect(loadDraft("wiki:p1:w1")).toBeNull();
  });

  it("returns null on corrupted JSON", () => {
    store.set("mw:draft:bad", "{not-json");
    expect(loadDraft("bad")).toBeNull();
  });
});

it("restores the original revision and falls back to saving only the draft on quota errors", () => {
  store.clear();
  expect(saveDraft("doc", { content: "수정" }, "v1", { content: "원본" })).toBe(true);
  expect(loadDraft("doc")).toMatchObject({ data: { content: "수정" }, base: { content: "원본" }, baseUpdatedAt: "v1" });
  const save = localStorage.setItem;
  try {
    localStorage.setItem = (key, value) => {
      if (JSON.parse(value).base) throw new Error("quota");
      save(key, value);
    };
    expect(saveDraft("doc", { content: "두 번째 수정" }, "v1", { content: "원본" })).toBe(true);
    expect(loadDraft("doc")?.base).toBeUndefined();
    expect(loadDraft("doc")?.data).toEqual({ content: "두 번째 수정" });
    localStorage.setItem = () => { throw new Error("no storage"); };
    expect(saveDraft("other", "수정", "v2")).toBe(false);
  } finally {
    localStorage.setItem = save;
  }
});
