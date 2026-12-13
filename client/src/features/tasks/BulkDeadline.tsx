import { useEffect, useRef, useState } from "react";
import { CalendarIcon } from "../../components/icons";
import { formatDate, todayYmd } from "../../lib/time";
import { nextMondayYmd, offsetLocalYmd } from "../../lib/undoToast";
import type { Task } from "../../types";

interface Props {
  tasks: Task[];
  projectKey: string;
  busy: boolean;
  onApply: (date: string | null) => Promise<boolean>;
}

export function BulkDeadline({ tasks, projectKey, busy, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [day, setDay] = useState("");
  const [failed, setFailed] = useState(false);
  const incompatible = day ? tasks.filter((t) => t.start_date && t.start_date > day) : [];
  const dated = tasks.filter((t) => t.due_date).length;
  const changed = day ? tasks.filter((t) => t.due_date !== day).length : 0;
  const open = () => {
    const first = tasks[0]?.due_date;
    setFailed(false);
    setDay(first && tasks.every((t) => t.due_date === first) ? first : "");
    dialog.current?.showModal();
  };
  useEffect(() => {
    const modal = dialog.current;
    return () => modal?.close();
  }, []);
  const submit = async (value: string | null) => {
    if (busy || (value && (!changed || incompatible.length))) return;
    setFailed(false);
    if (await onApply(value)) dialog.current?.close();
    else setFailed(true);
  };
  return (
    <>
      <button className="btn btn-sm" type="button" disabled={busy} onClick={open} aria-haspopup="dialog">
        <CalendarIcon size={13} /> 마감일
      </button>
      <dialog className="bulk-deadline" ref={dialog} aria-labelledby="bulk-deadline-title"
        onCancel={(e) => { if (busy) e.preventDefault(); }}>
        <form onSubmit={(e) => { e.preventDefault(); if (day) void submit(day); }}>
          <h3 id="bulk-deadline-title">일감 {tasks.length}건 마감일 변경</h3>
          <p>마감일 지정 {dated}건 · 미지정 {tasks.length - dated}건</p>
          <input type="date" aria-label="일괄 마감일" required disabled={busy} value={day}
            onChange={(e) => { setDay(e.target.value); setFailed(false); }} />
          <div className="bulk-date-shortcuts">
            {[["오늘", todayYmd()], ["내일", offsetLocalYmd(1)], ["다음 월요일", nextMondayYmd()], ["7일 뒤", offsetLocalYmd(7)]].map(([label, value]) =>
              <button key={label} className="btn btn-sm" type="button" disabled={busy}
                onClick={() => { setDay(value); setFailed(false); }}>{label}</button>)}
          </div>
          {incompatible.length > 0 && (
            <div role="alert">
              시작일이 더 늦은 일감 {incompatible.length}건이 있습니다.
              {incompatible.slice(0, 3).map((t) => (
                <div key={t.id}>{projectKey}-{t.number} · {formatDate(t.start_date!)} 시작</div>
              ))}
            </div>
          )}
          {failed && <div role="alert">저장하지 못했습니다. 최신 일감과 선택 범위를 확인하세요.</div>}
          <footer>
            <button className="btn btn-sm" type="button" disabled={busy || !dated} onClick={() => void submit(null)}>마감 해제</button>
            <button className="btn btn-sm" type="button" disabled={busy} onClick={() => dialog.current?.close()}>취소</button>
            <button className="btn btn-sm btn-primary" type="submit" disabled={busy || !!incompatible.length || !changed}>
              {busy ? "저장 중…" : changed ? `${changed}건 적용` : "적용"}
            </button>
          </footer>
        </form>
      </dialog>
    </>
  );
}
