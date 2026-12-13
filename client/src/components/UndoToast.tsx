import { useEffect, useState } from "react";
import type { UndoEntry } from "../lib/undoToast";

const AUTO_DISMISS_MS = 6500;

/**
 * 하단 중앙 실행 취소(Undo) 토스트 + 전역 ⌘Z / Ctrl+Z 단축키 연동.
 * 마우스를 올리면 자동 닫힘 타이머가 일시 정지한다.
 */
export function UndoToast({
  entry,
  onDismiss,
}: {
  entry: UndoEntry | null;
  onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!entry || paused || busy) return;
    const id = window.setTimeout(onDismiss, AUTO_DISMISS_MS);
    return () => window.clearTimeout(id);
  }, [entry, paused, busy, onDismiss]);

  const runUndo = async () => {
    if (!entry || busy || failed) return;
    setBusy(true);
    try {
      await entry.undo();
      onDismiss();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!entry || failed) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || document.querySelector("dialog[open]")) return;
      if (e.key.toLowerCase() !== "z") return;
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable='true']")) return;
      e.preventDefault();
      void runUndo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entry, busy, failed]);

  if (!entry) return null;

  return (
    <div
      className="undo-toast"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <span className="undo-toast-msg">{failed ? "실행 취소를 완료하지 못했습니다. 최신 상태를 확인하세요." : entry.message}</span>
      {!failed && (
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={runUndo}>
          {busy ? "되돌리는 중…" : "실행 취소 ⌘Z"}
        </button>
      )}
      <button type="button" className="icon-btn undo-toast-close" aria-label="알림 닫기" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
