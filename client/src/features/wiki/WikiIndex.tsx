import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { wikiApi } from "../../api";
import { saveBlob } from "../../api/http";
import { Avatar } from "../../components/Avatar";
import { RefreshButton } from "../../components/RefreshButton";
import type { SSEStatus } from "../../lib/sse";
import { timeAgo } from "../../lib/time";
import { getWikiVerifyState, isWikiPageStale } from "../../lib/wikiHealth";
import type { PageStatus, PageType, User, WikiPageSummary } from "../../types";
import { PAGE_STATUS_LABEL, PAGE_STATUS_TONE, PAGE_TYPE_LABEL } from "./pageProps";

type HealthFilter = "" | "stale" | "orphan" | "broken" | "verified";
type BasesViewMode = "table" | "board" | "gallery";

const BOARD_STATUS_COLUMNS: { key: PageStatus | "none"; label: string; tone: string }[] = [
  { key: "draft", label: PAGE_STATUS_LABEL.draft, tone: PAGE_STATUS_TONE.draft },
  { key: "review", label: PAGE_STATUS_LABEL.review, tone: PAGE_STATUS_TONE.review },
  { key: "published", label: PAGE_STATUS_LABEL.published, tone: PAGE_STATUS_TONE.published },
  { key: "deprecated", label: PAGE_STATUS_LABEL.deprecated, tone: PAGE_STATUS_TONE.deprecated },
  { key: "none", label: "상태 미지정", tone: "" },
];

/**
 * 위키 문서 목록 — Properties(타입·상태·담당자·태그) + 문서 건강 점검 + Bases 뷰(표/상태 보드/갤러리).
 * 필터·뷰는 URL(?type=&status=&owner=&tag=&q=&health=&view=)에 남아 링크로 공유할 수 있다.
 */
export function WikiIndex({
  pages,
  users,
  basePath,
  projectId,
  canEdit = false,
  onChangeStatus,
  refreshing = false,
  lastUpdated = null,
  onRefresh,
  liveStatus,
}: {
  pages: WikiPageSummary[];
  users: User[];
  basePath: string;
  projectId: string;
  canEdit?: boolean;
  onChangeStatus?: (pageId: string, status: PageStatus | null) => Promise<void>;
  refreshing?: boolean;
  lastUpdated?: Date | null;
  onRefresh?: () => void;
  liveStatus?: SSEStatus;
}) {
  const [params, setParams] = useSearchParams();
  const rawView = params.get("view");
  const viewMode: BasesViewMode = rawView === "board" || rawView === "gallery" ? rawView : "table";

  const f = {
    type: params.get("type") ?? "",
    status: params.get("status") ?? "",
    owner: params.get("owner") ?? "",
    tag: params.get("tag") ?? "",
    q: params.get("q") ?? "",
    health: (params.get("health") ?? "") as HealthFilter,
  };
  const set = (key: keyof typeof f | "view", value: string) => {
    const next = new URLSearchParams(params);
    if (value && !(key === "view" && value === "table")) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const nowMs = Date.now();
  const staleCount = useMemo(() => pages.filter((p) => isWikiPageStale(p, nowMs)).length, [pages, nowMs]);
  const verifiedCount = useMemo(() => pages.filter((p) => getWikiVerifyState(p, nowMs).status === "verified").length, [pages, nowMs]);
  const orphanCount = useMemo(() => pages.filter((p) => (p.backlink_count ?? 0) === 0).length, [pages]);
  const brokenCount = useMemo(() => pages.filter((p) => (p.broken_link_count ?? 0) > 0).length, [pages]);

  const allTags = useMemo(() => [...new Set(pages.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b)), [pages]);
  const usersById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const rows = pages
    .filter(
      (p) =>
        (!f.type || (f.type === "none" ? !p.page_type : p.page_type === f.type)) &&
        (!f.status || (f.status === "none" ? !p.status : p.status === f.status)) &&
        (!f.owner || (f.owner === "none" ? !p.owner_id : p.owner_id === f.owner)) &&
        (!f.tag || p.tags.some((t) => t.toLowerCase() === f.tag.toLowerCase())) &&
        (!f.q || [p.title, ...p.aliases].some((n) => n.toLowerCase().includes(f.q.toLowerCase()))) &&
        (!f.health ||
          (f.health === "stale" && isWikiPageStale(p, nowMs)) ||
          (f.health === "verified" && getWikiVerifyState(p, nowMs).status === "verified") ||
          (f.health === "orphan" && (p.backlink_count ?? 0) === 0) ||
          (f.health === "broken" && (p.broken_link_count ?? 0) > 0)),
    )
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  const filtered = Object.values(f).some(Boolean);

  return (
    <div className="wiki-index">
      <div className="pane-header">
        <span className="pane-title">
          문서 목록 {rows.length}
          {filtered && ` / ${pages.length}`}
        </span>
        <div className="segment" role="group" aria-label="위키 Bases 보기 방식">
          <button type="button" aria-pressed={viewMode === "table"} onClick={() => set("view", "table")}>
            표
          </button>
          <button type="button" aria-pressed={viewMode === "board"} onClick={() => set("view", "board")}>
            상태 보드
          </button>
          <button type="button" aria-pressed={viewMode === "gallery"} onClick={() => set("view", "gallery")}>
            갤러리
          </button>
        </div>
        {filtered && (
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => setParams(viewMode === "table" ? {} : { view: viewMode }, { replace: true })}
          >
            필터 초기화
          </button>
        )}
        {onRefresh && (
          <RefreshButton refreshing={refreshing} lastUpdated={lastUpdated} onClick={onRefresh} shortcut />
        )}
        {liveStatus && (
          <span
            className={`live-pill ${liveStatus === "connected" ? "is-live" : ""}`}
            title={liveStatus === "connected" ? "실시간 동기화 연결됨 (SSE) · 30초마다 자동 보강" : "실시간 연결 재시도 중 · 30초마다 자동 새로고침"}
          >
            <span className="live-dot" />
            {liveStatus === "connected" ? "실시간" : "연결 중"}
          </span>
        )}
        {pages.length > 0 && (
          <button
            className="btn btn-sm"
            title="모든 페이지를 폴더 구조의 .md(옵시디언 호환) + wiki.html 로"
            onClick={async () => {
              const { blob, filename } = await wikiApi.exportZip(projectId);
              saveBlob(blob, filename);
            }}
          >
            전체 ZIP
          </button>
        )}
      </div>
      <div className="index-filters">
        <input value={f.q} onChange={(e) => set("q", e.target.value)} placeholder="제목·별칭" aria-label="제목 필터" />
        <select value={f.type} onChange={(e) => set("type", e.target.value)} aria-label="타입">
          <option value="">모든 타입</option>
          {(Object.keys(PAGE_TYPE_LABEL) as PageType[]).map((t) => (
            <option key={t} value={t}>
              {PAGE_TYPE_LABEL[t]}
            </option>
          ))}
          <option value="none">미지정</option>
        </select>
        <select value={f.status} onChange={(e) => set("status", e.target.value)} aria-label="상태">
          <option value="">모든 상태</option>
          {(Object.keys(PAGE_STATUS_LABEL) as PageStatus[]).map((s) => (
            <option key={s} value={s}>
              {PAGE_STATUS_LABEL[s]}
            </option>
          ))}
          <option value="none">미지정</option>
        </select>
        <select value={f.owner} onChange={(e) => set("owner", e.target.value)} aria-label="담당자">
          <option value="">모든 담당자</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name || u.email}
            </option>
          ))}
          <option value="none">미지정</option>
        </select>
        <select value={f.tag} onChange={(e) => set("tag", e.target.value)} aria-label="태그">
          <option value="">모든 태그</option>
          {allTags.map((t) => (
            <option key={t} value={t}>
              #{t}
            </option>
          ))}
        </select>
      </div>
      {pages.length > 0 && (
        <div className="wiki-health-bar" role="group" aria-label="문서 건강 상태 점검">
          <span className="muted" style={{ fontSize: 11.5 }}>문서 점검</span>
          <button
            type="button"
            className={`btn btn-sm ${f.health === "broken" ? "btn-primary" : "btn-ghost"}`}
            aria-pressed={f.health === "broken"}
            onClick={() => set("health", f.health === "broken" ? "" : "broken")}
            title="아직 없는 페이지를 가리키는 [[링크]]가 포함된 문서"
          >
            깨진 링크 <span className={`pill ${brokenCount > 0 ? "tone-err" : ""}`}>{brokenCount}</span>
          </button>
          <button
            type="button"
            className={`btn btn-sm ${f.health === "stale" ? "btn-primary" : "btn-ghost"}`}
            aria-pressed={f.health === "stale"}
            onClick={() => set("health", f.health === "stale" ? "" : "stale")}
            title="검증 만료 또는 90일 이상 수정·검증되지 않은 활성 문서"
          >
            갱신 필요 <span className={`pill ${staleCount > 0 ? "tone-wait" : ""}`}>{staleCount}</span>
          </button>
          <button
            type="button"
            className={`btn btn-sm ${f.health === "verified" ? "btn-primary" : "btn-ghost"}`}
            aria-pressed={f.health === "verified"}
            onClick={() => set("health", f.health === "verified" ? "" : "verified")}
            title="유효 기간 내 최신 문서로 검증 완료된 문서"
          >
            ✓ 검증됨 <span className={`pill ${verifiedCount > 0 ? "tone-done" : ""}`}>{verifiedCount}</span>
          </button>
          <button
            type="button"
            className={`btn btn-sm ${f.health === "orphan" ? "btn-primary" : "btn-ghost"}`}
            aria-pressed={f.health === "orphan"}
            onClick={() => set("health", f.health === "orphan" ? "" : "orphan")}
            title="다른 위키 문서에서 링크되지 않은 고아 문서"
          >
            고아 문서 <span className="pill">{orphanCount}</span>
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="empty">{pages.length === 0 ? "아직 문서가 없습니다." : "조건에 맞는 문서가 없습니다."}</div>
      ) : viewMode === "board" ? (
        <div className="wiki-bases-board" role="region" aria-label="위키 상태 보드">
          {BOARD_STATUS_COLUMNS.map((col) => {
            const colPages = rows.filter((p) => (col.key === "none" ? !p.status : p.status === col.key));
            return (
              <section key={col.key} className="wiki-bases-col">
                <header className="wiki-bases-col-head">
                  <span className={`pill ${col.tone}`}>{col.label}</span>
                  <span className="muted mono" style={{ fontSize: 11.5 }}>{colPages.length}</span>
                </header>
                <div className="wiki-bases-col-body">
                  {colPages.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12, padding: "10px 6px" }}>문서 없음</div>
                  ) : (
                    colPages.map((p) => {
                      const owner = p.owner_id ? usersById.get(p.owner_id) : undefined;
                      const vs = getWikiVerifyState(p, nowMs);
                      return (
                        <article key={p.id} className="card wiki-bases-card">
                          <Link to={`${basePath}/${p.id}`} className="wiki-bases-card-title">
                            {p.title}
                          </Link>
                          <div className="wiki-bases-card-badges">
                            {p.page_type && <span className="type-badge">{PAGE_TYPE_LABEL[p.page_type]}</span>}
                            {vs.status === "verified" && <span className="pill tone-done">✓ 검증됨</span>}
                            {p.tags.slice(0, 3).map((t) => (
                              <span key={t} className="tag">#{t}</span>
                            ))}
                          </div>
                          <div className="wiki-bases-card-foot">
                            <span className="props-owner">
                              {owner ? (
                                <>
                                  <Avatar user={owner} size={16} /> {owner.name || owner.email}
                                </>
                              ) : (
                                <span className="muted">{timeAgo(p.updated_at)}</span>
                              )}
                            </span>
                            {canEdit && onChangeStatus && (
                              <select
                                className="wiki-bases-status-sel"
                                aria-label={`${p.title} 상태 변경`}
                                value={p.status ?? ""}
                                onChange={(e) => void onChangeStatus(p.id, (e.target.value || null) as PageStatus | null)}
                              >
                                <option value="">미지정</option>
                                {(Object.keys(PAGE_STATUS_LABEL) as PageStatus[]).map((st) => (
                                  <option key={st} value={st}>
                                    {PAGE_STATUS_LABEL[st]}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : viewMode === "gallery" ? (
        <div className="wiki-gallery-grid" role="region" aria-label="위키 갤러리 뷰">
          {rows.map((p) => {
            const owner = p.owner_id ? usersById.get(p.owner_id) : undefined;
            const vs = getWikiVerifyState(p, nowMs);
            return (
              <article key={p.id} className="card wiki-gallery-card">
                <div className="wiki-bases-card-badges">
                  {p.page_type && <span className="type-badge">{PAGE_TYPE_LABEL[p.page_type]}</span>}
                  {p.status && <span className={`pill ${PAGE_STATUS_TONE[p.status]}`}>{PAGE_STATUS_LABEL[p.status]}</span>}
                  {vs.status === "verified" && <span className="pill tone-done">✓ 검증됨</span>}
                </div>
                <Link to={`${basePath}/${p.id}`} className="wiki-gallery-title">
                  {p.title}
                </Link>
                {p.aliases.length > 0 && <div className="muted" style={{ fontSize: 12 }}>별칭: {p.aliases.join(", ")}</div>}
                {p.tags.length > 0 && (
                  <div className="index-tags">
                    {p.tags.map((t) => (
                      <button key={t} className="tag tag-link" onClick={() => set("tag", t)}>
                        #{t}
                      </button>
                    ))}
                  </div>
                )}
                <div className="wiki-gallery-foot">
                  <span className="props-owner">
                    {owner ? (
                      <>
                        <Avatar user={owner} size={16} /> {owner.name || owner.email}
                      </>
                    ) : (
                      <span className="muted">담당자 미지정</span>
                    )}
                  </span>
                  <span className="muted" style={{ fontSize: 11.5 }}>{timeAgo(p.updated_at)}</span>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <table className="index-table">
          <thead>
            <tr>
              <th>제목</th>
              <th>타입</th>
              <th>상태</th>
              <th>담당자</th>
              <th>태그</th>
              <th>수정</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const owner = p.owner_id ? usersById.get(p.owner_id) : undefined;
              const verifyState = getWikiVerifyState(p, nowMs);
              const stale = isWikiPageStale(p, nowMs);
              return (
                <tr key={p.id} className={p.status === "deprecated" ? "is-deprecated" : ""}>
                  <td>
                    <Link to={`${basePath}/${p.id}`} className="index-title">
                      {p.title}
                    </Link>
                    {p.aliases.length > 0 && <span className="muted index-alias"> · {p.aliases.join(", ")}</span>}
                    {verifyState.status === "verified" && (
                      <span className="pill tone-done" style={{ marginLeft: 6 }} title={`검증 유효 기간 ${verifyState.daysLeft}일 남음`}>
                        ✓ 검증됨
                      </span>
                    )}
                    {(p.broken_link_count ?? 0) > 0 && (
                      <span className="pill tone-err" style={{ marginLeft: 6 }} title="존재하지 않는 [[위키 링크]] 포함">
                        깨진 링크 {p.broken_link_count}
                      </span>
                    )}
                    {stale && (
                      <span
                        className="pill tone-wait"
                        style={{ marginLeft: 6 }}
                        title={verifyState.status === "expired" ? "문서 검증 유효 기간이 만료되었습니다" : "90일 이상 수정·검증되지 않음"}
                      >
                        {verifyState.status === "expired" ? "검증 만료" : "방치 90일+"}
                      </span>
                    )}
                  </td>
                  <td>{p.page_type ? <span className="type-badge">{PAGE_TYPE_LABEL[p.page_type]}</span> : <span className="muted">—</span>}</td>
                  <td>{p.status ? <span className={`pill ${PAGE_STATUS_TONE[p.status]}`}>{PAGE_STATUS_LABEL[p.status]}</span> : <span className="muted">—</span>}</td>
                  <td>
                    {p.owner_id ? (
                      <span className="props-owner">
                        <Avatar user={owner} size={16} /> {owner?.name || owner?.email}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <div className="index-tags">
                      {p.tags.map((t) => (
                        <button key={t} className="tag tag-link" onClick={() => set("tag", t)}>
                          #{t}
                        </button>
                      ))}
                    </div>
                  </td>
                  <td className="muted nowrap">{timeAgo(p.updated_at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
