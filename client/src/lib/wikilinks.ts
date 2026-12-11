/**
 * 마크다운 텍스트 속 [[페이지 제목]] / [[제목#헤딩|표시 텍스트]] / [[#헤딩]] 와 일감 키(KEY-12)를 링크로 바꾸는 remark 플러그인.
 * 코드·인라인 코드·기존 링크 안과 트랜스클루전(![[...]])은 건드리지 않는다.
 */
import { slugifyHeading } from "./markdownHelpers";

export interface LinkTaskInfo {
  id: string;
  number?: number;
  title: string;
  stage: string;
  priority?: string;
  assignee_id?: string | null;
  due_date?: string | null;
  version?: string | null;
  tags?: string[];
  checklist?: { done: boolean }[];
}

export interface LinkPageInfo {
  id: string;
  title: string;
  page_type?: string | null;
  status?: string | null;
  tags?: string[];
  updated_at?: string;
}

export interface LinkResolver {
  projectId: string;
  projectKey: string;
  pageId: (title: string) => string | undefined;
  page?: (id: string) => LinkPageInfo | undefined;
  task: (number: number) => LinkTaskInfo | undefined;
  onMissing?: (title: string) => void; // 없는 페이지 클릭 시 (생성 권한 있을 때만)
}

export const MISSING_PREFIX = "/__wiki_new__/";

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MdNode[];
  data?: { hProperties?: Record<string, unknown> };
};

export const normTitle = (t: string) => t.split(/\s+/).filter(Boolean).join(" ").toLocaleLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function remarkWikiLinks(resolver: LinkResolver) {
  const pattern = new RegExp(
    String.raw`(?<!!)\[\[([^\[\]|\n]+?)(?:\|([^\[\]\n]*))?\]\]|(?<![A-Za-z0-9_-])${escapeRe(resolver.projectKey)}-(\d+)(?![A-Za-z0-9_])`,
    "g",
  );

  const link = (
    url: string,
    text: string,
    className: string,
    title?: string,
    extraProps?: Record<string, unknown>,
  ): MdNode => ({
    type: "link",
    url,
    title: title ?? null,
    children: [{ type: "text", value: text }],
    data: { hProperties: { className, ...extraProps } },
  });

  const split = (text: string): MdNode[] => {
    const out: MdNode[] = [];
    let last = 0;
    for (const m of text.matchAll(pattern)) {
      const start = m.index ?? 0;
      if (start > last) out.push({ type: "text", value: text.slice(last, start) });
      if (m[1] !== undefined) {
        const rawTarget = m[1].trim();
        const hashIdx = rawTarget.indexOf("#");
        const pageTitle = (hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget).trim();
        const heading = (hashIdx >= 0 ? rawTarget.slice(hashIdx + 1) : "").trim();
        const headingSlug = heading ? slugifyHeading(heading, new Map()) : "";
        const label = m[2]?.trim() || (pageTitle ? (heading ? `${pageTitle} › ${heading}` : pageTitle) : `#${heading}`);

        if (!pageTitle && headingSlug) {
          // 같은 문서 내 헤딩 앵커 링크 [[#섹션]]
          out.push(link(`#${headingSlug}`, label, "wikilink wikilink-anchor", heading));
        } else {
          const id = resolver.pageId(pageTitle);
          const href = id ? `/projects/${resolver.projectId}/wiki/${id}${headingSlug ? `#${headingSlug}` : ""}` : MISSING_PREFIX + encodeURIComponent(pageTitle);
          out.push(
            id
              ? link(href, label, headingSlug ? "wikilink wikilink-anchor" : "wikilink", undefined, { "data-wiki-id": id })
              : link(href, label, "wikilink missing", `없는 페이지: ${pageTitle}`),
          );
        }
      } else {
        const num = Number(m[3]);
        const t = resolver.task(num);
        out.push(
          t
            ? link(`/projects/${resolver.projectId}/tasks/${t.id}`, m[0], `issue-link stage-${t.stage}`, `${m[0]} · ${t.title}`, {
                "data-task-num": String(num),
              })
            : { type: "text", value: m[0] },
        );
      }
      last = start + m[0].length;
    }
    if (last < text.length) out.push({ type: "text", value: text.slice(last) });
    return out;
  };

  const walk = (node: MdNode) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "text" && child.value) return split(child.value);
      walk(child);
      return [child];
    });
  };

  return () => (tree: MdNode) => walk(tree);
}
