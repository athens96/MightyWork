import { useEffect } from "react";

export interface SavedDraft<T> {
  data: T;
  savedAt: number;
  baseUpdatedAt?: string;
  base?: T;
}

const PREFIX = "mw:draft:";

export function loadDraft<T>(key: string): SavedDraft<T> | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !("data" in parsed) || typeof parsed.savedAt !== "number") {
      return null;
    }
    return parsed as SavedDraft<T>;
  } catch {
    return null;
  }
}

export function saveDraft<T>(key: string, data: T, baseUpdatedAt?: string, base?: T): boolean {
  const payload: SavedDraft<T> = { data, savedAt: Date.now(), baseUpdatedAt, base };
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(payload));
    return true;
  } catch {
    // 저장 공간이 부족한 경우에도 사용자가 입력한 원고부터 보관한다.
    if (base !== undefined) return saveDraft(key, data, baseUpdatedAt);
    return false;
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // ignore
  }
}

/** 미저장 편집 내용이 있을 때 브라우저 탭 닫기·새로고침 경고 */
export function useBeforeUnloadWarning(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
}
