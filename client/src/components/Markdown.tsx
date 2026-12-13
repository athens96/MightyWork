import {
  cloneElement,
  isValidElement,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { Link, useLocation } from "react-router-dom";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import "highlight.js/styles/github-dark.css";
import { requestFile } from "../api/http";
import { headingFromHash, headingsByLine, parseCalloutHeader, parseToggleHeader, slugifyHeading, type HeadingItem } from "../lib/markdownHelpers";
import { extractMarkdownSection, splitWikiEmbedBlocks } from "../lib/wikiTransclusion";
import { fetchWikiPreview } from "../lib/wikiPreviewCache";
import { hasTaskKey } from "../lib/wikiToTask";
import { MISSING_PREFIX, remarkWikiLinks, type LinkResolver } from "../lib/wikilinks";
import type { WikiPage } from "../types";
import { LinkHoverCard, type HoverCardTarget } from "./LinkHoverCard";
import { LinkIcon } from "./icons";
import { TaskBlockRenderer } from "./TaskBlockRenderer";
import { MediaLightbox, type LightboxMedia } from "./MediaLightbox";

const MermaidBlock = lazy(() => import("./MermaidBlock"));
const MAX_EMBED_DEPTH = 2;

const ATTACHMENT_RE = /^\/api(\/projects\/[^/]+\/attachments\/[^/]+)$/;
const LANG_RE = /language-([a-zA-Z0-9_+-]+)/;

/** 인증이 필요한 프로젝트 첨부 이미지는 Bearer 토큰으로 받아 Blob URL 로 표시 · 클릭 시 라이트박스 확대 */
function AuthImage({
  src = "",
  alt = "",
  title,
  onOpenLightbox,
}: {
  src?: string;
  alt?: string;
  title?: string;
  onOpenLightbox?: (media: LightboxMedia) => void;
}) {
  const match = ATTACHMENT_RE.exec(src);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!match) return;
    let active = true;
    let created: string | null = null;
    requestFile(match[1])
      .then(({ blob }) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setBlobUrl(created);
      })
      .catch(() => {
        if (active) setBlobUrl(null);
      });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [match?.[1]]);

  const resolvedSrc = match ? blobUrl : src;
  if (match && !resolvedSrc) {
    return <span className="muted">[{alt || "이미지 불러오는 중…"}]</span>;
  }

  return (
    <img
      src={resolvedSrc ?? ""}
      alt={alt}
      title={title || "클릭해 크게 보기"}
      loading="lazy"
      className={onOpenLightbox ? "md-zoomable-img" : undefined}
      onClick={
        onOpenLightbox && resolvedSrc
          ? () => onOpenLightbox({ kind: "image", src: resolvedSrc, alt, title })
          : undefined
      }
    />
  );
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractNodeText(node.props.children);
  return "";
}

/** 코드 블록 래퍼: ```mermaid 는 지연 로드 다이어그램으로, 일반 코드는 원클릭 복사 버튼과 함께 표시 */
function CodeBlockPre({
  children,
  onExpandSvg,
}: {
  children: ReactNode;
  onExpandSvg?: (svgHtml: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const renderTaskBlock = useContext(TaskBlockRenderer);
  const codeChild = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null;
  const className = codeChild?.props.className ?? "";
  const langMatch = LANG_RE.exec(className);
  const lang = langMatch?.[1]?.toLowerCase() ?? "";
  const rawCode = extractNodeText(codeChild ? codeChild.props.children : children).replace(/\n$/, "");

  if (lang === "mw-tasks") {
    return renderTaskBlock ? renderTaskBlock(rawCode) : <div className="muted">일감 목록은 프로젝트 위키에서 볼 수 있습니다.</div>;
  }
  if (lang === "mermaid") {
    return (
      <Suspense fallback={<div className="md-mermaid-card md-mermaid-loading muted">다이어그램 불러오는 중…</div>}>
        <MermaidBlock code={rawCode} onExpand={onExpandSvg} />
      </Suspense>
    );
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 클립보드 권한 거부 시 무시
    }
  };

  return (
    <div className="md-code-wrap">
      <div className="md-code-bar">
        {lang && <span className="md-code-lang">{lang}</span>}
        <button type="button" className="md-code-btn" onClick={copy} title="코드 복사">
          {copied ? "복사됨 ✓" : "복사"}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

/** 콜아웃 blockquote(첫 줄이 [!NOTE] 등) 변환 */
function renderBlockquote(children: ReactNode) {
  const list = Array.isArray(children) ? children : [children];
  const firstIdx = list.findIndex((c) => isValidElement(c));
  if (firstIdx >= 0) {
    const firstEl = list[firstIdx];
    if (isValidElement<{ children?: ReactNode }>(firstEl) && firstEl.type === "p") {
      const pKids = Array.isArray(firstEl.props.children) ? firstEl.props.children : [firstEl.props.children];
      const firstStr = pKids[0];
      if (typeof firstStr === "string") {
        const toggle = parseToggleHeader(firstStr);
        if (toggle) {
          const restFirstP = [toggle.rest, ...pKids.slice(1)].filter((x) => x !== "" && x !== undefined && x !== null);
          const updatedFirstP = restFirstP.length > 0 ? cloneElement(firstEl, { key: "toggle-p0" }, restFirstP) : null;
          const tail = list.slice(firstIdx + 1);
          return (
            <details className="md-toggle" open={toggle.open}>
              <summary>{toggle.title}</summary>
              {(updatedFirstP || tail.length > 0) && (
                <div className="md-toggle-body">
                  {updatedFirstP}
                  {tail}
                </div>
              )}
            </details>
          );
        }
        const parsed = parseCalloutHeader(firstStr);
        if (parsed) {
          const restFirstP = [parsed.rest, ...pKids.slice(1)].filter((x) => x !== "" && x !== undefined && x !== null);
          const updatedFirstP = restFirstP.length > 0 ? cloneElement(firstEl, { key: "callout-p0" }, restFirstP) : null;
          const tail = list.slice(firstIdx + 1);
          const title = parsed.customTitle || parsed.meta.label;
          return (
            <div className={`callout callout-${parsed.meta.kind} ${parsed.meta.tone}`}>
              <div className="callout-title">{title}</div>
              {(updatedFirstP || tail.length > 0) && (
                <div className="callout-body">
                  {updatedFirstP}
                  {tail}
                </div>
              )}
            </div>
          );
        }
      }
    }
  }
  return <blockquote>{children}</blockquote>;
}

interface RenderHooks {
  onOpenLightbox: (media: LightboxMedia) => void;
  onHoverEnter: (target: HoverCardTarget) => void;
  onHoverLeave: () => void;
}

function HeadingLink({ heading }: { heading: HeadingItem }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    const url = new URL(window.location.href);
    url.hash = heading.id;
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
    } catch {
      window.prompt("문단 링크를 복사하세요.", url.href);
    }
  };
  return (
    <button className="wiki-heading-link" type="button" onClick={copy}
      aria-label={`${heading.text} 문단 링크 복사`} title="문단 링크 복사">
      <LinkIcon size={14} />
      {copied && <span role="status">복사됨</span>}
    </button>
  );
}

function SectionLink({ hash, title, className, children }: { hash: string; title?: string; className?: string; children: ReactNode }) {
  const { pathname, search, hash: current } = useLocation();
  const id = headingFromHash(hash);
  return (
    <Link to={{ pathname, search, hash }} title={title} className={className} preventScrollReset
      aria-current={id && id === headingFromHash(current) ? "location" : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.button !== 0) return;
        if (id && id === headingFromHash(current)) {
          e.preventDefault();
          document.getElementById(id)?.scrollIntoView({ block: "start" });
        }
      }}>
      {children}
    </Link>
  );
}

function makeComponents(
  resolver: LinkResolver | undefined,
  onConvertChecklistItem: ((text: string) => void) | undefined,
  projectKey: string | undefined,
  headings: Map<number, HeadingItem>,
  scope: string,
  hooks: RenderHooks,
  pre: Components["pre"],
  returnToWiki: string | undefined,
): Components {
  const heading = (Tag: "h1" | "h2" | "h3"): Components["h1"] => ({ node, children }) => {
    const item = headings.get(node?.position?.start.line ?? 0);
    return (
      <Tag id={item ? scope + item.id : undefined}>
        {children}
        {item && !scope && <HeadingLink heading={item} />}
      </Tag>
    );
  };

  return {
    h1: heading("h1"),
    h2: heading("h2"),
    h3: heading("h3"),
    blockquote: ({ children }) => renderBlockquote(children),
    pre,
    img: ({ src, alt, title }) => (
      <AuthImage src={src} alt={alt} title={title} onOpenLightbox={hooks.onOpenLightbox} />
    ),
    li: ({ className, children, ...rest }) => {
      const isTaskItem = typeof className === "string" && className.includes("task-list-item");
      const text = isTaskItem && onConvertChecklistItem ? extractNodeText(children).replace(/\s+/g, " ").trim() : "";
      const showConvert = Boolean(isTaskItem && onConvertChecklistItem && text && !(projectKey && hasTaskKey(text, projectKey)));
      return (
        <li className={className} {...rest}>
          {children}
          {showConvert && (
            <button
              type="button"
              className="wiki-to-task-btn"
              title="이 체크리스트 항목으로 일감 생성"
              onClick={() => onConvertChecklistItem!(text)}
            >
              + 일감
            </button>
          )}
        </li>
      );
    },
    a: ({ href = "", title, className, children, ...rest }) => {
      const extra = rest as Record<string, unknown>;
      // [[없는 페이지]] — 생성 권한이 있으면 클릭해서 바로 만들기
      if (href.startsWith(MISSING_PREFIX)) {
        const pageTitle = decodeURIComponent(href.slice(MISSING_PREFIX.length));
        return resolver?.onMissing ? (
          <button type="button" className={className} title={`'${pageTitle}' 페이지 만들기`} onClick={() => resolver.onMissing!(pageTitle)}>
            {children}
          </button>
        ) : (
          <span className={className} title={title ?? undefined}>
            {children}
          </span>
        );
      }

      // MW-n 일감 스마트 칩 (상태 점 + 일감 키 + 짧은 제목 + 호버 상세 카드)
      const taskNumRaw = extra["data-task-num"];
      if (typeof taskNumRaw === "string" && resolver) {
        const taskInfo = resolver.task(Number(taskNumRaw));
        if (taskInfo) {
          return (
            <Link
              to={href}
              state={returnToWiki ? { returnToWiki } : undefined}
              className={`issue-smart-chip stage-${taskInfo.stage}`}
              onMouseEnter={(e) =>
                hooks.onHoverEnter({
                  kind: "task",
                  projectKey: resolver.projectKey,
                  task: { ...taskInfo, number: taskInfo.number ?? Number(taskNumRaw) },
                  rect: e.currentTarget.getBoundingClientRect(),
                })
              }
              onMouseLeave={hooks.onHoverLeave}
              onClick={hooks.onHoverLeave}
            >
              <span className={`smart-chip-dot stage-${taskInfo.stage}`} aria-hidden="true" />
              <span className="smart-chip-key">{children}</span>
              <span className="smart-chip-title">{taskInfo.title}</span>
            </Link>
          );
        }
      }

      // [[위키링크]] 내부 링크 + 호버 미리보기 카드
      const wikiIdRaw = extra["data-wiki-id"];
      if (typeof wikiIdRaw === "string" && resolver && href.startsWith("/")) {
        return (
          <Link
            to={href}
            className={className}
            onMouseEnter={(e) =>
              hooks.onHoverEnter({
                kind: "wiki",
                projectId: resolver.projectId,
                pageId: wikiIdRaw,
                summary: resolver.page?.(wikiIdRaw),
                rect: e.currentTarget.getBoundingClientRect(),
              })
            }
            onMouseLeave={hooks.onHoverLeave}
            onClick={hooks.onHoverLeave}
          >
            {children}
          </Link>
        );
      }

      // 같은 문서 내 헤딩 앵커 (#h-...) 부드럽게 스크롤
      if (href.startsWith("#")) {
        if (!scope) return <SectionLink hash={href} title={title ?? undefined} className={className}>{children}</SectionLink>;
        const targetId = scope + headingFromHash(href);
        return (
          <a href={href} title={title ?? undefined} className={className} onClick={(e) => {
            const el = document.getElementById(targetId);
            if (el && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
              e.preventDefault();
              el.scrollIntoView({ block: "start" });
            }
          }}>{children}</a>
        );
      }

      // 앱 내부 링크는 새로고침 없이 이동
      if (href.startsWith("/")) {
        return (
          <Link to={href} title={title ?? undefined} className={className}>
            {children}
          </Link>
        );
      }
      const external = /^https?:\/\//i.test(href);
      return (
        <a href={href} title={title ?? undefined} className={className} {...(external && { target: "_blank", rel: "noopener noreferrer" })}>
          {children}
        </a>
      );
    },
  };
}

/** 위키 긴 문서용 접이식 자동 목차(TOC) */
export function TableOfContents({ headings }: { headings: HeadingItem[] }) {
  const [open, setOpen] = useState(true);
  if (headings.length < 2) return null;

  return (
    <nav className="wiki-toc" aria-label="문서 목차">
      <button type="button" className="wiki-toc-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>목차 ({headings.length})</span>
        <span className="muted" style={{ fontSize: 11 }}>
          {open ? "접기" : "펼치기"}
        </span>
      </button>
      {open && (
        <ol className="wiki-toc-list">
          {headings.map((h) => (
            <li key={h.id} className={`toc-l${h.level}`}>
              <SectionLink hash={`#${h.id}`}>{h.text}</SectionLink>
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
}

/** MW-49: ![[문서]] / ![[문서#섹션]] 실시간 인라인 임베드(트랜스클루전) 카드 — 순환 참조·최대 깊이 방지 */
function WikiEmbedBlock({
  target,
  heading,
  resolver,
  embedDepth,
  embedVisited,
  projectKey,
}: {
  target: string;
  heading: string | null;
  resolver: LinkResolver;
  embedDepth: number;
  embedVisited: string[];
  projectKey?: string;
}) {
  const targetId = resolver.pageId(target);
  const [loaded, setLoaded] = useState<WikiPage | null>(null);
  const [loading, setLoading] = useState(Boolean(targetId));

  const isCycle = Boolean(targetId && embedVisited.includes(targetId));
  const isTooDeep = embedDepth >= MAX_EMBED_DEPTH;

  useEffect(() => {
    if (!targetId || isCycle || isTooDeep) {
      setLoaded(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    fetchWikiPreview(resolver.projectId, targetId).then((p) => {
      if (!active) return;
      setLoaded(p);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [resolver.projectId, targetId, isCycle, isTooDeep]);

  const headingSlug = heading ? slugifyHeading(heading, new Map()) : "";
  const linkTo = targetId
    ? `/projects/${resolver.projectId}/wiki/${targetId}${headingSlug ? `#${headingSlug}` : ""}`
    : null;
  const label = heading ? `${target} › ${heading}` : target;

  if (!targetId) {
    return (
      <div className="wiki-embed-card is-missing">
        <div className="wiki-embed-head">
          <span className="wiki-embed-badge">임베드</span>
          <span>{label}</span>
          <span className="muted">· 존재하지 않는 문서</span>
        </div>
      </div>
    );
  }

  if (isCycle || isTooDeep) {
    return (
      <div className="wiki-embed-card is-notice">
        <div className="wiki-embed-head">
          <span className="wiki-embed-badge">임베드</span>
          {linkTo && <Link to={linkTo}>{label}</Link>}
          <span className="muted">· {isCycle ? "순환 참조로 중첩 표시를 생략했습니다" : "최대 중첩 깊이에 도달했습니다"}</span>
        </div>
      </div>
    );
  }

  const sliced = loaded
    ? heading
      ? extractMarkdownSection(loaded.content, heading)
      : loaded.content
    : null;

  return (
    <aside className="wiki-embed-card" aria-label={`임베드된 문서: ${label}`}>
      <div className="wiki-embed-head">
        <span className="wiki-embed-badge">↳ 임베드</span>
        {linkTo && (
          <Link to={linkTo} className="wiki-embed-title">
            {label}
          </Link>
        )}
      </div>
      <div className="wiki-embed-body">
        {loading ? (
          <p className="muted">문서 내용을 불러오는 중…</p>
        ) : !loaded ? (
          <p className="muted">문서를 불러올 수 없습니다.</p>
        ) : sliced === null ? (
          <p className="muted">"{heading}" 섹션을 찾을 수 없습니다.</p>
        ) : !sliced.trim() ? (
          <p className="muted">(내용 없음)</p>
        ) : (
          <Markdown
            links={resolver}
            projectKey={projectKey}
            embedDepth={embedDepth + 1}
            embedVisited={[...embedVisited, targetId]}
          >
            {sliced}
          </Markdown>
        )}
      </div>
    </aside>
  );
}

/**
 * GitHub 스타일 마크다운 렌더러 (표, 체크리스트, 콜아웃, 헤딩 앵커, 코드 하이라이트·복사, Mermaid 지연 렌더, 라이트박스, 스마트 칩·호버 미리보기, ![[트랜스클루전]]).
 * links 를 넘기면 [[페이지]] 위키 링크와 일감 키(KEY-12)를 링크로 바꾼다.
 * 원시 HTML 은 렌더링하지 않는다(XSS 방지) — react-markdown 기본 동작.
 */
export function Markdown({
  children,
  className = "",
  links,
  onConvertChecklistItem,
  projectKey,
  sectionLinks = false,
  embedDepth = 0,
  embedVisited = [],
}: {
  children: string;
  className?: string;
  links?: LinkResolver;
  onConvertChecklistItem?: (text: string) => void;
  projectKey?: string;
  sectionLinks?: boolean;
  embedDepth?: number;
  embedVisited?: string[];
}) {
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [hoverTarget, setHoverTarget] = useState<HoverCardTarget | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const onHoverEnter = useCallback(
    (target: HoverCardTarget) => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current);
      openTimerRef.current = window.setTimeout(() => {
        setHoverTarget(target);
        openTimerRef.current = null;
      }, 240);
    },
    [],
  );

  const onHoverKeepOpen = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const onHoverLeave = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setHoverTarget(null);
      closeTimerRef.current = null;
    }, 150);
  }, []);

  const hooksRef = useRef<RenderHooks>({
    onOpenLightbox: setLightbox,
    onHoverEnter,
    onHoverLeave,
  });
  hooksRef.current = {
    onOpenLightbox: setLightbox,
    onHoverEnter,
    onHoverLeave,
  };

  const remarkPlugins = useMemo(() => (links ? [remarkGfm, remarkWikiLinks(links)] : [remarkGfm]), [links]);
  const rehypePlugins = useMemo(() => [[rehypeHighlight, { plainText: ["mermaid", "mw-tasks"] }] as [typeof rehypeHighlight, { plainText: string[] }]], []);

  const embedVisitedKey = embedVisited.join(",");
  const location = useLocation();
  const localId = useId();
  const scope = sectionLinks ? "" : localId + "-";
  const article = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sectionLinks || !location.hash) return;
    const id = headingFromHash(location.hash);
    if (!id.startsWith("h-")) return;
    const root = article.current;
    if (!root) return;
    let frame = 0;
    const align = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const target = document.getElementById(id);
        if (target && root.contains(target)) target.scrollIntoView({ block: "start", behavior: "instant" });
      });
    };
    // 느리게 도착한 임베드/일감으로 위치가 밀리는 동안만 보정하고 사용자가 조작하면 중단한다.
    const observer = new ResizeObserver(align);
    const events = ["wheel", "touchstart", "pointerdown", "keydown"];
    const stop = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, stop, true);
    };
    const timer = window.setTimeout(stop, 3500);
    for (const event of events) window.addEventListener(event, stop, { capture: true, passive: true });
    observer.observe(root);
    align();
    return stop;
  }, [sectionLinks, location.pathname, location.hash]);
  const returnToWiki = links && location.pathname.startsWith(`/projects/${links.projectId}/wiki/`)
    ? location.pathname + location.search + location.hash : undefined;
  // 일감 변경으로 링크 정보가 갱신돼도 펼쳐 둔 목록과 코드 블록을 유지한다.
  const renderPre = useCallback(({ children }: { children?: ReactNode }) => (
    <CodeBlockPre onExpandSvg={(svgHtml) => setLightbox({ kind: "svg", html: svgHtml, title: "Mermaid 다이어그램" })}>
      {children}
    </CodeBlockPre>
  ), []);

  // hoverTarget / lightbox 상태 변경 시 본문(Mermaid·AuthImage·코드블록·임베드)이 언마운트/재렌더되지 않도록 메모이즈
  const renderedMarkdown = useMemo(() => {
    const stableHooks: RenderHooks = {
      onOpenLightbox: (m) => hooksRef.current.onOpenLightbox(m),
      onHoverEnter: (t) => hooksRef.current.onHoverEnter(t),
      onHoverLeave: () => hooksRef.current.onHoverLeave(),
    };
    const seen = new Map<string, number>();
    const render = (source: string, key: string) => (
      <ReactMarkdown key={key} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins}
        components={makeComponents(links, onConvertChecklistItem, projectKey, headingsByLine(source, seen),
          scope, stableHooks, renderPre, returnToWiki)}>
        {source}
      </ReactMarkdown>
    );
    if (!links) return render(children, "md-0");
    const segments = splitWikiEmbedBlocks(children);
    const visited = embedVisitedKey ? embedVisitedKey.split(",") : [];
    return segments.map((seg, idx) =>
      seg.kind === "embed" ? (
        <WikiEmbedBlock
          key={`embed-${idx}-${seg.target}-${seg.heading ?? ""}`}
          target={seg.target}
          heading={seg.heading}
          resolver={links}
          embedDepth={embedDepth}
          embedVisited={visited}
          projectKey={projectKey}
        />
      ) : (
        render(seg.content, `md-${idx}`)
      ),
    );
  }, [children, links, onConvertChecklistItem, projectKey, remarkPlugins, rehypePlugins, embedDepth, embedVisitedKey, renderPre, returnToWiki, scope]);

  return (
    <div className={`markdown ${className}`} ref={article}>
      {renderedMarkdown}
      <MediaLightbox media={lightbox} onClose={() => setLightbox(null)} />
      <LinkHoverCard target={hoverTarget} onKeepOpen={onHoverKeepOpen} onLeave={onHoverLeave} />
    </div>
  );
}
