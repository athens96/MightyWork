import { useEffect, useState, type FormEvent } from "react";
import { wikiApi } from "../../api";
import { ApiError } from "../../api/http";
import { CloseIcon, TrashIcon } from "../../components/icons";
import type { CustomWikiTemplate, CustomWikiTemplateCreate, PageStatus, PageType } from "../../types";
import { PAGE_STATUS_LABEL, PAGE_TYPE_LABEL } from "./pageProps";

const PAGE_TYPES: PageType[] = ["guide", "spec", "decision", "meeting", "reference", "note"];
const PAGE_STATUSES: PageStatus[] = ["draft", "review", "published", "deprecated"];

interface Props {
  open: boolean;
  projectId: string;
  templates: CustomWikiTemplate[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** "현재 문서를 템플릿으로 저장" 시 미리 채울 초안 */
  initialDraft?: CustomWikiTemplateCreate | null;
  onChanged: (next: CustomWikiTemplate[]) => void;
  onUseTemplate?: (tpl: CustomWikiTemplate) => void;
  onClose: () => void;
}

/** MW-47: 프로젝트 커스텀 위키 템플릿 생성·수정·삭제 관리 모달 */
export function WikiTemplateModal({
  open,
  projectId,
  templates,
  canCreate,
  canEdit,
  canDelete,
  initialDraft,
  onChanged,
  onUseTemplate,
  onClose,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [titleTemplate, setTitleTemplate] = useState("");
  const [content, setContent] = useState("");
  const [pageType, setPageType] = useState<PageType | "">("");
  const [status, setStatus] = useState<PageStatus | "">("draft");
  const [tagsText, setTagsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resetForm = (draft?: CustomWikiTemplateCreate | null) => {
    setEditingId(null);
    setName(draft?.name ?? "");
    setDescription(draft?.description ?? "");
    setTitleTemplate(draft?.title_template ?? "");
    setContent(draft?.content ?? "");
    setPageType(draft?.page_type ?? "");
    setStatus(draft?.status ?? "draft");
    setTagsText((draft?.tags ?? []).join(", "));
    setError(null);
  };

  useEffect(() => {
    if (!open) return;
    resetForm(initialDraft);
  }, [open, initialDraft]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const startEdit = (tpl: CustomWikiTemplate) => {
    setEditingId(tpl.id);
    setName(tpl.name);
    setDescription(tpl.description);
    setTitleTemplate(tpl.title_template);
    setContent(tpl.content);
    setPageType(tpl.page_type ?? "");
    setStatus(tpl.status ?? "");
    setTagsText(tpl.tags.join(", "));
    setError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    const payload: CustomWikiTemplateCreate = {
      name: name.trim(),
      description: description.trim(),
      title_template: titleTemplate.trim(),
      content,
      page_type: pageType || null,
      status: status || null,
      tags: tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    };
    try {
      if (editingId) {
        const updated = await wikiApi.updateTemplate(projectId, editingId, payload);
        onChanged(templates.map((t) => (t.id === updated.id ? updated : t)));
      } else {
        const created = await wikiApi.createTemplate(projectId, payload);
        onChanged([...templates, created]);
      }
      resetForm(null);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail) : "템플릿 저장에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (tpl: CustomWikiTemplate) => {
    if (!confirm(`'${tpl.name}' 위키 템플릿을 삭제할까요?`)) return;
    await wikiApi.deleteTemplate(projectId, tpl.id);
    onChanged(templates.filter((t) => t.id !== tpl.id));
    if (editingId === tpl.id) resetForm(null);
  };

  const canSubmit = editingId ? canEdit : canCreate;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="card wiki-tpl-modal"
        role="dialog"
        aria-modal="true"
        aria-label="프로젝트 위키 템플릿 관리"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="quick-head">
          <h3>프로젝트 위키 템플릿 ({templates.length})</h3>
          <button type="button" className="icon-btn" onClick={onClose} title="닫기">
            <CloseIcon size={13} />
          </button>
        </div>

        <div className="wiki-tpl-modal-body">
          <aside className="wiki-tpl-sidebar">
            <div className="wiki-tpl-side-head">
              <span className="muted">저장된 템플릿</span>
              {canCreate && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => resetForm(null)}>
                  + 새로 만들기
                </button>
              )}
            </div>
            {templates.length === 0 ? (
              <p className="muted" style={{ fontSize: 12, padding: "8px 4px" }}>
                아직 커스텀 템플릿이 없습니다.
              </p>
            ) : (
              <div className="wiki-tpl-list">
                {templates.map((tpl) => (
                  <div key={tpl.id} className={`wiki-tpl-row ${editingId === tpl.id ? "is-active" : ""}`}>
                    <button type="button" className="wiki-tpl-row-main" onClick={() => startEdit(tpl)}>
                      <strong>{tpl.name}</strong>
                      {tpl.description && <span className="muted">{tpl.description}</span>}
                    </button>
                    <div className="wiki-tpl-row-actions">
                      {onUseTemplate && canCreate && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          title="이 템플릿으로 문서 생성"
                          onClick={() => {
                            onUseTemplate(tpl);
                            onClose();
                          }}
                        >
                          사용
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          className="icon-btn danger"
                          title="템플릿 삭제"
                          onClick={() => remove(tpl)}
                        >
                          <TrashIcon size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>

          <form className="wiki-tpl-form" onSubmit={submit}>
            <div className="wiki-tpl-form-title">
              {editingId ? "템플릿 수정" : initialDraft ? "현재 문서를 템플릿으로 저장" : "새 템플릿 만들기"}
            </div>
            <div className="wiki-tpl-grid">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="템플릿 이름 (예: 주간 릴리즈 노트)"
                required
                maxLength={100}
              />
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="짧은 설명 (선택)"
                maxLength={200}
              />
            </div>
            <div className="wiki-tpl-grid">
              <input
                value={titleTemplate}
                onChange={(e) => setTitleTemplate(e.target.value)}
                placeholder="기본 문서 제목 (예: 릴리즈 노트 {{date}})"
                maxLength={200}
              />
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="기본 태그 (쉼표 구분, 예: release, ops)"
              />
            </div>
            <div className="wiki-tpl-props">
              <label>
                타입
                <select value={pageType} onChange={(e) => setPageType(e.target.value as PageType | "")}>
                  <option value="">미지정</option>
                  {PAGE_TYPES.map((pt) => (
                    <option key={pt} value={pt}>
                      {PAGE_TYPE_LABEL[pt]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                기본 상태
                <select value={status} onChange={(e) => setStatus(e.target.value as PageStatus | "")}>
                  <option value="">미지정</option>
                  {PAGE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {PAGE_STATUS_LABEL[st]}
                    </option>
                  ))}
                </select>
              </label>
              <span className="muted" style={{ fontSize: 11.5 }}>
                제목·본문에 <code>{"{{date}}"}</code>를 쓰면 생성 시 오늘 날짜로 자동 치환됩니다.
              </span>
            </div>
            <textarea
              rows={9}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="템플릿 Markdown 본문"
            />
            {error && <p className="error">{error}</p>}
            <div className="quick-foot">
              {editingId && (
                <button type="button" className="btn btn-ghost" onClick={() => resetForm(null)}>
                  새 템플릿으로 전환
                </button>
              )}
              <span className="spacer" />
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                닫기
              </button>
              {canSubmit && (
                <button type="submit" className="btn btn-primary" disabled={!name.trim() || busy}>
                  {busy ? "저장 중…" : editingId ? "템플릿 수정" : "템플릿 저장"}
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
