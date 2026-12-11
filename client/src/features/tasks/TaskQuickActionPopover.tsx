import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Avatar } from "../../components/Avatar";
import { nextMondayYmd, offsetLocalYmd } from "../../lib/undoToast";
import type { PipelineStage, PipelineStageInfo, Priority, Task, TaskUpdate, User } from "../../types";
import { PRIORITY_LABEL, PRIORITY_TONE, STAGE_TONE } from "./tones";

export type QuickActionKind = "stage" | "priority" | "assignee" | "tags" | "version" | "due";

const KIND_TITLE: Record<QuickActionKind, string> = {
  stage: "단계 변경 (S)",
  priority: "우선순위 변경 (P)",
  assignee: "담당자 지정 (A)",
  tags: "레이블 편집 (L)",
  version: "버전 지정 (V)",
  due: "마감일 변경 (D)",
};

const PRIORITIES: Priority[] = ["urgent", "high", "medium", "low"];

interface Props {
  kind: QuickActionKind;
  task: Task;
  taskKey: string;
  anchorRect: DOMRect | null;
  stages: PipelineStageInfo[];
  users: User[];
  meId?: string;
  allTags: string[];
  allVersions: string[];
  onApply: (patch: TaskUpdate) => Promise<void> | void;
  onClose: () => void;
}

/**
 * Linear 스타일 보드·리스트 즉시 단축키 퀵 액션 팝오버 (S/P/A/L/V/D).
 * 상세 패널을 열지 않고 숫자 키(1~6)·화살표·Enter·검색으로 바로 속성을 변경한다.
 */
export function TaskQuickActionPopover({
  kind,
  task,
  taskKey,
  anchorRect,
  stages,
  users,
  meId,
  allTags,
  allVersions,
  onApply,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [customDate, setCustomDate] = useState(task.due_date ?? "");
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery("");
    setActiveIdx(0);
    setCustomDate(task.due_date ?? "");
  }, [kind, task.id, task.due_date]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...users].sort((a, b) => (a.id === meId ? -1 : b.id === meId ? 1 : (a.name || a.email).localeCompare(b.name || b.email)));
    return q ? sorted.filter((u) => (u.name || "").toLowerCase().includes(q) || u.email.toLowerCase().includes(q)) : sorted;
  }, [users, meId, query]);

  const filteredTags = useMemo(() => {
    const q = query.trim().toLowerCase();
    const merged = [...new Set([...task.tags, ...allTags])].sort((a, b) => a.localeCompare(b));
    return q ? merged.filter((t) => t.toLowerCase().includes(q)) : merged;
  }, [task.tags, allTags, query]);

  const filteredVersions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? allVersions.filter((v) => v.toLowerCase().includes(q)) : allVersions;
  }, [allVersions, query]);

  const duePresets = useMemo(
    () => [
      { label: "오늘", value: offsetLocalYmd(0) },
      { label: "내일", value: offsetLocalYmd(1) },
      { label: "3일 뒤", value: offsetLocalYmd(3) },
      { label: "다음 주 월요일", value: nextMondayYmd() },
      { label: "마감일 해제", value: null as string | null },
    ],
    [],
  );

  const commit = (patch: TaskUpdate, keepOpen = false) => {
    void onApply(patch);
    if (!keepOpen) onClose();
  };

  // 숫자 단축키 + 화살표/Enter/Esc 처리
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      const inInput = e.target instanceof HTMLInputElement;
      if (kind === "stage") {
        const n = Number(e.key);
        if (!inInput && n >= 1 && n <= stages.length) {
          e.preventDefault();
          commit({ stage: stages[n - 1].key });
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIdx((i) => (i + 1) % stages.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIdx((i) => (i - 1 + stages.length) % stages.length);
        } else if (e.key === "Enter" && stages[activeIdx]) {
          e.preventDefault();
          commit({ stage: stages[activeIdx].key });
        }
      } else if (kind === "priority") {
        const n = Number(e.key);
        if (!inInput && n >= 1 && n <= PRIORITIES.length) {
          e.preventDefault();
          commit({ priority: PRIORITIES[n - 1] });
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIdx((i) => (i + 1) % PRIORITIES.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIdx((i) => (i - 1 + PRIORITIES.length) % PRIORITIES.length);
        } else if (e.key === "Enter" && PRIORITIES[activeIdx]) {
          e.preventDefault();
          commit({ priority: PRIORITIES[activeIdx] });
        }
      } else if (kind === "assignee") {
        const total = filteredUsers.length + 1; // +1: 미지정
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIdx((i) => (i + 1) % total);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIdx((i) => (i - 1 + total) % total);
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (activeIdx === 0) commit({ assignee_id: null });
          else if (filteredUsers[activeIdx - 1]) commit({ assignee_id: filteredUsers[activeIdx - 1].id });
        }
      } else if (kind === "due" && !inInput) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIdx((i) => (i + 1) % duePresets.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIdx((i) => (i - 1 + duePresets.length) % duePresets.length);
        } else if (e.key === "Enter" && duePresets[activeIdx]) {
          e.preventDefault();
          commit({ due_date: duePresets[activeIdx].value });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [kind, stages, filteredUsers, duePresets, activeIdx, onClose]);

  const POP_W = 268;
  const POP_H = 300;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  let left = Math.round((vw - POP_W) / 2);
  let top = Math.round(vh * 0.24);
  if (anchorRect) {
    left = Math.max(12, Math.min(anchorRect.left, vw - POP_W - 12));
    top = anchorRect.bottom + POP_H > vh - 12 ? Math.max(12, anchorRect.top - POP_H + 40) : anchorRect.bottom + 6;
  }

  const toggleTag = (tag: string) => {
    const has = task.tags.includes(tag);
    const next = has ? task.tags.filter((t) => t !== tag) : [...task.tags, tag];
    commit({ tags: next }, true);
  };

  return createPortal(
    <div
      ref={popRef}
      className="quick-action-pop"
      style={{ left, top, width: POP_W }}
      role="dialog"
      aria-label={`${taskKey} ${KIND_TITLE[kind]}`}
    >
      <div className="quick-action-head">
        <span className="key-badge">{taskKey}</span>
        <strong>{KIND_TITLE[kind]}</strong>
        <span className="spacer" />
        <kbd>ESC</kbd>
      </div>

      {kind === "stage" && (
        <div className="quick-action-list">
          {stages.map((s, idx) => (
            <button
              key={s.key}
              type="button"
              className={`quick-action-item ${idx === activeIdx ? "is-active" : ""} ${task.stage === s.key ? "is-current" : ""}`}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => commit({ stage: s.key as PipelineStage })}
            >
              <kbd>{idx + 1}</kbd>
              <span className={`pill ${s.color || STAGE_TONE[s.key]}`}>{s.label}</span>
              <span className="spacer" />
              {task.stage === s.key && <span className="muted">✓</span>}
            </button>
          ))}
        </div>
      )}

      {kind === "priority" && (
        <div className="quick-action-list">
          {PRIORITIES.map((p, idx) => (
            <button
              key={p}
              type="button"
              className={`quick-action-item ${idx === activeIdx ? "is-active" : ""} ${task.priority === p ? "is-current" : ""}`}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => commit({ priority: p })}
            >
              <kbd>{idx + 1}</kbd>
              <span className={`pill ${PRIORITY_TONE[p]}`}>{PRIORITY_LABEL[p]}</span>
              <span className="spacer" />
              {task.priority === p && <span className="muted">✓</span>}
            </button>
          ))}
        </div>
      )}

      {kind === "assignee" && (
        <>
          <input
            className="quick-action-input"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder="이름·이메일 검색…"
          />
          <div className="quick-action-list">
            <button
              type="button"
              className={`quick-action-item ${activeIdx === 0 ? "is-active" : ""} ${!task.assignee_id ? "is-current" : ""}`}
              onMouseEnter={() => setActiveIdx(0)}
              onClick={() => commit({ assignee_id: null })}
            >
              <span className="muted">담당자 없음</span>
              <span className="spacer" />
              {!task.assignee_id && <span className="muted">✓</span>}
            </button>
            {filteredUsers.map((u, idx) => (
              <button
                key={u.id}
                type="button"
                className={`quick-action-item ${idx + 1 === activeIdx ? "is-active" : ""} ${task.assignee_id === u.id ? "is-current" : ""}`}
                onMouseEnter={() => setActiveIdx(idx + 1)}
                onClick={() => commit({ assignee_id: u.id })}
              >
                <Avatar user={u} size={18} />
                <span>
                  {u.name || u.email}
                  {u.id === meId ? " (나)" : ""}
                </span>
                <span className="spacer" />
                {task.assignee_id === u.id && <span className="muted">✓</span>}
              </button>
            ))}
          </div>
        </>
      )}

      {kind === "tags" && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const clean = query.trim();
              if (!clean) return;
              if (!task.tags.includes(clean)) commit({ tags: [...task.tags, clean] }, true);
              setQuery("");
            }}
          >
            <input
              className="quick-action-input"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="레이블 검색 또는 새 레이블 입력 후 Enter"
            />
          </form>
          <div className="quick-action-list">
            {filteredTags.map((t) => {
              const on = task.tags.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  className={`quick-action-item ${on ? "is-current" : ""}`}
                  onClick={() => toggleTag(t)}
                >
                  <input type="checkbox" checked={on} readOnly tabIndex={-1} />
                  <span className="tag">{t}</span>
                </button>
              );
            })}
            {query.trim() && !filteredTags.some((t) => t.toLowerCase() === query.trim().toLowerCase()) && (
              <button
                type="button"
                className="quick-action-item is-active"
                onClick={() => {
                  commit({ tags: [...task.tags, query.trim()] }, true);
                  setQuery("");
                }}
              >
                <span>+ '{query.trim()}' 레이블 추가</span>
              </button>
            )}
          </div>
        </>
      )}

      {kind === "version" && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const v = query.trim();
              if (v) commit({ version: v });
            }}
          >
            <input
              className="quick-action-input mono"
              autoFocus
              value={query}
              maxLength={40}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="버전 입력 후 Enter (예: v0.2.0)"
            />
          </form>
          <div className="quick-action-list">
            <button
              type="button"
              className={`quick-action-item ${!task.version ? "is-current" : ""}`}
              onClick={() => commit({ version: null })}
            >
              <span className="muted">버전 없음 (해제)</span>
              <span className="spacer" />
              {!task.version && <span className="muted">✓</span>}
            </button>
            {filteredVersions.map((v) => (
              <button
                key={v}
                type="button"
                className={`quick-action-item ${task.version === v ? "is-current" : ""}`}
                onClick={() => commit({ version: v })}
              >
                <span className="version-badge">{v}</span>
                <span className="spacer" />
                {task.version === v && <span className="muted">✓</span>}
              </button>
            ))}
          </div>
        </>
      )}

      {kind === "due" && (
        <div className="quick-action-list">
          {duePresets.map((p, idx) => (
            <button
              key={p.label}
              type="button"
              className={`quick-action-item ${idx === activeIdx ? "is-active" : ""} ${task.due_date === p.value ? "is-current" : ""}`}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => commit({ due_date: p.value })}
            >
              <span>{p.label}</span>
              <span className="spacer" />
              <span className="muted mono">{p.value ?? "—"}</span>
            </button>
          ))}
          <div className="quick-action-date">
            <input
              type="date"
              value={customDate}
              onChange={(e) => {
                setCustomDate(e.target.value);
                commit({ due_date: e.target.value || null });
              }}
              aria-label="직접 마감일 선택"
            />
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
