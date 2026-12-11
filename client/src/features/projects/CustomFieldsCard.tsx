import { useEffect, useState, type FormEvent } from "react";
import { projectsApi } from "../../api";
import { ApiError } from "../../api/http";
import { PlusIcon, TrashIcon } from "../../components/icons";
import type { CustomFieldDef, CustomFieldKind, Project } from "../../types";

const KIND_LABELS: Record<CustomFieldKind, string> = {
  select: "선택 (드롭다운)",
  text: "텍스트",
  number: "숫자",
};

/** MW-52: 프로젝트별 경량 커스텀 필드 설정 카드 (선택·텍스트·숫자, 최대 5개) */
export function CustomFieldsCard({ project, onSaved }: { project: Project; onSaved: () => Promise<void> | void }) {
  const [fields, setFields] = useState<CustomFieldDef[]>(project.custom_fields ?? []);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CustomFieldKind>("select");
  const [optionsText, setOptionsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFields(project.custom_fields ?? []);
  }, [project.id, project.custom_fields]);

  const persist = async (next: CustomFieldDef[], msg: string) => {
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const updated = await projectsApi.saveCustomFields(project.id, next);
      setFields(updated.custom_fields ?? next);
      await onSaved();
      setNotice(msg);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail) : "커스텀 필드 저장에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  };

  const addField = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || fields.length >= 5) return;
    const key =
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "") || `field_${fields.length + 1}`;
    const options =
      kind === "select"
        ? optionsText
            .split(",")
            .map((o) => o.trim())
            .filter(Boolean)
        : [];
    if (kind === "select" && options.length === 0) {
      setError("선택(드롭다운) 필드는 쉼표로 구분된 옵션을 1개 이상 입력하세요.");
      return;
    }
    const next: CustomFieldDef[] = [
      ...fields,
      { id: "", key, name: name.trim(), kind, options },
    ];
    await persist(next, `커스텀 필드 '${name.trim()}' 을(를) 추가했습니다.`);
    setName("");
    setOptionsText("");
  };

  const removeField = async (id: string, fieldName: string) => {
    if (!confirm(`커스텀 필드 '${fieldName}' 을(를) 삭제할까요?`)) return;
    await persist(
      fields.filter((f) => f.id !== id),
      `커스텀 필드 '${fieldName}' 을(를) 삭제했습니다.`,
    );
  };

  return (
    <div className="card" style={{ padding: 16 }}>
      <div className="section-head" style={{ marginBottom: 10 }}>
        <h3 style={{ margin: 0 }}>경량 커스텀 필드 ({fields.length}/5)</h3>
        <span className="muted" style={{ fontSize: 12 }}>
          일감 상세·카드에 표시되며 선택형 필드는 보드 필터에 자동 연동됩니다
        </span>
      </div>
      {notice && <p className="alert tone-done" style={{ marginBottom: 8 }}>{notice}</p>}
      {error && <p className="error" style={{ marginBottom: 8 }}>{error}</p>}

      {fields.length === 0 ? (
        <p className="muted" style={{ fontSize: 13 }}>
          설정된 커스텀 필드가 없습니다. (최대 5개)
        </p>
      ) : (
        <div className="rows" style={{ marginBottom: 12 }}>
          {fields.map((f) => (
            <div key={f.id || f.key} className="row" style={{ gap: 10 }}>
              <span className="pill">{KIND_LABELS[f.kind]}</span>
              <span className="row-main">
                <span className="row-title">
                  {f.name} <code className="muted" style={{ fontSize: 11 }}>{f.key}</code>
                </span>
                {f.kind === "select" && f.options.length > 0 && (
                  <span className="row-meta">옵션: {f.options.join(" · ")}</span>
                )}
              </span>
              <button
                type="button"
                className="icon-btn danger"
                disabled={saving}
                title="필드 삭제"
                onClick={() => removeField(f.id, f.name)}
              >
                <TrashIcon size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {fields.length < 5 && (
        <form className="auto-form" onSubmit={addField}>
          <div className="auto-grid">
            <label>
              <span>필드 이름</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="예: 환경, 고객사, 영향도" required />
            </label>
            <label>
              <span>형식</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as CustomFieldKind)}>
                <option value="select">선택 (드롭다운 · 필터 연동)</option>
                <option value="text">텍스트</option>
                <option value="number">숫자</option>
              </select>
            </label>
            {kind === "select" && (
              <label>
                <span>선택 옵션 (쉼표 구분)</span>
                <input value={optionsText} onChange={(e) => setOptionsText(e.target.value)} placeholder="예: Prod, Staging, Dev" />
              </label>
            )}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <span className="spacer" />
            <button type="submit" className="btn btn-primary" disabled={saving || !name.trim()}>
              <PlusIcon size={11} /> 커스텀 필드 추가
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
