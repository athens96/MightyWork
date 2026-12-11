import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { automationApi } from "../../api";
import { ApiError } from "../../api/http";
import { PlusIcon, TrashIcon } from "../../components/icons";
import {
  ACTION_LABELS,
  formatAutomationSummary,
  formatRecurringSchedule,
  PRIORITY_LABELS,
  STAGE_LABELS,
  TRIGGER_LABELS,
  WEEKDAY_LABELS,
} from "../../lib/automationFormat";
import { timeAgo, todayYmd } from "../../lib/time";
import type {
  AutomationAction,
  AutomationLog,
  AutomationRule,
  AutomationTrigger,
  Member,
  PipelineStage,
  Priority,
  RecurringFrequency,
  RecurringTaskRule,
} from "../../types";

interface Props {
  projectId: string;
  projectKey: string;
  members: Member[];
  canEdit: boolean;
}

/** MW-50: 반복 일감(Recurring Tasks) + 경량 If-Then 자동화 규칙 + 실행 로그 패널 */
export function AutomationPanel({ projectId, projectKey, members, canEdit }: Props) {
  const [recurring, setRecurring] = useState<RecurringTaskRule[]>([]);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [logs, setLogs] = useState<AutomationLog[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  // 반복 일감 생성 폼 상태
  const [recName, setRecName] = useState("");
  const [recTitle, setRecTitle] = useState("");
  const [recFreq, setRecFreq] = useState<RecurringFrequency>("weekly");
  const [recInterval, setRecInterval] = useState(1);
  const [recDow, setRecDow] = useState<number>(0);
  const [recDom, setRecDom] = useState<number>(1);
  const [recNextDate, setRecNextDate] = useState(todayYmd());
  const [recStage, setRecStage] = useState<PipelineStage>("todo");
  const [recPriority, setRecPriority] = useState<Priority>("medium");
  const [recAssignee, setRecAssignee] = useState("");
  const [recTags, setRecTags] = useState("");
  const [recCheck, setRecCheck] = useState("");

  // If-Then 자동화 생성 폼 상태
  const [autoName, setAutoName] = useState("");
  const [autoTrigger, setAutoTrigger] = useState<AutomationTrigger>("all_subtasks_done");
  const [autoTriggerVal, setAutoTriggerVal] = useState("review");
  const [autoAction, setAutoAction] = useState<AutomationAction>("move_stage");
  const [autoActionVal, setAutoActionVal] = useState("review");

  const activeUsers = useMemo(
    () => members.flatMap((m) => (m.user ? [m.user] : [])),
    [members],
  );
  const userNameById = useMemo(
    () => new Map(activeUsers.map((u) => [u.id, u.name || u.email])),
    [activeUsers],
  );

  const reload = useCallback(async () => {
    const [recList, ruleList, logList] = await Promise.all([
      automationApi.listRecurring(projectId),
      automationApi.listRules(projectId),
      automationApi.logs(projectId),
    ]);
    setRecurring(recList);
    setRules(ruleList);
    setLogs(logList);
  }, [projectId]);

  useEffect(() => {
    reload().catch(() => {});
  }, [reload]);

  const handleTriggerChange = (next: AutomationTrigger) => {
    setAutoTrigger(next);
    if (next === "task_stage_changed") setAutoTriggerVal("review");
    else if (next === "task_tag_added") setAutoTriggerVal("bug");
    else setAutoTriggerVal("");
  };

  const handleActionChange = (next: AutomationAction) => {
    setAutoAction(next);
    if (next === "move_stage") setAutoActionVal("review");
    else if (next === "assign_user") setAutoActionVal(activeUsers[0]?.id ?? "");
    else if (next === "add_tag") setAutoActionVal("escalated");
    else if (next === "set_priority") setAutoActionVal("high");
  };

  const createRecurring = async (e: FormEvent) => {
    e.preventDefault();
    if (!recName.trim() || !recTitle.trim()) return;
    setNotice(null);
    setError(null);
    try {
      const created = await automationApi.createRecurring(projectId, {
        name: recName.trim(),
        title_template: recTitle.trim(),
        frequency: recFreq,
        interval: Math.max(1, recInterval),
        day_of_week: recFreq === "weekly" ? recDow : null,
        day_of_month: recFreq === "monthly" ? recDom : null,
        next_run_date: recNextDate || todayYmd(),
        stage: recStage,
        priority: recPriority,
        assignee_id: recAssignee || null,
        tags: recTags.split(",").map((s) => s.trim()).filter(Boolean),
        checklist: recCheck.split("\n").map((s) => s.trim()).filter(Boolean),
      });
      setRecurring((prev) => [...prev, created]);
      setRecName("");
      setRecTitle("");
      setRecTags("");
      setRecCheck("");
      setNotice(`반복 일감 '${created.name}' 을 추가했습니다.`);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail) : "반복 일감 저장에 실패했습니다.");
    }
  };

  const toggleRecurring = async (r: RecurringTaskRule) => {
    const updated = await automationApi.updateRecurring(projectId, r.id, { enabled: !r.enabled });
    setRecurring((prev) => prev.map((x) => (x.id === r.id ? updated : x)));
  };

  const runNow = async (r: RecurringTaskRule) => {
    setRunningId(r.id);
    setNotice(null);
    setError(null);
    try {
      const createdTask = await automationApi.runRecurringNow(projectId, r.id);
      setNotice(`반복 일감 ${projectKey}-${createdTask.number} '${createdTask.title}' 을 생성했습니다.`);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail) : "반복 일감 즉시 실행에 실패했습니다.");
    } finally {
      setRunningId(null);
    }
  };

  const removeRecurring = async (r: RecurringTaskRule) => {
    if (!confirm(`반복 일감 규칙 '${r.name}' 을 삭제할까요?`)) return;
    await automationApi.removeRecurring(projectId, r.id);
    setRecurring((prev) => prev.filter((x) => x.id !== r.id));
  };

  const createRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!autoName.trim() || !autoActionVal.trim()) return;
    setNotice(null);
    setError(null);
    try {
      const created = await automationApi.createRule(projectId, {
        name: autoName.trim(),
        trigger: autoTrigger,
        trigger_value:
          autoTrigger === "task_stage_changed" || autoTrigger === "task_tag_added"
            ? autoTriggerVal.trim() || null
            : null,
        action: autoAction,
        action_value: autoActionVal.trim(),
      });
      setRules((prev) => [...prev, created]);
      setAutoName("");
      setNotice(`자동화 규칙 '${created.name}' 을 추가했습니다.`);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail) : "자동화 규칙 저장에 실패했습니다.");
    }
  };

  const toggleRule = async (r: AutomationRule) => {
    const updated = await automationApi.updateRule(projectId, r.id, { enabled: !r.enabled });
    setRules((prev) => prev.map((x) => (x.id === r.id ? updated : x)));
  };

  const removeRule = async (r: AutomationRule) => {
    if (!confirm(`자동화 규칙 '${r.name}' 을 삭제할까요?`)) return;
    await automationApi.removeRule(projectId, r.id);
    setRules((prev) => prev.filter((x) => x.id !== r.id));
  };

  return (
    <div className="kb-section">
      {notice && <p className="alert tone-done">{notice}</p>}
      {error && <p className="error">{error}</p>}

      {/* 1. 반복 일감 (Recurring Tasks) */}
      <div className="card" style={{ padding: 16 }}>
        <div className="section-head" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>반복 일감 (Recurring Tasks)</h3>
          <span className="muted" style={{ fontSize: 12 }}>
            정기 배포·점검·회고 일감을 스케줄에 따라 자동 생성 (제목에 <code>{"{{date}}"}</code> 치환 지원)
          </span>
        </div>

        {recurring.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            등록된 반복 일감 규칙이 없습니다.
          </p>
        ) : (
          <div className="rows" style={{ marginBottom: 14 }}>
            {recurring.map((r) => (
              <div key={r.id} className="row" style={{ gap: 10 }}>
                <span className={`pill ${r.enabled ? "tone-done" : "tone-idle"}`}>
                  {r.enabled ? "활성" : "일시중지"}
                </span>
                <span className="row-main">
                  <span className="row-title">
                    {r.name} <span className="muted">· {r.title_template}</span>
                  </span>
                  <span className="row-meta">
                    {formatRecurringSchedule(r)} · 다음 실행: {r.next_run_date} · 누적 {r.run_count}회
                    {r.assignee_id ? ` · 담당: ${userNameById.get(r.assignee_id) ?? "미지정"}` : ""}
                  </span>
                </span>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={runningId === r.id}
                      onClick={() => runNow(r)}
                      title="지금 바로 일감 1건 생성"
                    >
                      {runningId === r.id ? "실행 중…" : "지금 실행"}
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => toggleRecurring(r)}>
                      {r.enabled ? "중지" : "활성화"}
                    </button>
                    <button type="button" className="icon-btn danger" onClick={() => removeRecurring(r)} title="삭제">
                      <TrashIcon size={12} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {canEdit && (
          <form className="auto-form" onSubmit={createRecurring}>
            <div className="auto-grid">
              <label>
                <span>규칙 이름</span>
                <input value={recName} onChange={(e) => setRecName(e.target.value)} placeholder="예: 주간 배포 점검" required />
              </label>
              <label>
                <span>생성될 일감 제목</span>
                <input
                  value={recTitle}
                  onChange={(e) => setRecTitle(e.target.value)}
                  placeholder="예: [정기] 주간 서버 점검 ({{date}})"
                  required
                />
              </label>
              <label>
                <span>반복 주기</span>
                <div className="row" style={{ gap: 6 }}>
                  <select value={recFreq} onChange={(e) => setRecFreq(e.target.value as RecurringFrequency)}>
                    <option value="daily">매일</option>
                    <option value="weekly">매주</option>
                    <option value="monthly">매월</option>
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={52}
                    style={{ width: 64 }}
                    value={recInterval}
                    onChange={(e) => setRecInterval(Number(e.target.value) || 1)}
                    title="간격"
                  />
                  {recFreq === "weekly" && (
                    <select value={recDow} onChange={(e) => setRecDow(Number(e.target.value))}>
                      {WEEKDAY_LABELS.map((d, idx) => (
                        <option key={d} value={idx}>
                          {d}요일
                        </option>
                      ))}
                    </select>
                  )}
                  {recFreq === "monthly" && (
                    <input
                      type="number"
                      min={1}
                      max={28}
                      style={{ width: 68 }}
                      value={recDom}
                      onChange={(e) => setRecDom(Number(e.target.value) || 1)}
                      title="매월 며칠"
                    />
                  )}
                </div>
              </label>
              <label>
                <span>다음 실행일</span>
                <input type="date" value={recNextDate} onChange={(e) => setRecNextDate(e.target.value)} />
              </label>
              <label>
                <span>초기 단계 / 우선순위</span>
                <div className="row" style={{ gap: 6 }}>
                  <select value={recStage} onChange={(e) => setRecStage(e.target.value as PipelineStage)}>
                    {Object.entries(STAGE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <select value={recPriority} onChange={(e) => setRecPriority(e.target.value as Priority)}>
                    {Object.entries(PRIORITY_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
              <label>
                <span>기본 담당자</span>
                <select value={recAssignee} onChange={(e) => setRecAssignee(e.target.value)}>
                  <option value="">미지정</option>
                  {activeUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name || u.email}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>레이블 (쉼표 구분)</span>
                <input value={recTags} onChange={(e) => setRecTags(e.target.value)} placeholder="ops, weekly" />
              </label>
              <label>
                <span>기본 체크리스트 (줄바꿈 구분)</span>
                <input value={recCheck} onChange={(e) => setRecCheck(e.target.value)} placeholder="백업 확인" />
              </label>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <span className="spacer" />
              <button type="submit" className="btn btn-primary" disabled={!recName.trim() || !recTitle.trim()}>
                <PlusIcon size={11} /> 반복 일감 추가
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 2. 경량 If-Then 자동화 규칙 */}
      <div className="card" style={{ padding: 16 }}>
        <div className="section-head" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>경량 If-Then 자동화 규칙</h3>
          <span className="muted" style={{ fontSize: 12 }}>
            하위 일감 전원 완료 시 상위 자동 이동 · 긴급 일감 자동 배정 등
          </span>
        </div>

        {rules.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            등록된 자동화 규칙이 없습니다.
          </p>
        ) : (
          <div className="rows" style={{ marginBottom: 14 }}>
            {rules.map((r) => (
              <div key={r.id} className="row" style={{ gap: 10 }}>
                <span className={`pill ${r.enabled ? "tone-run" : "tone-idle"}`}>
                  {r.enabled ? "활성" : "중지"}
                </span>
                <span className="row-main">
                  <span className="row-title">{r.name}</span>
                  <span className="row-meta">
                    {formatAutomationSummary(r, userNameById)} · 실행 {r.run_count}회
                    {r.last_run_at ? ` (최근 ${timeAgo(r.last_run_at)})` : ""}
                  </span>
                </span>
                {canEdit && (
                  <>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => toggleRule(r)}>
                      {r.enabled ? "중지" : "활성화"}
                    </button>
                    <button type="button" className="icon-btn danger" onClick={() => removeRule(r)} title="삭제">
                      <TrashIcon size={12} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {canEdit && (
          <form className="auto-form" onSubmit={createRule}>
            <div className="auto-grid">
              <label>
                <span>규칙 이름</span>
                <input
                  value={autoName}
                  onChange={(e) => setAutoName(e.target.value)}
                  placeholder="예: 하위 완료 시 상위 리뷰로 이동"
                  required
                />
              </label>
              <label>
                <span>IF (조건)</span>
                <select value={autoTrigger} onChange={(e) => handleTriggerChange(e.target.value as AutomationTrigger)}>
                  {Object.entries(TRIGGER_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {autoTrigger === "task_stage_changed" && (
                <label>
                  <span>대상 단계</span>
                  <select value={autoTriggerVal} onChange={(e) => setAutoTriggerVal(e.target.value)}>
                    {Object.entries(STAGE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {autoTrigger === "task_tag_added" && (
                <label>
                  <span>대상 레이블</span>
                  <input value={autoTriggerVal} onChange={(e) => setAutoTriggerVal(e.target.value)} placeholder="예: bug" />
                </label>
              )}
              <label>
                <span>THEN (동작)</span>
                <select value={autoAction} onChange={(e) => handleActionChange(e.target.value as AutomationAction)}>
                  {Object.entries(ACTION_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>동작 값</span>
                {autoAction === "move_stage" ? (
                  <select value={autoActionVal} onChange={(e) => setAutoActionVal(e.target.value)}>
                    {Object.entries(STAGE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                ) : autoAction === "assign_user" ? (
                  <select value={autoActionVal} onChange={(e) => setAutoActionVal(e.target.value)}>
                    <option value="">담당자 선택…</option>
                    {activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name || u.email}
                      </option>
                    ))}
                  </select>
                ) : autoAction === "set_priority" ? (
                  <select value={autoActionVal} onChange={(e) => setAutoActionVal(e.target.value)}>
                    {Object.entries(PRIORITY_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input value={autoActionVal} onChange={(e) => setAutoActionVal(e.target.value)} placeholder="예: escalated" />
                )}
              </label>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <span className="spacer" />
              <button type="submit" className="btn btn-primary" disabled={!autoName.trim() || !autoActionVal.trim()}>
                <PlusIcon size={11} /> 자동화 규칙 추가
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 3. 실행 로그 */}
      <div className="card" style={{ padding: 16 }}>
        <div className="section-head" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>실행 로그 ({logs.length})</h3>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => reload()}>
            새로고침
          </button>
        </div>
        {logs.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            아직 자동화·반복 일감 실행 기록이 없습니다.
          </p>
        ) : (
          <div className="rows">
            {logs.map((l) => (
              <div key={l.id} className="row" style={{ gap: 10 }}>
                <span className={`pill ${l.rule_kind === "recurring" ? "tone-done" : "tone-run"}`}>
                  {l.rule_kind === "recurring" ? "반복" : "자동화"}
                </span>
                <Link to={`/projects/${projectId}/tasks/${l.task_id}`} className="key-badge">
                  {l.task_key}
                </Link>
                <span className="row-main">
                  <span className="row-title">{l.summary}</span>
                  <span className="row-meta">
                    규칙: {l.rule_name} · {timeAgo(l.created_at)}
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
