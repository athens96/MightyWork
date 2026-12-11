import { wikiApi } from "../api";
import type { WikiPage } from "../types";

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 40;

interface CacheEntry {
  page: WikiPage;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<WikiPage | null>>();

/** 마크다운 본문에서 호버 미리보기용 깨끗한 요약 텍스트를 추출한다. */
export function extractWikiExcerpt(markdown: string, maxChars = 240): string {
  if (!markdown) return "";
  const cleaned = markdown
    // 코드 펜스 제거
    .replace(/```[\s\S]*?```/g, " [코드] ")
    .replace(/~~~[\s\S]*?~~~/g, " [코드] ")
    // 콜아웃·토글 마커 정리
    .replace(/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION|TOGGLE\+?)\]\s*/gim, "")
    .replace(/^>\s?/gm, "")
    // 헤딩 기호 제거
    .replace(/^#{1,6}\s+/gm, "")
    // 이미지 → 대체 텍스트
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => (alt ? `[이미지: ${alt}]` : "[이미지]"))
    // 마크다운 링크 → 표시 텍스트
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // [[대상|라벨]] / [[대상]] → 라벨
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    // 체크박스/목록/표 구분선 정리
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "• ")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/gm, "")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}

export async function fetchWikiPreview(projectId: string, pageId: string): Promise<WikiPage | null> {
  const key = `${projectId}:${pageId}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && now - hit.fetchedAt < CACHE_TTL_MS) {
    // LRU 갱신
    cache.delete(key);
    cache.set(key, hit);
    return hit.page;
  }

  const pending = inflight.get(key);
  if (pending) return pending;

  const promise = wikiApi
    .get(projectId, pageId)
    .then((page) => {
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest) cache.delete(oldest);
      }
      cache.set(key, { page, fetchedAt: Date.now() });
      return page;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

export function invalidateWikiPreview(projectId: string, pageId?: string) {
  if (pageId) {
    cache.delete(`${projectId}:${pageId}`);
    return;
  }
  const prefix = `${projectId}:`;
  for (const k of [...cache.keys()]) {
    if (k.startsWith(prefix)) cache.delete(k);
  }
}
