import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { blockEdit } from "@milkdown/crepe/feature/block-edit";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { cursor } from "@milkdown/crepe/feature/cursor";
import { imageBlock } from "@milkdown/crepe/feature/image-block";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { table } from "@milkdown/crepe/feature/table";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import { commandsCtx, editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { clearTextInCurrentBlockCommand } from "@milkdown/kit/preset/commonmark";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose, insert } from "@milkdown/kit/utils";

import "@milkdown/crepe/theme/common/prosemirror.css";
import "@milkdown/crepe/theme/common/reset.css";
import "@milkdown/crepe/theme/common/block-edit.css";
import "@milkdown/crepe/theme/common/code-mirror.css";
import "@milkdown/crepe/theme/common/cursor.css";
import "@milkdown/crepe/theme/common/image-block.css";
import "@milkdown/crepe/theme/common/link-tooltip.css";
import "@milkdown/crepe/theme/common/list-item.css";
import "@milkdown/crepe/theme/common/placeholder.css";
import "@milkdown/crepe/theme/common/toolbar.css";
import "@milkdown/crepe/theme/common/table.css";

import { attachmentsApi } from "../../api";
import { ApiError, requestFile } from "../../api/http";
import {
  detectCrepeTrigger,
  filterCrepeSuggestions,
  findInlineReferenceSpans,
  matchCrepeCalloutHeader,
  type CrepeSuggestItem,
} from "../../lib/crepeInlineSuggest";
import { normalizeCrepeMarkdown } from "../../lib/wikiCrepeMarkdown";
import { STAGE_TONE } from "../tasks/tones";
import type { Task, WikiPageSummary } from "../../types";

const ATTACHMENT_RE = /^\/api(\/projects\/[^/]+\/attachments\/[^/]+)$/;

const CALLOUT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;
const TOGGLE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`;
const MERMAID_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="M9 6h4a2 2 0 0 1 2 2v7"/></svg>`;

const mwLiveKey = new PluginKey("mightywork-crepe-live");

interface InlinePopupState {
  kind: "wiki" | "task";
  from: number;
  to: number;
  left: number;
  top: number;
  placeAbove: boolean;
  items: CrepeSuggestItem[];
}

export interface WikiCrepeEditorHandle {
  insertMarkdown: (md: string, inline?: boolean) => boolean;
  getMarkdown: () => string | null;
}

interface Props {
  projectId: string;
  projectKey: string;
  pageId: string;
  pages: WikiPageSummary[];
  tasks: Task[];
  value: string;
  /** 충돌 복구 등 외부에서 draft.content 가 교체되었을 때만 증가시켜 에디터를 재동기화 */
  syncSeq: number;
  canUpload: boolean;
  onChange: (nextMarkdown: string) => void;
  onSave: () => void;
}

const WikiCrepeEditor = forwardRef<WikiCrepeEditorHandle, Props>(function WikiCrepeEditor(
  { projectId, projectKey, pageId, pages, tasks, value, syncSeq, canUpload, onChange, onSave },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<CrepeBuilder | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const readyRef = useRef(false);
  const suppressRef = useRef(false);
  const lastEmittedRef = useRef(value);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;

  const [popup, setPopup] = useState<InlinePopupState | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const popupRef = useRef<InlinePopupState | null>(null);
  popupRef.current = popup;
  const activeIdxRef = useRef(0);
  activeIdxRef.current = activeIdx;
  const dismissedKeyRef = useRef<string | null>(null);

  const callbacksRef = useRef({ onChange, onSave, projectId, projectKey, pageId, pages, tasks, canUpload });
  callbacksRef.current = { onChange, onSave, projectId, projectKey, pageId, pages, tasks, canUpload };

  const applySuggestion = useCallback((item: CrepeSuggestItem, currentPopup?: InlinePopupState | null) => {
    const target = currentPopup ?? popupRef.current;
    const view = viewRef.current;
    if (!target || !view) return;
    try {
      const tr = view.state.tr.insertText(item.insertText, target.from, target.to);
      view.dispatch(tr.scrollIntoView());
      view.focus();
    } catch {
      // 위치가 어긋난 경우 무시
    }
    dismissedKeyRef.current = null;
    setPopup(null);
    setActiveIdx(0);
  }, []);

  const applySuggestionRef = useRef(applySuggestion);
  applySuggestionRef.current = applySuggestion;

  useImperativeHandle(
    ref,
    () => ({
      insertMarkdown: (md: string, inline = false) => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return false;
        try {
          return crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            if (inline) {
              insert(md, true)(ctx);
              view.focus();
              return true;
            }
            const parser = ctx.get(parserCtx);
            const parsedDoc = parser(md);
            if (!parsedDoc) return false;
            const { state } = view;
            const { $from } = state.selection;
            const isEmptyTopParagraph =
              $from.depth === 1 && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0;
            let tr = state.tr;
            if (isEmptyTopParagraph) {
              tr = tr.replaceWith($from.before(1), $from.after(1), parsedDoc.content);
            } else {
              const pos = $from.depth >= 1 ? $from.after(1) : state.doc.content.size;
              tr = tr.insert(pos, parsedDoc.content);
            }
            view.dispatch(tr.scrollIntoView());
            view.focus();
            return true;
          });
        } catch {
          return false;
        }
      },
      getMarkdown: () => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return null;
        try {
          return normalizeCrepeMarkdown(crepe.getMarkdown());
        } catch {
          return null;
        }
      },
    }),
    [],
  );

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let cancelled = false;
    readyRef.current = false;
    suppressRef.current = false;
    viewRef.current = null;
    dismissedKeyRef.current = null;
    setPopup(null);
    const blobCache = new Map<string, string>();

    const uploadImageFile = async (file: File): Promise<string> => {
      const cb = callbacksRef.current;
      if (!cb.canUpload) {
        throw new Error("이미지 업로드 권한이 없습니다.");
      }
      try {
        const att = await attachmentsApi.upload(cb.projectId, file, { wiki_page_id: cb.pageId });
        return att.url;
      } catch (e) {
        alert(e instanceof ApiError ? `이미지 업로드 실패: ${String(e.detail)}` : "이미지 업로드에 실패했습니다.");
        throw e;
      }
    };

    const proxyImageUrl = async (url: string): Promise<string> => {
      const match = ATTACHMENT_RE.exec(url);
      if (!match) return url;
      const cached = blobCache.get(url);
      if (cached) return cached;
      try {
        const { blob } = await requestFile(match[1]);
        const blobUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return url;
        }
        blobCache.set(url, blobUrl);
        return blobUrl;
      } catch {
        return url;
      }
    };

    const updateSuggestFromView = (view: EditorView) => {
      if (cancelled) return;
      viewRef.current = view;
      const { state } = view;
      const { selection } = state;
      if (!selection.empty) {
        if (popupRef.current) setPopup(null);
        return;
      }
      const { $from } = selection;
      if (!$from.parent.isTextblock || $from.parent.type.name === "code_block") {
        if (popupRef.current) setPopup(null);
        return;
      }
      // 인라인 코드 마크 내부에서는 자동완성 비활성화
      const activeMarks = $from.marks();
      if (activeMarks.some((m) => m.type.name === "inlineCode" || m.type.name === "code")) {
        if (popupRef.current) setPopup(null);
        return;
      }

      const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\0");
      const cb = callbacksRef.current;
      const trigger = detectCrepeTrigger(textBefore, cb.projectKey);
      if (!trigger) {
        dismissedKeyRef.current = null;
        if (popupRef.current) setPopup(null);
        return;
      }

      const from = $from.pos - trigger.triggerLen;
      const to = $from.pos;
      const triggerSig = `${from}:${trigger.rawText}`;
      if (dismissedKeyRef.current === triggerSig) {
        if (popupRef.current) setPopup(null);
        return;
      }

      const items = filterCrepeSuggestions(trigger, cb.pages, cb.tasks, cb.projectKey, cb.pageId, 8);
      if (items.length === 0) {
        if (popupRef.current) setPopup(null);
        return;
      }

      try {
        const coords = view.coordsAtPos(to);
        const POP_W = 300;
        const POP_H = 260;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const left = Math.max(12, Math.min(coords.left, vw - POP_W - 12));
        const placeAbove = coords.bottom + POP_H + 12 > vh && coords.top > POP_H;
        const top = placeAbove ? Math.max(12, coords.top - 6) : coords.bottom + 6;

        setPopup((prev) => {
          const resetIdx = !prev || prev.from !== from || prev.items[0]?.id !== items[0]?.id;
          if (resetIdx) setActiveIdx(0);
          return { kind: trigger.kind, from, to, left, top, placeAbove, items };
        });
      } catch {
        if (popupRef.current) setPopup(null);
      }
    };

    /** MW-45: 편집 중 [[위키링크]]·MW-n·[!NOTE]/[!TOGGLE] 시각 강조 + 인라인 자동완성 플러그인 */
    const mightyworkLivePlugin = $prose(() => {
      return new Plugin({
        key: mwLiveKey,
        props: {
          decorations(state) {
            const decos: Decoration[] = [];
            const pKey = callbacksRef.current.projectKey;

            state.doc.descendants((node, pos, parent) => {
              if (node.type.name === "code_block") return false;

              // 콜아웃/토글 인용구 블록 강조
              if (node.type.name === "blockquote" && node.firstChild) {
                const firstText = node.firstChild.textContent;
                const matched = matchCrepeCalloutHeader(firstText);
                if (matched) {
                  decos.push(
                    Decoration.node(pos, pos + node.nodeSize, {
                      class: `crepe-callout crepe-callout-${matched.kind}`,
                    }),
                  );
                  // 첫 문단 내 [!NOTE] / [!TOGGLE] 배지 텍스트 강조
                  const pStart = pos + 2; // blockquote(1) + paragraph(1)
                  const pEnd = pStart + node.firstChild.content.size;
                  const markerTo = Math.min(pEnd, pStart + matched.markerLen);
                  if (markerTo > pStart) {
                    decos.push(
                      Decoration.inline(pStart, markerTo, {
                        class: `crepe-callout-badge crepe-badge-${matched.kind}`,
                      }),
                    );
                  }
                }
              }

              // 일반 텍스트 내 [[위키링크]] · MW-n 시각 강조 (인라인 코드 제외)
              if (
                node.isText &&
                node.text &&
                parent?.type.name !== "code_block" &&
                !node.marks.some((m) => m.type.name === "inlineCode" || m.type.name === "code")
              ) {
                for (const span of findInlineReferenceSpans(node.text, pKey)) {
                  decos.push(
                    Decoration.inline(pos + span.from, pos + span.to, {
                      class: span.kind === "wiki" ? "crepe-wikilink-deco" : "crepe-taskref-deco",
                    }),
                  );
                }
              }
              return true;
            });

            return DecorationSet.create(state.doc, decos);
          },
          handleKeyDown(view, event) {
            const cur = popupRef.current;
            if (!cur || cur.items.length === 0) return false;
            if (event.isComposing) return false;

            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActiveIdx((i) => (i + 1) % cur.items.length);
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveIdx((i) => (i - 1 + cur.items.length) % cur.items.length);
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              const chosen = cur.items[activeIdxRef.current] ?? cur.items[0];
              if (chosen) applySuggestionRef.current(chosen, cur);
              return true;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              const raw = view.state.doc.textBetween(cur.from, cur.to, "", "\0");
              dismissedKeyRef.current = `${cur.from}:${raw}`;
              setPopup(null);
              return true;
            }
            return false;
          },
          handleDOMEvents: {
            blur() {
              // 팝오버 클릭(mousedown)이 먼저 처리될 수 있도록 한 틱 뒤 닫기
              window.setTimeout(() => {
                if (!cancelled) setPopup(null);
              }, 120);
              return false;
            },
          },
        },
        view(editorView) {
          viewRef.current = editorView;
          return {
            update(view) {
              updateSuggestFromView(view);
            },
            destroy() {
              viewRef.current = null;
            },
          };
        },
      });
    });

    const initialMd = latestValueRef.current;
    lastEmittedRef.current = initialMd;
    container.innerHTML = "";
    const builder = new CrepeBuilder({
      root: container,
      defaultValue: initialMd,
    });

    builder
      .addFeature(cursor)
      .addFeature(listItem)
      .addFeature(linkTooltip, {
        inputPlaceholder: "링크 URL을 입력하세요…",
      })
      .addFeature(toolbar)
      .addFeature(table)
      .addFeature(codeMirror, {
        searchPlaceholder: "언어 검색",
        noResultText: "결과 없음",
        copyText: "복사",
        previewLabel: "미리보기",
      })
      .addFeature(placeholder, {
        text: '"/" 슬래시 메뉴 · "[[" 위키링크 · 일감 키 입력으로 바로 작성하세요…',
        mode: "block",
      })
      .addFeature(imageBlock, {
        onUpload: uploadImageFile,
        proxyDomURL: proxyImageUrl,
        inlineUploadButton: "업로드",
        inlineConfirmButton: "확인",
        inlineUploadPlaceholderText: "이미지 URL 붙여넣기…",
        blockUploadButton: "파일 업로드",
        blockConfirmButton: "확인",
        blockUploadPlaceholderText: "이미지 URL을 붙여넣거나 파일을 업로드하세요",
        blockCaptionPlaceholderText: "이미지 설명 입력 (선택)",
      })
      .addFeature(blockEdit, {
        textGroup: {
          label: "텍스트",
          text: { label: "본문" },
          h1: { label: "제목 1" },
          h2: { label: "제목 2" },
          h3: { label: "제목 3" },
          h4: { label: "제목 4" },
          h5: { label: "제목 5" },
          h6: { label: "제목 6" },
          quote: { label: "인용" },
          divider: { label: "구분선" },
        },
        listGroup: {
          label: "목록",
          bulletList: { label: "글머리 목록" },
          orderedList: { label: "번호 목록" },
          taskList: { label: "할 일 목록" },
        },
        advancedGroup: {
          label: "고급",
          image: { label: "이미지" },
          codeBlock: { label: "코드 블록" },
          table: { label: "표" },
          math: null,
        },
        buildMenu: (menu) => {
          const mw = menu.addGroup("mightywork", "MightyWork");
          mw.addItem("callout", {
            label: "콜아웃 ([!NOTE])",
            icon: CALLOUT_ICON,
            onRun: (ctx) => {
              ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
              insert("> [!NOTE]\n> 내용을 입력하세요")(ctx);
            },
          });
          mw.addItem("toggle", {
            label: "접이식 토글 ([!TOGGLE])",
            icon: TOGGLE_ICON,
            onRun: (ctx) => {
              ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
              insert("> [!TOGGLE] 제목\n> 접어둘 내용을 입력하세요")(ctx);
            },
          });
          mw.addItem("mermaid", {
            label: "Mermaid 다이어그램",
            icon: MERMAID_ICON,
            onRun: (ctx) => {
              ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
              insert("```mermaid\nflowchart LR\n  A[요청] --> B[처리] --> C[완료]\n```")(ctx);
            },
          });
        },
      });

    builder.editor.use(mightyworkLivePlugin);

    builder.on((listener) => {
      listener.markdownUpdated((_ctx, markdown, prevMarkdown) => {
        if (cancelled || !readyRef.current || suppressRef.current || markdown === prevMarkdown) return;
        const clean = normalizeCrepeMarkdown(markdown);
        if (clean === lastEmittedRef.current) return;
        lastEmittedRef.current = clean;
        callbacksRef.current.onChange(clean);
      });
    });

    crepeRef.current = builder;
    void builder
      .create()
      .then(() => {
        if (cancelled) {
          void builder.destroy().catch(() => {});
          return;
        }
        readyRef.current = true;
      })
      .catch(() => {
        // StrictMode 이중 마운트 중 취소된 경우 무시
      });

    return () => {
      cancelled = true;
      readyRef.current = false;
      crepeRef.current = null;
      viewRef.current = null;
      setPopup(null);
      void builder.destroy().catch(() => {});
      container.innerHTML = "";
      for (const blobUrl of blobCache.values()) {
        URL.revokeObjectURL(blobUrl);
      }
      blobCache.clear();
    };
    // 페이지가 바뀔 때만 에디터 인스턴스를 새로 생성 (한글 IME·커서 유지)
  }, [projectId, pageId]);

  // 외부 교체(편집 충돌 최신 불러오기 등) 시에만 에디터 내용 동기화
  useEffect(() => {
    if (syncSeq === 0) return;
    const crepe = crepeRef.current;
    if (!crepe || !readyRef.current) return;
    const target = latestValueRef.current;
    suppressRef.current = true;
    lastEmittedRef.current = target;
    try {
      crepe.setMarkdown(target);
    } finally {
      queueMicrotask(() => {
        suppressRef.current = false;
      });
    }
  }, [syncSeq]);

  return (
    <div
      className="wiki-crepe-host"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          const crepe = crepeRef.current;
          if (crepe && readyRef.current) {
            const latest = normalizeCrepeMarkdown(crepe.getMarkdown());
            if (latest !== lastEmittedRef.current) {
              lastEmittedRef.current = latest;
              callbacksRef.current.onChange(latest);
            }
          }
          callbacksRef.current.onSave();
        }
      }}
    >
      <div ref={hostRef} className="wiki-crepe-mount" />
      {popup &&
        popup.items.length > 0 &&
        createPortal(
          <div
            className={`crepe-inline-suggest ${popup.placeAbove ? "is-above" : ""}`}
            style={{ left: popup.left, top: popup.top }}
            role="listbox"
            aria-label={popup.kind === "wiki" ? "위키 링크 자동완성" : "일감 참조 자동완성"}
          >
            <div className="crepe-suggest-head">
              <span>{popup.kind === "wiki" ? "[[ 위키 문서 링크" : `${projectKey}- 일감 연결`}</span>
              <span className="muted">↑↓ · Enter</span>
            </div>
            <div className="crepe-suggest-list">
              {popup.items.map((item, idx) => (
                <button
                  key={`${item.kind}:${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIdx}
                  className={`crepe-suggest-item ${idx === activeIdx ? "is-active" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySuggestion(item, popup);
                  }}
                >
                  {item.kind === "task" && item.key && (
                    <span className={`pill ${item.stage ? STAGE_TONE[item.stage] : "tone-idle"}`}>{item.key}</span>
                  )}
                  <span className="crepe-suggest-label">{item.label}</span>
                  {item.meta && <span className="crepe-suggest-meta muted">{item.meta}</span>}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});

export default WikiCrepeEditor;
