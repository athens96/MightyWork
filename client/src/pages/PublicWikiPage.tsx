import { lazy, Suspense, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { wikiApi } from "../api";
import { ApiError } from "../api/http";
import { extractHeadings } from "../lib/markdownHelpers";
import { timeAgo } from "../lib/time";
import { getWikiVerifyState } from "../lib/wikiHealth";
import { PAGE_STATUS_LABEL, PAGE_STATUS_TONE, PAGE_TYPE_LABEL } from "../features/wiki/pageProps";
import type { PublicWikiPage as PublicWikiPageData } from "../types";

const Markdown = lazy(() => import("../components/Markdown").then((m) => ({ default: m.Markdown })));
const TableOfContents = lazy(() => import("../components/Markdown").then((m) => ({ default: m.TableOfContents })));

/** MW-49: 로그인 없이 읽기 전용 토큰으로 열람하는 외부 위키 공유 화면 (/share/wiki/:token) */
export function PublicWikiPage() {
  const { token = "" } = useParams();
  const [page, setPage] = useState<PublicWikiPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    wikiApi
      .getPublic(token)
      .then((data) => {
        if (!active) return;
        setPage(data);
        document.title = `${data.title} — ${data.project_name} · MightyWork`;
      })
      .catch((e) => {
        if (!active) return;
        setError(e instanceof ApiError && e.status === 404 ? "공유 링크가 비활성화되었거나 만료되었습니다." : "문서를 불러올 수 없습니다.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  if (loading) {
    return (
      <main className="public-wiki-shell">
        <div className="empty">공유 문서를 불러오는 중…</div>
      </main>
    );
  }

  if (error || !page) {
    return (
      <main className="public-wiki-shell">
        <div className="card public-wiki-error">
          <h1>문서를 열 수 없습니다</h1>
          <p className="muted">{error ?? "유효하지 않은 공유 링크입니다."}</p>
        </div>
      </main>
    );
  }

  const vs = getWikiVerifyState(page);

  return (
    <main className="public-wiki-shell">
      <article className="card public-wiki-doc">
        <header className="public-wiki-head">
          <div className="public-wiki-badges">
            <span className="key-badge">MightyWork 공유 문서</span>
            <span className="pill">{page.project_name}</span>
            {page.page_type && <span className="pill">{PAGE_TYPE_LABEL[page.page_type]}</span>}
            {page.status && <span className={`pill ${PAGE_STATUS_TONE[page.status]}`}>{PAGE_STATUS_LABEL[page.status]}</span>}
            {vs.status === "verified" && <span className="pill tone-done">✓ 검증됨 ({vs.daysLeft}일 유효)</span>}
          </div>
          <h1 className="wiki-doc-title">{page.title}</h1>
          <p className="wiki-doc-meta">
            {timeAgo(page.updated_at)} 수정
            {page.expires_at && <span style={{ marginLeft: 8 }}>· 링크 만료: {page.expires_at.slice(0, 10)}</span>}
          </p>
          {page.tags.length > 0 && (
            <div className="hover-card-tags" style={{ marginTop: 6 }}>
              {page.tags.map((t) => (
                <span key={t} className="tag">
                  #{t}
                </span>
              ))}
            </div>
          )}
        </header>
        <Suspense fallback={<p className="muted">본문 렌더링 중…</p>}>
          <TableOfContents headings={extractHeadings(page.content)} />
          <Markdown sectionLinks>{page.content}</Markdown>
        </Suspense>
      </article>
    </main>
  );
}
