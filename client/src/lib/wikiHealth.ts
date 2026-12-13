import type { WikiPage, WikiPageSummary } from "../types";

export const STALE_DAYS_DEFAULT = 90;
const DAY_MS = 86_400_000;

export interface WikiVerifyState {
  status: "verified" | "expired" | "unverified";
  verifiedAtMs: number | null;
  expiresAtMs: number | null;
  validDays: number;
  daysLeft: number | null;
}

type VerifiablePage = Pick<WikiPage, "status" | "updated_at" | "verified_at" | "verify_valid_days"> | Pick<WikiPageSummary, "status" | "updated_at" | "verified_at" | "verify_valid_days">;

/** 위키 문서의 검증(Verified) 상태와 남은 유효 일수를 계산한다. */
export function getWikiVerifyState(page: VerifiablePage, nowMs = Date.now()): WikiVerifyState {
  const validDays = page.verify_valid_days && page.verify_valid_days > 0 ? page.verify_valid_days : STALE_DAYS_DEFAULT;
  if (!page.verified_at) {
    return { status: "unverified", verifiedAtMs: null, expiresAtMs: null, validDays, daysLeft: null };
  }
  const verifiedAtMs = Date.parse(page.verified_at);
  if (Number.isNaN(verifiedAtMs)) {
    return { status: "unverified", verifiedAtMs: null, expiresAtMs: null, validDays, daysLeft: null };
  }
  const expiresAtMs = verifiedAtMs + validDays * DAY_MS;
  const diffDays = Math.ceil((expiresAtMs - nowMs) / DAY_MS);
  if (nowMs <= expiresAtMs) {
    return { status: "verified", verifiedAtMs, expiresAtMs, validDays, daysLeft: Math.max(0, diffDays) };
  }
  return { status: "expired", verifiedAtMs, expiresAtMs, validDays, daysLeft: diffDays };
}

/**
 * 문서가 방치/갱신 필요 상태인지 판별한다.
 * - `deprecated` 문서는 제외
 * - 유효 기간 내 검증(Verified)된 문서는 마지막 편집일이 90일이 지나도 최신으로 간주
 * - 검증 만료(expired) 문서는 갱신 필요로 표시
 * - 미검증 문서는 마지막 수정 후 90일 이상 경과 시 방치로 간주
 */
export function isWikiPageStale(page: VerifiablePage, nowMs = Date.now()): boolean {
  if (page.status === "deprecated") return false;
  const v = getWikiVerifyState(page, nowMs);
  if (v.status === "verified") return false;
  if (v.status === "expired") return true;
  return nowMs - Date.parse(page.updated_at) >= STALE_DAYS_DEFAULT * DAY_MS;
}

/** 커스텀 위키 템플릿의 `{{date}}` 플레이스홀더를 오늘 날짜(YYYY-MM-DD)로 치환한다. */
export function renderWikiTemplateText(template: string, todayYmd: string): string {
  return template.replace(/\{\{\s*date\s*\}\}/gi, todayYmd);
}

/**
 * 본문 DOM 컨테이너 안에서 미해결 인라인 댓글의 인용문(quote)을 찾아 `<mark class="wiki-inline-hl">` 로 감싼다.
 * 반환된 cleanup 함수를 호출하면 원래 텍스트 노드로 깔끔하게 복원된다.
 */
export function applyInlineCommentHighlights(
  root: HTMLElement,
  quotes: { commentId: string; quote: string }[],
  activeCommentId: string | null,
  onSelect: (commentId: string) => void,
): () => void {
  const createdMarks: HTMLElement[] = [];

  for (const { commentId, quote } of quotes) {
    const target = quote.trim();
    if (target.length < 2) continue;

    // 코드 블록·버튼·기존 하이라이트 내부는 건너뛰고 텍스트 노드 순회
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest("pre, code, script, style, button, .md-mermaid-card, .wiki-tasks, .wiki-embed-card, mark.wiki-inline-hl")) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.trim().length > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });

    let matchedNode: Text | null = null;
    let matchIdx = -1;
    while (walker.nextNode()) {
      const textNode = walker.currentNode as Text;
      const val = textNode.nodeValue ?? "";
      const idx = val.indexOf(target);
      if (idx !== -1) {
        matchedNode = textNode;
        matchIdx = idx;
        break;
      }
    }

    if (matchedNode && matchIdx !== -1) {
      try {
        const range = document.createRange();
        range.setStart(matchedNode, matchIdx);
        range.setEnd(matchedNode, matchIdx + target.length);
        const mark = document.createElement("mark");
        mark.className = `wiki-inline-hl${activeCommentId === commentId ? " is-active" : ""}`;
        mark.dataset.commentId = commentId;
        mark.title = "인라인 댓글 보기";
        mark.addEventListener("click", (e) => {
          e.stopPropagation();
          onSelect(commentId);
        });
        range.surroundContents(mark);
        createdMarks.push(mark);
      } catch {
        // DOM 구조 제약 시 안전 무시
      }
    }
  }

  return () => {
    for (const mark of createdMarks.reverse()) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      parent.normalize();
    }
  };
}
