import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { membersApi, milestonesApi, projectsApi } from "../../api";
import { ApiError } from "../../api/http";
import { Avatar } from "../../components/Avatar";
import { TrashIcon } from "../../components/icons";
import { useAuth } from "../../auth/AuthContext";
import { can as canDo } from "../../lib/permissions";
import { timeAgo } from "../../lib/time";
import type { Milestone, Project, ProjectStatusUpdate, PulseHealth, User } from "../../types";

const Markdown = lazy(() => import("../../components/Markdown").then((m) => ({ default: m.Markdown })));

const HEALTH_META: Record<PulseHealth, { label: string; tone: string; dot: string }> = {
  on_track: { label: "순조로움", tone: "tone-done", dot: "●" },
  at_risk: { label: "주의 필요", tone: "tone-wait", dot: "▲" },
  off_track: { label: "지연 · 위험", tone: "tone-err", dot: "■" },
};

/** MW-52: Linear 스타일 프로젝트 상태 업데이트 (Pulse) — 주간 현황 + 완료 일감 자동 요약 + Slack/Discord 웹훅 발행 */
export function PulseSection({ project }: { project: Project }) {
  const { user: me } = useAuth();
  const canCreate = canDo(project, "create");
  const canDelete = canDo(project, "delete");

  const [updates, setUpdates] = useState<ProjectStatusUpdate[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState<PulseHealth>("on_track");
  const [milestoneId, setMilestoneId] = useState("");
  const [daysWindow, setDaysWindow] = useState(7);
  const [summary, setSummary] = useState("");
  const [sendWebhook, setSendWebhook] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [uList, mList, memList] = await Promise.all([
        projectsApi.listUpdates(project.id),
        milestonesApi.list(project.id),
        membersApi.list(project.id),
      ]);
      setUpdates(uList);
      setMilestones(mList);
      setUsers(memList.flatMap((m) => (m.user ? [m.user] : [])));
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const usersById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const msById = useMemo(() => new Map(milestones.map((m) => [m.id, m])), [milestones]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!summary.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await projectsApi.createUpdate(project.id, {
        health,
        milestone_id: milestoneId || null,
        summary: summary.trim(),
        days_window: daysWindow,
        send_webhook: sendWebhook,
      });
      setUpdates((prev) => [created, ...prev]);
      setSummary("");
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail) : "상태 업데이트 발행에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (u: ProjectStatusUpdate) => {
    if (!confirm("이 상태 업데이트 기록을 삭제할까요?")) return;
    await projectsApi.removeUpdate(project.id, u.id);
    setUpdates((prev) => prev.filter((x) => x.id !== u.id));
  };

  const latest = updates[0];

  return (
    <div className="pulse-section">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16 }}>프로젝트 상태 업데이트 (Pulse)</h2>
          <p className="muted" style={{ margin: "2px 0 0", fontSize: 12.5 }}>
            주간 진행 현황을 순조로움·주의·지연으로 기록하면 최근 완료 일감 요약이 자동 첨부됩니다.
          </p>
        </div>
        {latest && (
          <span className={`pill ${HEALTH_META[latest.health].tone}`} style={{ fontSize: 12.5, padding: "4px 10px" }}>
            최근 상태: {HEALTH_META[latest.health].dot} {HEALTH_META[latest.health].label}
          </span>
        )}
      </div>

      {canCreate && (
        <form className="card pulse-composer" onSubmit={submit}>
          {error && <p className="error" style={{ margin: "0 0 8px" }}>{error}</p>}
          <div className="pulse-composer-top">
            <div className="segment" role="group" aria-label="프로젝트 상태 선택">
              {(["on_track", "at_risk", "off_track"] as PulseHealth[]).map((h) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={health === h}
                  className={health === h ? HEALTH_META[h].tone : undefined}
                  onClick={() => setHealth(h)}
                >
                  {HEALTH_META[h].dot} {HEALTH_META[h].label}
                </button>
              ))}
            </div>
            {milestones.length > 0 && (
              <select
                className="filter-select"
                value={milestoneId}
                onChange={(e) => setMilestoneId(e.target.value)}
                aria-label="대상 마일스톤"
              >
                <option value="">프로젝트 전체</option>
                {milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    마일스톤: {m.name}
                  </option>
                ))}
              </select>
            )}
            <select
              className="filter-select"
              value={daysWindow}
              onChange={(e) => setDaysWindow(Number(e.target.value))}
              aria-label="완료 집계 기간"
            >
              <option value={7}>최근 7일 완료 요약</option>
              <option value={14}>최근 14일 완료 요약</option>
              <option value={30}>최근 30일 완료 요약</option>
            </select>
          </div>
          <textarea
            rows={4}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="이번 주 핵심 성과, 리스크, 다음 주 계획을 Markdown으로 작성하세요…"
            required
          />
          <div className="row" style={{ gap: 12, marginTop: 8 }}>
            <label className="kind-toggle" style={{ fontSize: 12.5 }}>
              <input type="checkbox" checked={sendWebhook} onChange={(e) => setSendWebhook(e.target.checked)} />
              등록된 Slack/Discord 웹훅으로 함께 발행
            </label>
            <span className="spacer" />
            <button type="submit" className="btn btn-primary" disabled={!summary.trim() || busy}>
              {busy ? "발행 중…" : "상태 업데이트 발행"}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="empty">불러오는 중…</div>
      ) : updates.length === 0 ? (
        <div className="card empty">아직 발행된 상태 업데이트가 없습니다.</div>
      ) : (
        <div className="pulse-feed">
          {updates.map((u) => {
            const author = usersById.get(u.author_id);
            const ms = u.milestone_id ? msById.get(u.milestone_id) : undefined;
            const meta = HEALTH_META[u.health];
            return (
              <article key={u.id} className="card pulse-card">
                <header className="pulse-card-head">
                  <span className={`pill ${meta.tone}`}>
                    {meta.dot} {meta.label}
                  </span>
                  {ms && <span className="pill">◆ {ms.name}</span>}
                  {u.webhook_sent && <span className="pill tone-run">웹훅 발행됨</span>}
                  <span className="spacer" />
                  <span className="pulse-author">
                    <Avatar user={author} size={18} />
                    <span>{author?.name || author?.email || "멤버"}</span>
                    <span className="muted">· {timeAgo(u.created_at)}</span>
                  </span>
                  {(u.author_id === me?.id || canDelete) && (
                    <button type="button" className="icon-btn danger" title="삭제" onClick={() => remove(u)}>
                      <TrashIcon size={12} />
                    </button>
                  )}
                </header>
                <div className="pulse-card-body">
                  <Suspense fallback={<p>{u.summary}</p>}>
                    <Markdown>{u.summary}</Markdown>
                  </Suspense>
                </div>
                <footer className="pulse-card-foot">
                  <span className="pill tone-done">완료 {u.completed_count}건</span>
                  <span className="pill tone-run">진행 중 {u.in_progress_count}건</span>
                  {u.completed_keys.length > 0 && (
                    <div className="pulse-completed-list">
                      {u.completed_keys.map((k, idx) => (
                        <span key={idx} className="tag">
                          ✓ {k}
                        </span>
                      ))}
                    </div>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
