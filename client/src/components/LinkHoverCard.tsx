import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { timeAgo } from "../lib/time";
import { extractWikiExcerpt, fetchWikiPreview } from "../lib/wikiPreviewCache";
import type { LinkPageInfo, LinkTaskInfo } from "../lib/wikilinks";
import { PAGE_STATUS_LABEL, PAGE_STATUS_TONE, PAGE_TYPE_LABEL } from "../features/wiki/pageProps";
import { PRIORITY_LABEL, PRIORITY_TONE, STAGE_TONE } from "../features/tasks/tones";
import type { PageStatus, PageType, PipelineStage, Priority, WikiPage } from "../types";

const STAGE_LABEL: Record<string, string> = {
  backlog: "백로그",
  todo: "할 일",
  in_progress: "진행 중",
  review: "코드 리뷰",
  qa: "QA",
  done: "완료",
};

export type HoverCardTarget =
  | {
      kind: "wiki";
      projectId: string;
      pageId: string;
      summary?: LinkPageInfo;
      rect: DOMRect;
    }
  | {
      kind: "task";
      projectKey: string;
      task: LinkTaskInfo;
      rect: DOMRect;
    };

/**
 * [[위키링크]] 및 MW-n 스마트 칩 호버 미리보기 팝오버.
 * 뷰포트 경계를 넘지 않도록 위/아래·좌/우 위치를 자동 보정한다.
 */
export function LinkHoverCard({
  target,
  onKeepOpen,
  onLeave,
}: {
  target: HoverCardTarget | null;
  onKeepOpen: () => void;
  onLeave: () => void;
}) {
  const [wikiPage, setWikiPage] = useState<WikiPage | null>(null);
  const [loading, setLoading] = useState(false);

  const wikiKey = target?.kind === "wiki" ? `${target.projectId}:${target.pageId}` : null;

  useEffect(() => {
    if (!target || target.kind !== "wiki") {
      setWikiPage(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    fetchWikiPreview(target.projectId, target.pageId).then((p) => {
      if (!active) return;
      setWikiPage(p);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [wikiKey]);

  if (!target) return null;

  const CARD_W = 330;
  const CARD_H_EST = 180;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  let left = target.rect.left;
  if (left + CARD_W > vw - 12) left = Math.max(12, vw - CARD_W - 12);
  const placeAbove = target.rect.bottom + CARD_H_EST + 12 > vh && target.rect.top > CARD_H_EST + 16;
  const top = placeAbove ? Math.max(12, target.rect.top - 8) : target.rect.bottom + 8;

  return createPortal(
    <div
      className={`link-hover-card ${placeAbove ? "is-above" : ""}`}
      style={{ left, top, width: CARD_W }}
      role="tooltip"
      onMouseEnter={onKeepOpen}
      onMouseLeave={onLeave}
    >
      {target.kind === "task" ? (
        <TaskPreviewBody projectKey={target.projectKey} task={target.task} />
      ) : (
        <WikiPreviewBody summary={target.summary} page={wikiPage} loading={loading} />
      )}
    </div>,
    document.body,
  );
}

function TaskPreviewBody({ projectKey, task }: { projectKey: string; task: LinkTaskInfo }) {
  const stageTone = STAGE_TONE[task.stage as PipelineStage] ?? "tone-idle";
  const stageLabel = STAGE_LABEL[task.stage] ?? task.stage;
  const prio = task.priority as Priority | undefined;
  const doneCount = task.checklist?.filter((c) => c.done).length ?? 0;
  const totalCount = task.checklist?.length ?? 0;

  return (
    <>
      <div className="hover-card-head">
        <span className="key-badge">{task.number != null ? `${projectKey}-${task.number}` : projectKey}</span>
        <span className={`pill ${stageTone}`}>{stageLabel}</span>
        {prio && <span className={`pill ${PRIORITY_TONE[prio]}`}>{PRIORITY_LABEL[prio]}</span>}
        {task.version && <span className="pill tone-task">{task.version}</span>}
      </div>
      <div className="hover-card-title">{task.title}</div>
      <div className="hover-card-meta">
        {task.due_date && <span>마감 {task.due_date}</span>}
        {totalCount > 0 && (
          <span>
            체크리스트 {doneCount}/{totalCount}
          </span>
        )}
        {task.tags && task.tags.length > 0 && (
          <span className="hover-card-tags">
            {task.tags.slice(0, 4).map((t) => (
              <span key={t} className="tag">
                {t}
              </span>
            ))}
          </span>
        )}
      </div>
    </>
  );
}

function WikiPreviewBody({
  summary,
  page,
  loading,
}: {
  summary?: LinkPageInfo;
  page: WikiPage | null;
  loading: boolean;
}) {
  const title = page?.title ?? summary?.title ?? "위키 문서";
  const pageType = (page?.page_type ?? summary?.page_type) as PageType | null | undefined;
  const status = (page?.status ?? summary?.status) as PageStatus | null | undefined;
  const tags = page?.tags ?? summary?.tags ?? [];
  const updatedAt = page?.updated_at ?? summary?.updated_at;
  const excerpt = page ? extractWikiExcerpt(page.content, 220) : "";

  return (
    <>
      <div className="hover-card-head">
        <span className="key-badge">WIKI</span>
        {pageType && <span className="pill">{PAGE_TYPE_LABEL[pageType]}</span>}
        {status && <span className={`pill ${PAGE_STATUS_TONE[status]}`}>{PAGE_STATUS_LABEL[status]}</span>}
        {updatedAt && <span className="muted hover-card-time">{timeAgo(updatedAt)}</span>}
      </div>
      <div className="hover-card-title">{title}</div>
      {loading && !page ? (
        <p className="hover-card-excerpt muted">본문 미리보기 불러오는 중…</p>
      ) : excerpt ? (
        <p className="hover-card-excerpt">{excerpt}</p>
      ) : (
        <p className="hover-card-excerpt muted">작성된 본문이 없습니다.</p>
      )}
      {tags.length > 0 && (
        <div className="hover-card-tags">
          {tags.slice(0, 5).map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))}
        </div>
      )}
    </>
  );
}
