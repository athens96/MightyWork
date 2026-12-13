import { http, request } from "./http";

export interface BriefQuery {
  question: string;
  focus?: string;
  include_comments: boolean;
  include_linked: boolean;
  limit?: number;
}

export interface InboxRow {
  id: string;
  title: string;
  key: string | null;
  updated_at: string;
  reason: "undocumented" | "draft" | "review" | "expired" | "changed" | "stale" | "recent";
}

export interface KnowledgeInbox {
  undocumented_count: number;
  review_count: number;
  undocumented: InboxRow[];
  review: InboxRow[];
  recent_tasks: InboxRow[];
  recent_pages: InboxRow[];
}

export interface BriefPassage {
  kind: "body" | "decision" | "definition" | "comment" | "open" | "done";
  text: string;
  item_id: string | null;
  updated_at: string | null;
}

export interface BriefSource {
  ref: string;
  kind: "task" | "wiki" | "glossary" | "entity";
  id: string;
  key: string | null;
  title: string;
  link: string;
  status: string | null;
  category: string | null;
  verification: "verified" | "expired" | "changed" | "stale" | "unverified" | null;
  updated_at: string;
  reason: "focus" | "match" | "linked";
  passages: BriefPassage[];
}

export interface BriefEvidence {
  question: string;
  sources: BriefSource[];
  connections: { source: string; target: string; kind: string }[];
}

export interface KnowledgeBrief extends BriefEvidence {
  terms: string[];
  truncated: boolean;
  revision: string;
  model: { name: string; host: string } | null;
}

export interface SummaryItem {
  kind: "answer" | "decision" | "action" | "caution";
  text: string;
  source: string;
  quote: string;
}

export const briefApi = {
  inbox: (projectId: string, offset = 0) =>
    http.get<KnowledgeInbox>(`/projects/${projectId}/knowledge/inbox?offset=${offset}&limit=5`),
  find: (projectId: string, query: BriefQuery) =>
    http.post<KnowledgeBrief>(`/projects/${projectId}/knowledge/brief`, query),
  summarize: (projectId: string, query: BriefQuery, revision: string, refs: string[], signal: AbortSignal) =>
    request<{ items: SummaryItem[] }>(`/projects/${projectId}/knowledge/brief/summarize`, {
      method: "POST",
      body: JSON.stringify({ query, revision, refs }),
      signal,
    }),
};
