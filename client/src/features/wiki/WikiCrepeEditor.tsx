import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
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
import { insert } from "@milkdown/kit/utils";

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
import { normalizeCrepeMarkdown } from "../../lib/wikiCrepeMarkdown";

const ATTACHMENT_RE = /^\/api(\/projects\/[^/]+\/attachments\/[^/]+)$/;

const CALLOUT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;
const TOGGLE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`;

export interface WikiCrepeEditorHandle {
  insertMarkdown: (md: string, inline?: boolean) => void;
  getMarkdown: () => string | null;
}

interface Props {
  projectId: string;
  pageId: string;
  value: string;
  /** 충돌 복구 등 외부에서 draft.content 가 교체되었을 때만 증가시켜 에디터를 재동기화 */
  syncSeq: number;
  canUpload: boolean;
  onChange: (nextMarkdown: string) => void;
  onSave: () => void;
}

const WikiCrepeEditor = forwardRef<WikiCrepeEditorHandle, Props>(function WikiCrepeEditor(
  { projectId, pageId, value, syncSeq, canUpload, onChange, onSave },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<CrepeBuilder | null>(null);
  const readyRef = useRef(false);
  const suppressRef = useRef(false);
  const lastEmittedRef = useRef(value);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;

  const callbacksRef = useRef({ onChange, onSave, projectId, pageId, canUpload });
  callbacksRef.current = { onChange, onSave, projectId, pageId, canUpload };

  useImperativeHandle(
    ref,
    () => ({
      insertMarkdown: (md: string, inline = false) => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return;
        try {
          crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            if (inline) {
              insert(md, true)(ctx);
              view.focus();
              return;
            }
            const parser = ctx.get(parserCtx);
            const parsedDoc = parser(md);
            if (!parsedDoc) return;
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
          });
        } catch {
          // 에디터가 아직 준비 중이거나 파괴된 경우 무시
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
        text: '"/"를 입력해 블록을 추가하거나 바로 작성하세요…',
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
        },
      });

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
    if (!crepe) return;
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
    </div>
  );
});

export default WikiCrepeEditor;
