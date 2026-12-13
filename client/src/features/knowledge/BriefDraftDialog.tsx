import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { tasksApi, wikiApi } from "../../api";
import { ApiError } from "../../api/http";
import type { BriefEvidence, SummaryItem } from "../../api/knowledgeBrief";
import { CloseIcon } from "../../components/icons";
import { useBeforeUnloadWarning } from "../../lib/draftStorage";
import { actionItems, briefSubject, draftMarkdown } from "../../lib/knowledgeBrief";
import { useCurrentProject } from "../projects/ProjectLayout";

interface Props {
  kind: "wiki" | "task";
  evidence: BriefEvidence;
  summary: SummaryItem[];
  onClose: () => void;
}

export function BriefDraftDialog({ kind, evidence, summary, onClose }: Props) {
  const project = useCurrentProject();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const wiki = kind === "wiki";
  const actions = actionItems(evidence, summary);
  const [title, setTitle] = useState(() => `${briefSubject(evidence)}${wiki ? " · 지식 정리" : " 후속 작업"}`.slice(0, 200));
  const [content, setContent] = useState(() => draftMarkdown(evidence, summary, wiki));
  const [checked, setChecked] = useState(() => new Set(actions));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useBeforeUnloadWarning(dirty);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const close = () => {
    if (!saving && (!dirty || window.confirm("편집한 초안을 닫을까요? 변경 내용은 저장되지 않습니다."))) onClose();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !title.trim()) return;
    setSaving(true);
    setError("");
    try {
      const created = wiki
        ? await wikiApi.create(project.id, { title: title.trim(), content, status: "draft", page_type: "note" })
        : await tasksApi.create(project.id, {
            title: title.trim(), description: content, stage: "backlog",
            checklist: actions.filter((text) => checked.has(text)).map((text) => ({ text, done: false })),
          });
      navigate(`/projects/${project.id}/${wiki ? "wiki" : "tasks"}/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError && typeof err.detail === "string" ? err.detail : "저장하지 못했습니다. 제목과 내용을 확인해 주세요.");
      setSaving(false);
    }
  };

  return (
    <dialog ref={dialog} className="brief-dialog" aria-labelledby="brief-dialog-title"
      onCancel={(e) => { e.preventDefault(); close(); }} onKeyDown={(e) => e.stopPropagation()}>
      <form onSubmit={save} onChange={() => setDirty(true)}>
        <header className="quick-head">
          <h3 id="brief-dialog-title">{wiki ? "위키 초안 만들기" : "후속 일감 만들기"}</h3>
          <button className="icon-btn" type="button" aria-label="닫기" disabled={saving} onClick={close}><CloseIcon /></button>
        </header>
        <p className="muted">
          {project.name} · 근거 {evidence.sources.length}개를 포함합니다. {wiki ? "새 초안은 프로젝트 멤버가 볼 수 있습니다." : "새 일감은 백로그에 추가됩니다."}
        </p>
        <label>제목<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required disabled={saving} /></label>
        <label>{wiki ? "위키 본문" : "설명"}<textarea value={content} onChange={(e) => setContent(e.target.value)} rows={12} disabled={saving} /></label>
        {!wiki && actions.length > 0 && (
          <fieldset disabled={saving}>
            <legend>체크리스트에 추가할 항목 {checked.size}개</legend>
            {actions.map((item) => (
              <label key={item}>
                <input type="checkbox" checked={checked.has(item)} onChange={(e) => {
                  const next = new Set(checked);
                  if (e.target.checked) next.add(item);
                  else next.delete(item);
                  setChecked(next);
                }} />
                {item}
              </label>
            ))}
          </fieldset>
        )}
        {error && <p role="alert" className="error">{error}</p>}
        <footer className="quick-foot">
          <button className="btn" type="button" onClick={close} disabled={saving}>취소</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !title.trim()}>
            {saving ? "저장 중…" : wiki ? "초안 저장" : "일감 생성"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
