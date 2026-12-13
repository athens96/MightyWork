import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { attachmentsApi, membersApi, tasksApi, wikiApi } from "../../api";
import { ApiError, saveBlob } from "../../api/http";
import { useAuth } from "../../auth/AuthContext";
import type { Attachment, CustomWikiTemplate, CustomWikiTemplateCreate, LocalGraph, PageLinks, UnlinkedMention, User, WikiComment, WikiPage as WikiPageType, WikiPageSummary, WikiShareConfig } from "../../types";
import { LocalGraphView } from "./LocalGraphView";
import { ExportMenu } from "./ExportMenu";
import { PropertiesBar, PropertiesEditor } from "./pageProps";
import { sameWikiDraft, toDraft, type WikiDraft as Draft } from "../../lib/wikiMerge";
import { WikiMergeDialog } from "./WikiMergeDialog";
import { WikiComments } from "./WikiComments";
import { WikiHistoryDrawer } from "./WikiHistoryDrawer";
import { WikiIndex } from "./WikiIndex";
import { WikiTemplateModal } from "./WikiTemplateModal";
import type { WikiCrepeEditorHandle } from "./WikiCrepeEditor";

const WikiCrepeEditor = lazy(() => import("./WikiCrepeEditor"));
const WIKI_EDITOR_MODE_KEY = "mw:wiki-editor-mode";
type WikiEditorMode = "wysiwyg" | "source";

function loadWikiEditorMode(): WikiEditorMode {
  try {
    return localStorage.getItem(WIKI_EDITOR_MODE_KEY) === "source" ? "source" : "wysiwyg";
  } catch {
    return "wysiwyg";
  }
}
import { useCurrentProject } from "../projects/ProjectLayout";
import { EditorSuggestBar, useEditorSuggest } from "../../components/EditorSuggest";
import { ChevronIcon, EditIcon, HistoryIcon, PaperclipIcon, PlusIcon, SparklesIcon, StarIcon, TrashIcon } from "../../components/icons";
import { briefPath } from "../../lib/knowledgeBrief";
import { Markdown, TableOfContents } from "../../components/Markdown";
import { TaskBlockRenderer } from "../../components/TaskBlockRenderer";
import { MarkdownToolbar } from "../../components/MarkdownToolbar";
import { RefreshButton } from "../../components/RefreshButton";
import { extractHeadings } from "../../lib/markdownHelpers";
import { clearDraft, loadDraft, saveDraft, useBeforeUnloadWarning, type SavedDraft } from "../../lib/draftStorage";
import { can } from "../../lib/permissions";
import { recordRecent, removeBookmark, togglePin, useNavBookmarks } from "../../lib/recentsAndPins";
import type { ProjectEventDetail } from "../../lib/sse";
import { useProjectSSE } from "../../lib/useProjectSSE";
import { extractImageFile, insertUploadedImage } from "../../lib/editorUpload";
import { timeAgo, todayYmd } from "../../lib/time";
import { useAutoRefresh } from "../../lib/useAutoRefresh";
import { useLinkResolver } from "../../lib/useLinkResolver";
import { applyInlineCommentHighlights, getWikiVerifyState, renderWikiTemplateText } from "../../lib/wikiHealth";
import { invalidateWikiPreview } from "../../lib/wikiPreviewCache";
import { decidePageSyncAction, planWikiRefresh } from "../../lib/wikiRefresh";
import { collectDescendantIds, WIKI_TEMPLATES, type WikiTemplate } from "../../lib/wikiTemplates";
import { injectTaskKeyIntoChecklist, injectTaskKeyIntoSelection } from "../../lib/wikiToTask";
import { insertTaskBlock } from "../../lib/wikiTaskBlock";
import { LinkedTasks, TaskBlockPicker, WikiTaskBlock } from "./WikiTaskLists";
import { useWikiTasks } from "./useWikiTasks";
import { WikiTree } from "./WikiTree";

export function WikiPage() {
  const project = useCurrentProject();
  const { user: me } = useAuth();
  const basePath = `/projects/${project.id}/wiki`;
  const canCreate = can(project, "create");
  const canEdit = can(project, "edit");
  const canDelete = can(project, "delete");
  const canAdmin = can(project, "admin");
  const { pageId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [pages, setPages] = useState<WikiPageSummary[]>([]);
  const [page, setPage] = useState<WikiPageType | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(toDraft(null));
  const [pendingDraft, setPendingDraft] = useState<SavedDraft<Draft> | null>(null);
  const [mergeMine, setMergeMine] = useState<Draft | null>(null);
  const [restoredBase, setRestoredBase] = useState<SavedDraft<Draft> | null>(null);
  const [saving, setSaving] = useState(false);
  const [draftFailed, setDraftFailed] = useState(false);
  const refreshRequest = useRef(0);
  const [conflict, setConflict] = useState<WikiPageType | null>(null);
  const [comments, setComments] = useState<WikiComment[]>([]);
  const [members, setMembers] = useState<User[]>([]);
  const taskData = useWikiTasks(project, me?.id, members);
  const { tasks: projectTasks, reloadTasks, reloadTaskMetadata } = taskData;
  const renderTaskBlock = useCallback(
    (raw: string) => <WikiTaskBlock raw={raw} data={taskData} preview={editing} />,
    [taskData, editing],
  );
  const [aliasDraft, setAliasDraft] = useState("");
  const [mentions, setMentions] = useState<UnlinkedMention[]>([]);
  const [graph, setGraph] = useState<LocalGraph | null>(null);
  const [graphDepth, setGraphDepth] = useState<1 | 2>(1);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const attInput = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const crepeRef = useRef<WikiCrepeEditorHandle>(null);
  const [editorMode, setEditorMode] = useState<WikiEditorMode>(loadWikiEditorMode);
  const [editorSyncSeq, setEditorSyncSeq] = useState(0);
  const [wikiLinkPickerOpen, setWikiLinkPickerOpen] = useState(false);
  const [wikiLinkQuery, setWikiLinkQuery] = useState("");
  const [editorCursor, setEditorCursor] = useState(0);

  const switchEditorMode = (next: WikiEditorMode) => {
    if (editorMode === "wysiwyg" && next === "source") {
      const latest = crepeRef.current?.getMarkdown();
      if (latest !== null && latest !== undefined) {
        setDraft((d) => (d.content === latest ? d : { ...d, content: latest }));
      }
    }
    setEditorMode(next);
    setWikiLinkPickerOpen(false);
    try {
      localStorage.setItem(WIKI_EDITOR_MODE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };
  const [importing, setImporting] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [customTemplates, setCustomTemplates] = useState<CustomWikiTemplate[]>([]);
  const [tplModalOpen, setTplModalOpen] = useState(false);
  const [tplModalDraft, setTplModalDraft] = useState<CustomWikiTemplateCreate | null>(null);
  const [verifyMenuOpen, setVerifyMenuOpen] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [shareConfig, setShareConfig] = useState<WikiShareConfig | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareExpiryDays, setShareExpiryDays] = useState<number>(0);
  const [splitPageId, setSplitPageId] = useState<string | null>(null);
  const [splitPage, setSplitPage] = useState<WikiPageType | null>(null);
  const [inlineComposer, setInlineComposer] = useState<{ quote: string; top: number; left: number; body: string } | null>(null);
  const [inlineBusy, setInlineBusy] = useState(false);
  const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [selectionPop, setSelectionPop] = useState<{ text: string; top: number; left: number } | null>(null);
  const [createdNotice, setCreatedNotice] = useState<{ id: string; key: string; linked: boolean } | null>(null);
  const creatingTask = useRef(false);
  const mdWrapRef = useRef<HTMLDivElement>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const pageRef = useRef(page);
  pageRef.current = page;
  const pageIdRef = useRef(pageId);
  pageIdRef.current = pageId;
  const suggest = useEditorSuggest(draft.content, editorCursor, pages, members);
  const { pins } = useNavBookmarks();
  const isPagePinned = Boolean(page && pins.some((p) => p.kind === "wiki" && p.id === page.id));

  useEffect(() => {
    if (!page) return;
    recordRecent({
      kind: "wiki",
      id: page.id,
      projectId: project.id,
      projectKey: project.key,
      label: project.key,
      title: page.title,
      path: `${basePath}/${page.id}`,
    });
  }, [page?.id, page?.title, project.id, project.key, basePath]);

  // HWP·HWPX·DOCX·PDF·Markdown 단일 파일 또는 Obsidian Vault ZIP 일괄 가져오기
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    try {
      if (file.name.toLowerCase().endsWith(".zip")) {
        const res = await wikiApi.importVault(project.id, file);
        await reloadTree();
        alert(`Obsidian Vault 가져오기 완료: 문서 ${res.created_count}개를 가져왔습니다.`);
        if (res.pages[0]?.id) navigate(`${basePath}/${res.pages[0].id}`);
      } else {
        const created = await wikiApi.import(project.id, file);
        await reloadTree();
        navigate(`${basePath}/${created.id}`);
      }
    } catch (e) {
      alert(e instanceof ApiError ? `가져오기 실패: ${String(e.detail)}` : "가져오기에 실패했습니다.");
    } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const [links, setLinks] = useState<PageLinks | null>(null);

  const reloadTree = useCallback(() => wikiApi.list(project.id).then(setPages), [project.id]);

  useEffect(() => {
    reloadTree();
    membersApi.list(project.id).then((m) => setMembers(m.flatMap((x) => (x.user ? [x.user] : []))), () => {});
    void reloadTasks();
    void reloadTaskMetadata();
    wikiApi.listTemplates(project.id).then(setCustomTemplates, () => {});
  }, [reloadTree, project.id, reloadTasks, reloadTaskMetadata]);

  // 새 페이지 생성 직후에는 navigate state 로 편집 모드 진입
  const openInEditMode = (location.state as { edit?: boolean } | null)?.edit === true;

  useEffect(() => {
    setEditing(false);
    setConflict(null);
    setMergeMine(null);
    setRestoredBase(null);
    setDraftFailed(false);
    setSaving(false);
    setNavOpen(false);
    setSelectionPop(null);
    setInlineComposer(null);
    setVerifyMenuOpen(false);
    setShareMenuOpen(false);
    setShareConfig(null);
    setShareCopied(false);
    setFocusedCommentId(null);
    setCreatedNotice(null);
    setPage(null);
    if (!pageId) return;
    let cancelled = false;
    wikiApi.get(project.id, pageId).then(
      (p) => {
        if (cancelled) return;
        setPage(p);
        if (openInEditMode) {
          setDraft(toDraft(p));
          setEditing(true);
        }
      },
      () => !cancelled && setPage(null),
    );
    return () => {
      cancelled = true;
    };
    // 페이지 전환(pageId 변경) 시에만 실행
  }, [pageId]);

  const insertLiveTasks = (markdown: string): boolean => {
    if (editorMode === "wysiwyg") return crepeRef.current?.insertMarkdown(markdown) ?? false;
    const editor = editorRef.current;
    if (!editor) return false;
    const next = insertTaskBlock(draft.content, editor.selectionEnd, markdown);
    setDraft((d) => ({ ...d, content: next.content }));
    setEditorCursor(next.cursor);
    requestAnimationFrame(() => {
      editor.focus();
      editor.setSelectionRange(next.cursor, next.cursor);
    });
    return true;
  };

  const createPage = async (parentId: string | null, title = "제목 없음") => {
    const created = await wikiApi.create(project.id, { title, parent_id: parentId });
    await reloadTree();
    navigate(`${basePath}/${created.id}`, { state: { edit: true } });
  };

  const createFromTemplate = async (tpl: WikiTemplate, parentId: string | null = null) => {
    setTplOpen(false);
    const today = todayYmd();
    const created = await wikiApi.create(project.id, {
      title: tpl.makeTitle(today),
      content: tpl.makeContent(today),
      parent_id: parentId,
      page_type: tpl.page_type,
      status: tpl.status,
      tags: [...tpl.tags],
    });
    await reloadTree();
    navigate(`${basePath}/${created.id}`, { state: { edit: true } });
  };

  const createFromCustomTemplate = async (tpl: CustomWikiTemplate, parentId: string | null = null) => {
    setTplOpen(false);
    const today = todayYmd();
    const title = renderWikiTemplateText(tpl.title_template || tpl.name, today).trim() || tpl.name;
    const content = renderWikiTemplateText(tpl.content, today);
    const created = await wikiApi.create(project.id, {
      title,
      content,
      parent_id: parentId,
      page_type: tpl.page_type ?? undefined,
      status: tpl.status ?? undefined,
      tags: [...tpl.tags],
    });
    await reloadTree();
    navigate(`${basePath}/${created.id}`, { state: { edit: true } });
  };

  // MW-52: 좌/우 분할 문서 보기(Split Pane) 보조 문서 로드
  useEffect(() => {
    if (!splitPageId) {
      setSplitPage(null);
      return;
    }
    let active = true;
    wikiApi.get(project.id, splitPageId).then(
      (p) => active && setSplitPage(p),
      () => active && setSplitPage(null),
    );
    return () => {
      active = false;
    };
  }, [project.id, splitPageId]);

  const toggleSplitPane = () => {
    if (splitPageId) {
      setSplitPageId(null);
      return;
    }
    const other = pages.find((p) => p.id !== page?.id) ?? pages[0];
    if (other) setSplitPageId(other.id);
  };

  const toggleShareMenu = async () => {
    if (!page) return;
    if (shareMenuOpen) {
      setShareMenuOpen(false);
      return;
    }
    setShareMenuOpen(true);
    setVerifyMenuOpen(false);
    setShareBusy(true);
    try {
      const cfg = await wikiApi.getShare(project.id, page.id);
      setShareConfig(cfg);
    } finally {
      setShareBusy(false);
    }
  };

  const updateShare = async (opts: { enabled: boolean; expires_days?: number | null; rotate_token?: boolean }) => {
    if (!page || shareBusy) return;
    setShareBusy(true);
    try {
      const cfg = await wikiApi.saveShare(project.id, page.id, opts);
      setShareConfig(cfg);
    } finally {
      setShareBusy(false);
    }
  };

  const copyShareUrl = async () => {
    if (!shareConfig?.token) return;
    const fullUrl = `${window.location.origin}/share/wiki/${shareConfig.token}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 1800);
    } catch {
      window.prompt("공유 링크를 복사하세요:", fullUrl);
    }
  };

  const applyVerify = async (opts: { valid_days?: number; clear?: boolean }) => {
    if (!page || verifyBusy) return;
    setVerifyBusy(true);
    setVerifyMenuOpen(false);
    try {
      const updated = await wikiApi.verify(project.id, page.id, opts);
      if (pageIdRef.current === updated.id) {
        if (editingRef.current) setConflict(updated);
        else setPage(updated);
      }
      invalidateWikiPreview(project.id, updated.id);
      reloadTree();
    } finally {
      setVerifyBusy(false);
    }
  };

  const submitInlineComment = async () => {
    if (!page || !inlineComposer || !inlineComposer.body.trim() || inlineBusy) return;
    setInlineBusy(true);
    try {
      const created = await wikiApi.createComment(project.id, page.id, inlineComposer.body.trim(), inlineComposer.quote);
      setComments((prev) => [...prev, created]);
      setInlineComposer(null);
      setFocusedCommentId(created.id);
      requestAnimationFrame(() => {
        document.getElementById(`wiki-comment-${created.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    } finally {
      setInlineBusy(false);
    }
  };

  // MW-47: 미해결 인라인 댓글의 인용문 본문 하이라이트 적용
  useEffect(() => {
    if (editing || !page || !mdWrapRef.current) return;
    const unresolvedQuotes = comments
      .filter((c) => !c.resolved && c.quote)
      .map((c) => ({ commentId: c.id, quote: c.quote! }));
    if (unresolvedQuotes.length === 0) return;
    return applyInlineCommentHighlights(mdWrapRef.current, unresolvedQuotes, focusedCommentId, (commentId) => {
      setFocusedCommentId(commentId);
      document.getElementById(`wiki-comment-${commentId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [editing, page?.id, page?.content, comments, focusedCommentId]);

  const movePage = async (targetId: string, newParentId: string | null) => {
    try {
      const updated = await wikiApi.update(project.id, targetId, { parent_id: newParentId });
      await reloadTree();
      if (pageIdRef.current === targetId) {
        if (editingRef.current) setConflict(updated);
        else setPage(updated);
      }
    } catch (e) {
      alert(e instanceof ApiError ? String(e.detail) : "페이지 이동에 실패했습니다.");
    }
  };

  // [[없는 페이지]] 클릭 → 그 제목으로 새 페이지 (생성 권한 있을 때만)
  const onMissing = useCallback(
    (title: string) => {
      if (confirm(`'${title}' 페이지가 아직 없습니다. 새로 만들까요?`)) createPage(null, title);
    },
    [project.id], // createPage 는 project 에만 의존
  );
  const resolver = useLinkResolver(project, {
    pages,
    tasks: projectTasks,
    onMissing: canCreate ? onMissing : undefined,
  });

  const relationRequest = useRef(0);
  const reloadRelations = useCallback(
    async (id: string) => {
      const request = ++relationRequest.current;
      const [nextLinks, nextMentions, nextGraph] = await Promise.allSettled([
        wikiApi.links(project.id, id),
        wikiApi.unlinkedMentions(project.id, id),
        wikiApi.graph(project.id, id, graphDepth),
      ]);
      if (request !== relationRequest.current || pageIdRef.current !== id) return;
      if (nextLinks.status === "fulfilled") setLinks(nextLinks.value);
      if (nextMentions.status === "fulfilled") setMentions(nextMentions.value);
      if (nextGraph.status === "fulfilled") setGraph(nextGraph.value);
    },
    [project.id, graphDepth],
  );
  const reloadLinks = useCallback(
    async (id: string) => {
      const [, nextFiles, nextComments] = await Promise.allSettled([
        reloadRelations(id),
        attachmentsApi.list(project.id, { wiki_page_id: id }),
        wikiApi.listComments(project.id, id),
      ]);
      if (pageIdRef.current !== id) return;
      if (nextFiles.status === "fulfilled") setAttachments(nextFiles.value);
      if (nextComments.status === "fulfilled") setComments(nextComments.value);
    },
    [project.id, reloadRelations],
  );
  useEffect(() => {
    setLinks(null);
    setAttachments([]);
    setMentions([]);
    setGraph(null);
    setComments([]);
    if (pageId) reloadLinks(pageId);
  }, [pageId, reloadLinks]);

  // 활성 페이지 단건 재조회 (편집 중이면 초안을 덮어쓰지 않고 충돌 배너만 띄움)
  const reloadActivePage = useCallback(
    async (id: string) => {
      const request = ++refreshRequest.current;
      try {
        const latest = await wikiApi.get(project.id, id);
        if (request !== refreshRequest.current || pageIdRef.current !== id) return;
        const action = decidePageSyncAction(editingRef.current, pageRef.current?.updated_at, latest.updated_at);
        if (action === "replace") {
          setPage(latest);
        } else if (action === "conflict") {
          setConflict(latest);
        }
      } catch (e) {
        if (request !== refreshRequest.current || pageIdRef.current !== id) return;
        if (e instanceof ApiError && e.status === 404 && !editingRef.current) {
          setPage(null);
          navigate(basePath, { replace: true });
        }
      }
    },
    [project.id, basePath, navigate],
  );

  const reloadAll = useCallback(async () => {
    const tasks: Promise<unknown>[] = [reloadTree()];
    const activeId = pageIdRef.current;
    if (activeId) {
      tasks.push(reloadTasks(), reloadTaskMetadata());
      tasks.push(reloadActivePage(activeId));
      tasks.push(reloadLinks(activeId));
    }
    await Promise.all(tasks);
  }, [reloadTree, reloadActivePage, reloadLinks, reloadTasks, reloadTaskMetadata]);

  const { refreshing, lastUpdated, refresh, markUpdated } = useAutoRefresh(reloadAll, {
    intervalMs: 30_000,
    shortcutKey: true,
  });

  const sseHandlersRef = useRef({ reloadTree, reloadActivePage, reloadLinks, reloadRelations, reloadAll, markUpdated });
  sseHandlersRef.current = { reloadTree, reloadActivePage, reloadLinks, reloadRelations, reloadAll, markUpdated };

  // MW-39 & MW-40: Layout 의 단일 프로젝트 SSE 스트림을 공유 구독 + 재연결 시 전체 동기화
  const sseTimersRef = useRef<{
    wiki?: number;
    link?: number;
    pendingTree: boolean;
    pendingPage: boolean;
    pendingLinks: boolean;
  }>({ pendingTree: false, pendingPage: false, pendingLinks: false });

  useEffect(() => {
    const t = sseTimersRef.current;
    return () => {
      if (t.wiki) window.clearTimeout(t.wiki);
      if (t.link) window.clearTimeout(t.link);
      t.wiki = undefined;
      t.link = undefined;
      t.pendingTree = false;
      t.pendingPage = false;
      t.pendingLinks = false;
    };
  }, [project.id]);

  const handleWikiProjectEvent = useCallback(
    (msg: ProjectEventDetail) => {
      const h = sseHandlersRef.current;
      const t = sseTimersRef.current;
      const activeId = pageIdRef.current;
      const plan = planWikiRefresh(msg.event, msg.data, activeId);

      if (plan.comments && activeId) {
        wikiApi.listComments(project.id, activeId).then((list) => {
          if (pageIdRef.current === activeId) {
            setComments(list);
            h.markUpdated();
          }
        }, () => {});
        return;
      }

      if (plan.tree || plan.page) {
        t.pendingTree = t.pendingTree || plan.tree;
        t.pendingPage = t.pendingPage || plan.page;
        t.pendingLinks = t.pendingLinks || plan.links;
        if (t.wiki) window.clearTimeout(t.wiki);
        t.wiki = window.setTimeout(() => {
          const needTree = t.pendingTree;
          const needPage = t.pendingPage;
          const needLinks = t.pendingLinks;
          t.pendingTree = false;
          t.pendingPage = false;
          t.pendingLinks = false;
          t.wiki = undefined;
          const latestH = sseHandlersRef.current;
          const jobs: Promise<unknown>[] = [];
          if (needTree) jobs.push(latestH.reloadTree());
          const curId = pageIdRef.current;
          if (curId && needPage) jobs.push(latestH.reloadActivePage(curId));
          if (curId && needLinks) jobs.push(latestH.reloadLinks(curId));
          if (jobs.length > 0) void Promise.all(jobs).then(latestH.markUpdated, () => {});
        }, 150);
        return;
      }

      if (plan.pipeline) void reloadTaskMetadata();
      if (plan.tasks) {
        if (t.link) window.clearTimeout(t.link);
        t.link = window.setTimeout(() => {
          t.link = undefined;
          const curId = pageIdRef.current;
          const latestH = sseHandlersRef.current;
          const jobs = [reloadTasks()];
          if (curId) jobs.push(latestH.reloadRelations(curId));
          void Promise.all(jobs).then(latestH.markUpdated, () => {});
        }, 250);
      }
    },
    [project.id, reloadTasks, reloadTaskMetadata],
  );

  const handleWikiProjectReconnect = useCallback(() => {
    const h = sseHandlersRef.current;
    void h.reloadAll().then(h.markUpdated, () => {});
  }, []);

  const liveStatus = useProjectSSE(project.id, handleWikiProjectEvent, handleWikiProjectReconnect);

  // 링크 안 된 언급 → [[링크]] 로 바꾸기 (편집 권한)
  const linkMentions = async (sources: UnlinkedMention[]) => {
    if (!page || sources.length === 0) return;
    await wikiApi.linkMentions(project.id, page.id, sources);
    await reloadLinks(page.id);
  };

  const addAlias = () => {
    const v = aliasDraft.trim();
    if (v && !draft.aliases.some((a) => a.toLowerCase() === v.toLowerCase())) setDraft({ ...draft, aliases: [...draft.aliases, v] });
    setAliasDraft("");
  };

  /** 상위 페이지 경로(루트 → 부모 순) */
  const ancestors = (parentId: string | null): WikiPageSummary[] => {
    const chain: WikiPageSummary[] = [];
    for (let id = parentId; id; ) {
      const parent = pages.find((p) => p.id === id);
      if (!parent || chain.includes(parent)) break;
      chain.unshift(parent);
      id = parent.parent_id;
    }
    return chain;
  };

  const draftKey = page ? `wiki:${project.id}:${page.id}` : null;
  const isDraftDirty = Boolean(editing && page && !sameWikiDraft(draft, page));
  useBeforeUnloadWarning(isDraftDirty);

  // 이탈 직전 500ms 이내에 바꾼 내용도 기록한다.
  const flushDraft = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!editing || !page || !draftKey) return;
    if (!isDraftDirty) {
      clearDraft(draftKey);
      flushDraft.current = null;
      setDraftFailed(false);
      return;
    }
    const persist = () => saveDraft(draftKey, draft,
      restoredBase ? restoredBase.baseUpdatedAt : page.updated_at,
      restoredBase ? restoredBase.base : toDraft(page));
    flushDraft.current = persist;
    const id = window.setTimeout(() => {
      setDraftFailed(!persist());
      flushDraft.current = null;
    }, 500);
    return () => window.clearTimeout(id);
  }, [editing, page, draftKey, draft, isDraftDirty, restoredBase]);
  useEffect(() => {
    const flush = () => {
      flushDraft.current?.();
      flushDraft.current = null;
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [draftKey]);

  // 페이지 로드 시 저장되지 않은 로컬 초안 확인
  useEffect(() => {
    if (!page || !draftKey || !canEdit || editing) {
      setPendingDraft(null);
      return;
    }
    const saved = loadDraft<Draft>(draftKey);
    if (saved?.data && !sameWikiDraft({ ...toDraft(page), ...saved.data }, page)) {
      setPendingDraft(saved);
    } else {
      setPendingDraft(null);
    }
  }, [page?.id, page?.updated_at, draftKey, canEdit, editing]);

  useEffect(() => {
    document.body.classList.toggle("mw-focus-mode", focusMode);
    return () => document.body.classList.remove("mw-focus-mode");
  }, [focusMode]);

  useEffect(() => {
    if (!focusMode) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable='true']");
      if (!typing && e.key === "Escape") setFocusMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

  const startEdit = () => {
    if (!page) return;
    setDraft(toDraft(page));
    setRestoredBase(null);
    setConflict(null);
    setEditing(true);
  };

  const restorePendingDraft = () => {
    if (!page || !pendingDraft) return;
    const changed = pendingDraft.baseUpdatedAt !== page.updated_at;
    setDraft({ ...toDraft(page), ...pendingDraft.data });
    setPendingDraft(null);
    setRestoredBase(changed ? pendingDraft : null);
    setConflict(changed ? page : null);
    setEditing(true);
  };

  const discardPendingDraft = () => {
    flushDraft.current = null;
    if (draftKey) clearDraft(draftKey);
    setPendingDraft(null);
  };

  const cancelEdit = () => {
    if (isDraftDirty && !confirm("저장하지 않은 변경사항을 버릴까요?")) return;
    discardPendingDraft();
    if (conflict) setPage(conflict);
    setConflict(null);
    setMergeMine(null);
    setRestoredBase(null);
    setEditing(false);
  };

  const currentDraft = () => {
    const content = editorMode === "wysiwyg" ? crepeRef.current?.getMarkdown() ?? draft.content : draft.content;
    return content === draft.content ? draft : { ...draft, content };
  };

  const applyMerge = (merged: Draft) => {
    if (!conflict) return;
    refreshRequest.current++;
    setPage(conflict);
    setDraft(merged);
    setEditorSyncSeq((n) => n + 1);
    setConflict(null);
    setMergeMine(null);
    setRestoredBase(null);
  };

  const save = async () => {
    if (!page || saving) return;
    const mine = currentDraft();
    if (conflict) {
      setMergeMine(mine);
      return;
    }
    setSaving(true);
    try {
      const updated = await wikiApi.update(project.id, page.id, { ...mine, expected_updated_at: page.updated_at });
      invalidateWikiPreview(project.id, updated.id);
      void reloadTree();
      if (pageIdRef.current !== page.id) return;
      refreshRequest.current++;
      discardPendingDraft();
      setConflict(null);
      setPage(updated);
      setEditing(false);
      void reloadLinks(updated.id);
    } catch (e) {
      if (pageIdRef.current !== page.id) return;
      if (e instanceof ApiError && e.status === 409) {
        const latest = await wikiApi.get(project.id, page.id).catch(() => null);
        if (pageIdRef.current !== page.id) return;
        if (latest) {
          setConflict(latest);
          setMergeMine(mine);
          return;
        }
      }
      alert(e instanceof ApiError ? String(e.detail) : "저장에 실패했습니다.");
    } finally {
      if (pageIdRef.current === page.id) setSaving(false);
    }
  };

  // MW-8: 위키 체크리스트 항목 또는 드래그 선택한 텍스트로 원클릭 일감 생성 + MW-n 키 자동 삽입
  const createTaskFromWiki = useCallback(
    async (rawText: string, mode: "checklist" | "selection") => {
      if (!page || !canCreate || !canEdit || creatingTask.current) return;
      const clean = rawText.replace(/\s+/g, " ").trim();
      if (!clean) return;
      creatingTask.current = true;
      setSelectionPop(null);
      window.getSelection()?.removeAllRanges();
      try {
        const created = await tasksApi.create(project.id, {
          title: clean.slice(0, 180),
          description: `출처 위키: [[${page.title}]]\n\n> ${clean}`,
        });
        const key = `${project.key}-${created.number}`;
        const inject = mode === "checklist" ? injectTaskKeyIntoChecklist : injectTaskKeyIntoSelection;
        const content = inject(page.content, rawText, key);
        let linked = false;
        try {
          const updated = await wikiApi.update(project.id, page.id, { content, expected_updated_at: page.updated_at });
          linked = true;
          invalidateWikiPreview(project.id, updated.id);
          if (pageIdRef.current === page.id) {
            if (editingRef.current) setConflict(updated);
            else setPage(updated);
          }
        } catch {
          // 이미 생성한 일감은 출처 링크로 찾을 수 있다. 재생성하거나 문서를 강제로 덮어쓰지 않는다.
          if (pageIdRef.current === page.id) void reloadActivePage(page.id);
        }
        if (pageIdRef.current !== page.id) return;
        setCreatedNotice({ id: created.id, key, linked });
        void reloadTasks();
        void reloadRelations(page.id);
      } catch (e) {
        if (pageIdRef.current === page.id) alert(e instanceof ApiError ? String(e.detail) : "일감을 만들지 못했습니다.");
      } finally {
        creatingTask.current = false;
      }
    },
    [page, project.id, project.key, canCreate, canEdit, reloadActivePage, reloadTasks, reloadRelations],
  );

  const convertChecklist = useCallback((text: string) => void createTaskFromWiki(text, "checklist"), [createTaskFromWiki]);

  const handleWikiMouseUp = () => {
    if (!canCreate || !mdWrapRef.current) {
      setSelectionPop(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPop(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2 || text.length > 300) {
      setSelectionPop(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!mdWrapRef.current.contains(range.commonAncestorContainer) ||
        Array.from(mdWrapRef.current.querySelectorAll(".wiki-tasks, .wiki-embed-card, pre, code")).some((node) => range.intersectsNode(node))) {
      setSelectionPop(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    setSelectionPop({
      text,
      top: Math.max(8, rect.top - 38),
      left: Math.min(window.innerWidth - 180, Math.max(12, rect.left + rect.width / 2 - 75)),
    });
  };

  const remove = async () => {
    if (!page || !confirm(`"${page.title}" 페이지를 휴지통으로 옮길까요?\n30일 이내에 휴지통에서 복구할 수 있습니다.`)) return;
    try {
      await wikiApi.remove(project.id, page.id);
      removeBookmark("wiki", page.id);
      await reloadTree();
      navigate(basePath);
    } catch (e) {
      alert(e instanceof ApiError && e.status === 409 ? "하위 페이지를 먼저 삭제하거나 옮겨주세요." : "삭제 실패");
    }
  };

  return (
    <TaskBlockRenderer.Provider value={renderTaskBlock}>
    <div className={`wiki ${focusMode ? "is-focus" : ""}`}>
      <aside className={`pane wiki-nav ${pageId && !navOpen ? "is-collapsed-mobile" : ""}`}>
        <div className="pane-header">
          <span className="pane-title">페이지 {pages.length}</span>
          <RefreshButton compact refreshing={refreshing} lastUpdated={lastUpdated} onClick={refresh} shortcut />
          {pageId && (
            <button type="button" className="btn btn-sm btn-ghost wiki-nav-toggle" onClick={() => setNavOpen((o) => !o)}>
              {navOpen ? "접기" : "목차"}
            </button>
          )}
          <Link to={basePath} className="btn btn-sm btn-ghost" title="문서 목록 (속성으로 거르기)">
            목록
          </Link>
          {canCreate && (
            <>
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => fileInput.current?.click()}
                disabled={importing}
                title="HWP·HWPX·DOCX·PDF·Markdown 또는 Obsidian Vault(.zip) 일괄 가져오기"
              >
                {importing ? "가져오는 중…" : "가져오기"}
              </button>
              <input
                ref={fileInput}
                type="file"
                hidden
                accept=".hwp,.hwpx,.docx,.pdf,.pptx,.xlsx,.md,.markdown,.txt,.zip"
                onChange={(e) => importFile(e.target.files?.[0])}
              />
              <div className="menu-anchor">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setTplOpen((o) => !o)}
                  title="문서 템플릿으로 새 페이지 만들기"
                >
                  템플릿
                </button>
                {tplOpen && (
                  <div className="popover wiki-tpl-menu">
                    {customTemplates.length > 0 && (
                      <>
                        <div className="wiki-tpl-section">프로젝트 템플릿</div>
                        {customTemplates.map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            className="menu-item"
                            onClick={() => createFromCustomTemplate(tpl, page?.id ?? null)}
                          >
                            <span>{tpl.name}</span>
                            {tpl.description && <span className="muted">{tpl.description}</span>}
                          </button>
                        ))}
                        <div className="menu-sep" />
                      </>
                    )}
                    <div className="wiki-tpl-section">기본 템플릿</div>
                    {WIKI_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="menu-item"
                        onClick={() => createFromTemplate(tpl, page?.id ?? null)}
                      >
                        <span>{tpl.label}</span>
                        <span className="muted">{tpl.desc}</span>
                      </button>
                    ))}
                    <div className="menu-sep" />
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        setTplOpen(false);
                        setTplModalDraft(null);
                        setTplModalOpen(true);
                      }}
                    >
                      <span>⚙ 템플릿 관리 · 새로 만들기</span>
                    </button>
                  </div>
                )}
              </div>
              <button className="icon-btn" onClick={() => createPage(null)} title="새 페이지">
                <PlusIcon size={12} />
              </button>
            </>
          )}
        </div>
        <div className="tree-wrap">
          {pages.length === 0 ? (
            <p className="wiki-empty-nav">아직 페이지가 없습니다.{canCreate && " + 를 눌러 첫 페이지를 만드세요."}</p>
          ) : (
            <WikiTree
              projectId={project.id}
              pages={pages}
              basePath={basePath}
              canEdit={canEdit}
              onMovePage={canEdit ? movePage : undefined}
            />
          )}
        </div>
      </aside>

      <article className="pane wiki-body">
        {!pageId && (
          <WikiIndex
            pages={pages}
            users={members}
            basePath={basePath}
            projectId={project.id}
            canEdit={canEdit}
            onChangeStatus={async (id, status) => {
              await wikiApi.update(project.id, id, { status });
              await reloadTree();
            }}
            refreshing={refreshing}
            lastUpdated={lastUpdated}
            onRefresh={refresh}
            liveStatus={liveStatus}
          />
        )}
        {pageId && !page && <div className="empty">불러오는 중…</div>}

        {page && !editing && (
          <>
            <div className="pane-header">
              <nav className="pane-title crumbs" aria-label="경로">
                {ancestors(page.parent_id).map((a) => (
                  <span key={a.id} className="crumbs">
                    <Link to={`${basePath}/${a.id}`}>{a.title}</Link>
                    <ChevronIcon size={9} />
                  </span>
                ))}
                <span className="current">{page.title}</span>
              </nav>
              <RefreshButton compact refreshing={refreshing} lastUpdated={lastUpdated} onClick={refresh} shortcut />
              <span
                className={`live-pill ${liveStatus === "connected" ? "is-live" : ""}`}
                title={liveStatus === "connected" ? "실시간 동기화 연결됨 (SSE) · 30초마다 자동 보강" : "실시간 연결 재시도 중 · 30초마다 자동 새로고침"}
              >
                <span className="live-dot" />
                {liveStatus === "connected" ? "실시간" : "연결 중"}
              </span>
              <button
                type="button"
                className={`icon-btn star-btn ${isPagePinned ? "is-pinned" : ""}`}
                title={isPagePinned ? "즐겨찾기 해제" : "즐겨찾기에 고정"}
                aria-pressed={isPagePinned}
                onClick={() =>
                  togglePin({
                    kind: "wiki",
                    id: page.id,
                    projectId: project.id,
                    projectKey: project.key,
                    label: project.key,
                    title: page.title,
                    path: `${basePath}/${page.id}`,
                  })
                }
              >
                <StarIcon size={13} filled={isPagePinned} />
              </button>
              <button
                type="button"
                className={`btn btn-sm ${focusMode ? "btn-accent" : "btn-ghost"}`}
                aria-pressed={focusMode}
                onClick={() => setFocusMode((f) => !f)}
                title={focusMode ? "집중 보기 해제 (Esc)" : "사이드바와 트리를 접고 문서에 집중"}
              >
                {focusMode ? "집중 해제" : "집중 보기"}
              </button>
              {pages.length > 1 && (
                <button
                  type="button"
                  className={`btn btn-sm ${splitPageId ? "btn-accent" : "btn-ghost"}`}
                  aria-pressed={Boolean(splitPageId)}
                  onClick={toggleSplitPane}
                  title="두 위키 문서를 좌/우 나란히 비교 보기 (Split Pane)"
                >
                  {splitPageId ? "분할 닫기" : "분할 보기"}
                </button>
              )}
              <ExportMenu projectId={project.id} pageId={page.id} hasChildren={pages.some((p) => p.parent_id === page.id)} />
              {canEdit && (
                <div className="menu-anchor">
                  <button
                    type="button"
                    className={`btn btn-sm ${shareConfig?.enabled ? "btn-accent" : "btn-ghost"}`}
                    onClick={toggleShareMenu}
                    title="로그인 없이 열람 가능한 읽기 전용 공유 링크"
                  >
                    {shareConfig?.enabled ? "공유 중" : "공유"}
                  </button>
                  {shareMenuOpen && (
                    <div className="popover wiki-share-menu">
                      <div className="wiki-tpl-section">외부 읽기 전용 공유 링크</div>
                      {shareBusy && !shareConfig ? (
                        <p className="muted" style={{ padding: "6px 8px", fontSize: 12 }}>불러오는 중…</p>
                      ) : (
                        <div className="wiki-share-body">
                          <label className="wiki-share-toggle">
                            <input
                              type="checkbox"
                              checked={Boolean(shareConfig?.enabled)}
                              disabled={shareBusy}
                              onChange={(e) =>
                                updateShare({
                                  enabled: e.target.checked,
                                  expires_days: shareExpiryDays > 0 ? shareExpiryDays : null,
                                })
                              }
                            />
                            <span>외부 읽기 전용 공유 활성화</span>
                          </label>
                          <div className="wiki-share-row">
                            <span className="muted" style={{ fontSize: 12 }}>유효 기간</span>
                            <select
                              value={shareExpiryDays}
                              disabled={shareBusy}
                              onChange={(e) => {
                                const days = Number(e.target.value);
                                setShareExpiryDays(days);
                                if (shareConfig?.enabled) {
                                  void updateShare({ enabled: true, expires_days: days > 0 ? days : null });
                                }
                              }}
                            >
                              <option value={0}>만료 없음</option>
                              <option value={7}>7일</option>
                              <option value={30}>30일</option>
                              <option value={90}>90일</option>
                            </select>
                          </div>
                          {shareConfig?.enabled && shareConfig.token && (
                            <>
                              <input
                                className="wiki-share-url"
                                readOnly
                                value={`${window.location.origin}/share/wiki/${shareConfig.token}`}
                                onFocus={(e) => e.currentTarget.select()}
                              />
                              {shareConfig.expires_at && (
                                <div className="muted" style={{ fontSize: 11 }}>
                                  만료일: {shareConfig.expires_at.slice(0, 10)}
                                </div>
                              )}
                              <div className="wiki-share-actions">
                                <button type="button" className="btn btn-sm btn-primary" onClick={copyShareUrl}>
                                  {shareCopied ? "복사됨 ✓" : "링크 복사"}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  disabled={shareBusy}
                                  onClick={() =>
                                    updateShare({
                                      enabled: true,
                                      expires_days: shareExpiryDays > 0 ? shareExpiryDays : null,
                                      rotate_token: true,
                                    })
                                  }
                                >
                                  링크 재발급
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {canEdit && (
                <div className="menu-anchor">
                  {(() => {
                    const vs = getWikiVerifyState(page);
                    return (
                      <button
                        type="button"
                        className={`btn btn-sm ${vs.status === "verified" ? "btn-verified" : vs.status === "expired" ? "btn-verify-expired" : ""}`}
                        disabled={verifyBusy}
                        onClick={() => setVerifyMenuOpen((o) => !o)}
                        title={
                          vs.status === "verified"
                            ? `최신 문서로 검증됨 (${vs.daysLeft}일 남음)`
                            : vs.status === "expired"
                              ? "문서 검증 유효 기간이 만료되었습니다"
                              : "최신 문서로 검증 표시"
                        }
                      >
                        {vs.status === "verified" ? `✓ 검증됨 (${vs.daysLeft}일)` : vs.status === "expired" ? "검증 만료" : "✓ 검증"}
                      </button>
                    );
                  })()}
                  {verifyMenuOpen && (
                    <div className="popover wiki-verify-menu">
                      <div className="wiki-tpl-section">문서 최신성 검증</div>
                      <button type="button" className="menu-item" onClick={() => applyVerify({ valid_days: 30 })}>
                        <span>✓ 검증 (30일 유효)</span>
                      </button>
                      <button type="button" className="menu-item" onClick={() => applyVerify({ valid_days: 90 })}>
                        <span>✓ 검증 (90일 유효 · 기본)</span>
                      </button>
                      <button type="button" className="menu-item" onClick={() => applyVerify({ valid_days: 180 })}>
                        <span>✓ 검증 (180일 유효)</span>
                      </button>
                      {page.verified_at && (
                        <>
                          <div className="menu-sep" />
                          <button type="button" className="menu-item" onClick={() => applyVerify({ clear: true })}>
                            <span className="muted">검증 해제</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
              {canCreate && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  title="현재 문서 구조를 프로젝트 위키 템플릿으로 저장"
                  onClick={() => {
                    setTplModalDraft({
                      name: `${page.title} 템플릿`,
                      description: "",
                      title_template: `${page.title} {{date}}`,
                      content: page.content,
                      page_type: page.page_type,
                      status: page.status ?? "draft",
                      tags: [...page.tags],
                    });
                    setTplModalOpen(true);
                  }}
                >
                  템플릿 저장
                </button>
              )}
              <button className="btn btn-sm" onClick={() => setHistoryOpen(true)} title="버전 히스토리">
                <HistoryIcon size={12} /> 히스토리
              </button>
              {canCreate && (
                <button className="btn btn-sm" onClick={() => createPage(page.id)}>
                  <PlusIcon size={10} /> 하위 페이지
                </button>
              )}
              {canEdit && (
                <button className="btn btn-sm btn-primary" onClick={startEdit}>
                  <EditIcon size={12} /> 편집
                </button>
              )}
              {canDelete && (
                <button className="icon-btn danger" onClick={remove} title="삭제">
                  <TrashIcon size={13} />
                </button>
              )}
            </div>
            <div className={splitPageId ? "wiki-split-layout" : undefined}>
            <div className="wiki-doc">
              <h1 className="wiki-doc-title">{page.title}</h1>
              <p className="wiki-doc-meta">
                {timeAgo(page.updated_at)} 수정
                {page.status !== "deprecated" && (
                  <Link className="btn btn-sm btn-ghost" to={briefPath(project.id, "wiki", page.id)}>
                    <SparklesIcon size={12} /> 지식 브리핑
                  </Link>
                )}
                {(() => {
                  const vs = getWikiVerifyState(page);
                  if (vs.status === "unverified") return null;
                  const verifier = page.verified_by ? members.find((u) => u.id === page.verified_by) : undefined;
                  const who = verifier ? verifier.name || verifier.email : "";
                  return vs.status === "verified" ? (
                    <span className="pill tone-done" style={{ marginLeft: 8 }} title={page.verified_at ? `${timeAgo(page.verified_at)} 검증` : undefined}>
                      ✓ 검증됨{who ? ` · ${who}` : ""} · {vs.daysLeft}일 유효
                    </span>
                  ) : (
                    <span className="pill tone-wait" style={{ marginLeft: 8 }}>
                      검증 만료 ({vs.validDays}일 경과)
                    </span>
                  );
                })()}
                {page.aliases.length > 0 && (
                  <span className="alias-list">
                    별칭
                    {page.aliases.map((a) => (
                      <span key={a} className="tag">
                        {a}
                      </span>
                    ))}
                  </span>
                )}
              </p>
              <PropertiesBar page={page} users={members} basePath={basePath} />
              {pendingDraft && canEdit && (
                <div className="task-banner draft-banner" role="status">
                  <span className="task-banner-text">
                    저장하지 않은 임시 초안이 있습니다 ({timeAgo(new Date(pendingDraft.savedAt).toISOString())}).
                  </span>
                  <div className="wiki-conflict-actions">
                    <button type="button" className="btn btn-sm btn-primary" onClick={restorePendingDraft}>
                      임시 초안 복원
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={discardPendingDraft}>
                      버리기
                    </button>
                  </div>
                </div>
              )}
              {createdNotice && (
                <div className="wiki-toast" role="status">
                  <span>
                    <strong className="mono">{createdNotice.key}</strong>{" "}
                    {createdNotice.linked
                      ? "일감을 만들고 문서에 링크를 삽입했습니다."
                      : "일감은 만들었지만 본문에 링크를 넣지 못했습니다. 새 일감을 만들지 않고 이 번호를 본문에 추가할 수 있습니다."}
                  </span>
                  <Link to={`/projects/${project.id}/tasks/${createdNotice.id}`} state={{ returnToWiki: location.pathname + location.search + location.hash }} className="btn btn-sm btn-primary">
                    일감 열기 →
                  </Link>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCreatedNotice(null)}>
                    닫기
                  </button>
                </div>
              )}
              {page.content ? (
                <>
                  <TableOfContents headings={extractHeadings(page.content)} />
                  <div ref={mdWrapRef} onMouseUp={handleWikiMouseUp}>
                    <Markdown
                      sectionLinks
                      links={resolver}
                      projectKey={project.key}
                      embedVisited={[page.id]}
                      onConvertChecklistItem={canCreate && canEdit ? convertChecklist : undefined}
                    >
                      {page.content}
                    </Markdown>
                  </div>
                </>
              ) : (
                <p className="muted">내용 없음{canEdit && " — 편집을 눌러 작성하세요."}</p>
              )}
              {links && <LinkedTasks key={page.id} links={links} data={taskData} />}
              {selectionPop && (
                <div className="wiki-selection-pop-group" style={{ top: selectionPop.top, left: selectionPop.left }}>
                  <button
                    type="button"
                    className="wiki-selection-pop"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setInlineComposer({
                        quote: selectionPop.text,
                        top: Math.min(window.innerHeight - 220, selectionPop.top + 38),
                        left: Math.min(window.innerWidth - 330, Math.max(12, selectionPop.left)),
                        body: "",
                      });
                      setSelectionPop(null);
                      window.getSelection()?.removeAllRanges();
                    }}
                  >
                    💬 인라인 댓글
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      className="wiki-selection-pop"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => createTaskFromWiki(selectionPop.text, "selection")}
                    >
                      + 일감 생성
                    </button>
                  )}
                </div>
              )}
              {inlineComposer && (
                <div
                  className="wiki-inline-composer"
                  style={{ top: inlineComposer.top, left: inlineComposer.left }}
                  role="dialog"
                  aria-label="인라인 댓글 작성"
                >
                  <div className="wiki-inline-composer-quote">“{inlineComposer.quote}”</div>
                  <textarea
                    autoFocus
                    rows={3}
                    value={inlineComposer.body}
                    onChange={(e) => setInlineComposer({ ...inlineComposer, body: e.target.value })}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void submitInlineComment();
                      } else if (e.key === "Escape") {
                        setInlineComposer(null);
                      }
                    }}
                    placeholder="이 문구에 대한 리뷰 의견을 입력하세요 (⌘Enter 등록)"
                  />
                  <div className="wiki-inline-composer-foot">
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setInlineComposer(null)}>
                      취소
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={!inlineComposer.body.trim() || inlineBusy}
                      onClick={submitInlineComment}
                    >
                      {inlineBusy ? "등록 중…" : "댓글 등록"}
                    </button>
                  </div>
                </div>
              )}
              {(attachments.length > 0 || canCreate) && (
                <section className="wiki-attachments">
                  <header className="section-head">
                    <h3>
                      <PaperclipIcon size={12} /> 첨부 파일 {attachments.length}
                    </h3>
                    <span className="spacer" />
                    {canCreate && (
                      <>
                        <button className="btn btn-sm btn-ghost" onClick={() => attInput.current?.click()}>
                          + 파일 첨부
                        </button>
                        <input
                          ref={attInput}
                          type="file"
                          hidden
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            try {
                              const uploaded = await attachmentsApi.upload(project.id, f, { wiki_page_id: page.id });
                              setAttachments((prev) => [uploaded, ...prev]);
                            } catch (err) {
                              alert(err instanceof ApiError ? String(err.detail) : "업로드 실패");
                            }
                            e.target.value = "";
                          }}
                        />
                      </>
                    )}
                  </header>
                  {attachments.length > 0 && (
                    <div className="conn-group">
                      {attachments.map((att) => (
                        <span key={att.id} className="conn-chip att-chip">
                          <button
                            type="button"
                            className="link-btn"
                            onClick={async () => {
                              const { blob, filename } = await attachmentsApi.download(project.id, att.id);
                              saveBlob(blob, filename);
                            }}
                          >
                            {att.filename} ({Math.max(1, Math.round(att.size / 1024))}KB)
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              className="chip-del"
                              title="삭제"
                              onClick={async () => {
                                if (!confirm(`'${att.filename}' 첨부를 삭제할까요?`)) return;
                                await attachmentsApi.remove(project.id, att.id);
                                setAttachments((prev) => prev.filter((x) => x.id !== att.id));
                              }}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}
              {graph && (
                <section className="local-graph">
                  <header className="section-head">
                    <h3>로컬 그래프</h3>
                    <span className="spacer" />
                    <Link to={`/projects/${project.id}/knowledge?tab=graph`} className="btn btn-sm btn-ghost">
                      전체 그래프 →
                    </Link>
                    <div className="segment">
                      {([1, 2] as const).map((d) => (
                        <button key={d} aria-pressed={graphDepth === d} onClick={() => setGraphDepth(d)}>
                          {d}단계
                        </button>
                      ))}
                    </div>
                  </header>
                  <LocalGraphView graph={graph} projectId={project.id} basePath={basePath} />
                </section>
              )}
              {links && (
                <Connections
                  links={links}
                  mentions={mentions}
                  names={[page.title, ...page.aliases]}
                  canLink={canEdit}
                  onLink={linkMentions}
                  basePath={basePath}
                  taskBase={`/projects/${project.id}/tasks`}
                  projectKey={project.key}
                />
              )}
              <WikiComments
                comments={comments}
                users={members}
                pages={pages}
                meId={me?.id}
                canCreate={canCreate}
                canEdit={canEdit}
                canAdmin={canAdmin}
                links={resolver}
                focusedCommentId={focusedCommentId}
                onFocusQuote={(commentId) => {
                  setFocusedCommentId(commentId);
                  mdWrapRef.current?.querySelector(`mark[data-comment-id="${commentId}"]`)?.scrollIntoView({
                    behavior: "smooth",
                    block: "center",
                  });
                }}
                onAdd={async (body, quote) => {
                  const created = await wikiApi.createComment(project.id, page.id, body, quote);
                  setComments((prev) => [...prev, created]);
                }}
                onUpdate={async (id, patch) => {
                  const updated = await wikiApi.updateComment(project.id, page.id, id, patch);
                  setComments((prev) => prev.map((c) => (c.id === id ? updated : c)));
                }}
                onRemove={async (id) => {
                  await wikiApi.deleteComment(project.id, page.id, id);
                  setComments((prev) => prev.filter((c) => c.id !== id));
                }}
                onToggleReaction={async (id, emoji) => {
                  const updated = await wikiApi.toggleCommentReaction(project.id, page.id, id, emoji);
                  setComments((prev) => prev.map((c) => (c.id === id ? updated : c)));
                }}
              />
            </div>
            {splitPageId && (
              <aside className="wiki-split-pane" aria-label="분할 문서 보기">
                <header className="wiki-split-head">
                  <select
                    className="wiki-split-select"
                    aria-label="오른쪽 분할 문서 선택"
                    value={splitPageId}
                    onChange={(e) => setSplitPageId(e.target.value)}
                  >
                    {pages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                  <Link to={`${basePath}/${splitPageId}`} className="btn btn-sm btn-ghost">
                    열기 →
                  </Link>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSplitPageId(null)} title="분할 보기 닫기">
                    ×
                  </button>
                </header>
                <div className="wiki-split-content">
                  {splitPage ? (
                    <>
                      <h2 className="wiki-doc-title" style={{ fontSize: 20, marginTop: 0 }}>
                        {splitPage.title}
                      </h2>
                      <PropertiesBar page={splitPage} users={members} basePath={basePath} />
                      {splitPage.content ? (
                        <Markdown links={resolver} projectKey={project.key} embedVisited={[splitPage.id]}>
                          {splitPage.content}
                        </Markdown>
                      ) : (
                        <p className="muted">내용 없음</p>
                      )}
                    </>
                  ) : (
                    <p className="muted">문서를 불러오는 중…</p>
                  )}
                </div>
              </aside>
            )}
            </div>
          </>
        )}

        {page && editing && canEdit && (
          <div className="editor" aria-busy={saving} inert={saving}>
            {draftFailed && <div className="alert tone-err" role="alert">이 기기에 초안을 보관할 공간이 부족합니다. 화면을 떠나기 전에 저장해 주세요.</div>}
            {conflict && (
              <div className="alert tone-wait wiki-conflict-bar" role="alert">
                <div className="wiki-conflict-msg">
                  <strong>다른 변경이 있습니다.</strong> {timeAgo(conflict.updated_at)} 저장된 내용과 내 초안을 확인하세요.
                </div>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setMergeMine(currentDraft())}>
                  변경 내용 비교
                </button>
                {mergeMine && (
                  <WikiMergeDialog
                    key={conflict.updated_at}
                    base={restoredBase ? restoredBase.base ?? null : toDraft(page)}
                    mine={mergeMine}
                    latest={toDraft(conflict)}
                    members={members}
                    pages={pages}
                    onApply={applyMerge}
                    onClose={() => setMergeMine(null)}
                  />
                )}
              </div>
            )}
            <input
              className="title-input"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="제목"
            />
            <div className="alias-editor">
              <span className="muted">별칭</span>
              {draft.aliases.map((a) => (
                <span key={a} className="tag removable">
                  {a}
                  <button onClick={() => setDraft({ ...draft, aliases: draft.aliases.filter((x) => x !== a) })} aria-label={`${a} 제거`}>
                    ×
                  </button>
                </span>
              ))}
              <input
                value={aliasDraft}
                onChange={(e) => setAliasDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === ",") && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addAlias();
                  }
                }}
                onBlur={addAlias}
                placeholder="다른 이름 (예: SSO) 입력 후 Enter"
              />
            </div>
            <PropertiesEditor
              value={draft}
              onChange={(v) => setDraft({ ...draft, ...v })}
              members={members}
              parentCandidates={pages.filter((p) => !collectDescendantIds(pages, page.id).has(p.id))}
            />
            <div className="wiki-editor-modebar">
              <div className="segment" role="group" aria-label="위키 편집기 방식">
                <button
                  type="button"
                  aria-pressed={editorMode === "wysiwyg"}
                  onClick={() => switchEditorMode("wysiwyg")}
                  title="Notion/Typora 스타일 WYSIWYG 에디터 (/ 슬래시 메뉴 지원)"
                >
                  WYSIWYG
                </button>
                <button
                  type="button"
                  aria-pressed={editorMode === "source"}
                  onClick={() => switchEditorMode("source")}
                  title="원문 Markdown + 우측 분할 미리보기"
                >
                  원문 MD
                </button>
              </div>
              <TaskBlockPicker key={page.id} data={taskData} onInsert={insertLiveTasks} />
              {editorMode === "wysiwyg" && (
                <div className="wiki-crepe-quick">
                  <div className="menu-anchor">
                    <button
                      type="button"
                      className="md-tool-btn"
                      onClick={() => {
                        setWikiLinkPickerOpen((o) => !o);
                        setWikiLinkQuery("");
                      }}
                      title="다른 위키 페이지 [[링크]] 삽입"
                    >
                      + [[위키링크]]
                    </button>
                    {wikiLinkPickerOpen && (
                      <div className="popover wiki-link-popover">
                        <input
                          className="wiki-link-search"
                          value={wikiLinkQuery}
                          onChange={(e) => setWikiLinkQuery(e.target.value)}
                          placeholder="문서 제목 검색…"
                          autoFocus
                        />
                        <div className="wiki-link-list">
                          {pages
                            .filter((p) => p.id !== page.id && (!wikiLinkQuery.trim() || p.title.toLowerCase().includes(wikiLinkQuery.trim().toLowerCase())))
                            .slice(0, 12)
                            .map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                className="menu-item"
                                onClick={() => {
                                  crepeRef.current?.insertMarkdown(`[[${p.title}]]`, true);
                                  setWikiLinkPickerOpen(false);
                                }}
                              >
                                <span>{p.title}</span>
                              </button>
                            ))}
                          {pages.filter((p) => p.id !== page.id && (!wikiLinkQuery.trim() || p.title.toLowerCase().includes(wikiLinkQuery.trim().toLowerCase()))).length === 0 && (
                            <div className="muted" style={{ padding: "8px 10px", fontSize: 12 }}>
                              일치하는 문서가 없습니다.
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="콜아웃 블록 삽입 (> [!NOTE])"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => crepeRef.current?.insertMarkdown("> [!NOTE]\n> 내용을 입력하세요")}
                  >
                    + 콜아웃
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="접이식 토글 블록 삽입 (> [!TOGGLE] 제목)"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => crepeRef.current?.insertMarkdown("> [!TOGGLE] 제목\n> 접어둘 내용을 입력하세요")}
                  >
                    + 토글
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Mermaid 다이어그램 삽입 (```mermaid)"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      crepeRef.current?.insertMarkdown("```mermaid\nflowchart LR\n  A[요청] --> B[처리] --> C[완료]\n```")
                    }
                  >
                    + 다이어그램
                  </button>
                </div>
              )}
            </div>
            {editorMode === "wysiwyg" ? (
              <Suspense fallback={<div className="wiki-crepe-loading muted">에디터 불러오는 중…</div>}>
                <WikiCrepeEditor
                  ref={crepeRef}
                  projectId={project.id}
                  projectKey={project.key}
                  pageId={page.id}
                  pages={pages}
                  tasks={projectTasks}
                  value={draft.content}
                  syncSeq={editorSyncSeq}
                  canUpload={canCreate}
                  onChange={(content) => setDraft((d) => ({ ...d, content }))}
                  onSave={() => save()}
                />
              </Suspense>
            ) : (
              <>
                <EditorSuggestBar
                  match={suggest.match}
                  items={suggest.items}
                  index={suggest.index}
                  value={draft.content}
                  onPick={(next, pos) => {
                    setDraft((d) => ({ ...d, content: next }));
                    setEditorCursor(pos);
                    requestAnimationFrame(() => editorRef.current?.setSelectionRange(pos, pos));
                  }}
                />
                <MarkdownToolbar
                  textareaRef={editorRef}
                  value={draft.content}
                  onChange={(content) => setDraft((d) => ({ ...d, content }))}
                />
                <div className="editor-split">
                  <textarea
                    ref={editorRef}
                    value={draft.content}
                    onChange={(e) => {
                      setDraft({ ...draft, content: e.target.value });
                      setEditorCursor(e.target.selectionStart ?? e.target.value.length);
                    }}
                    onSelect={(e) => setEditorCursor((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                    onPaste={(e) => {
                      const img = extractImageFile(e.clipboardData);
                      if (img) {
                        e.preventDefault();
                        insertUploadedImage(project.id, img, draft.content, editorRef.current, (content) => setDraft((d) => ({ ...d, content })));
                      }
                    }}
                    onDrop={(e) => {
                      const img = extractImageFile(e.dataTransfer);
                      if (img) {
                        e.preventDefault();
                        insertUploadedImage(project.id, img, draft.content, editorRef.current, (content) => setDraft((d) => ({ ...d, content })));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (
                        suggest.handleKeyDown(e, (next, pos) => {
                          setDraft((d) => ({ ...d, content: next }));
                          setEditorCursor(pos);
                          requestAnimationFrame(() => editorRef.current?.setSelectionRange(pos, pos));
                        })
                      ) {
                        return;
                      }
                      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                        e.preventDefault();
                        save();
                      }
                    }}
                    placeholder="Markdown으로 작성하세요 ([[위키]] · @멘션 자동완성, 이미지 붙여넣기 지원)"
                    autoFocus
                  />
                  <div className="editor-preview">
                    <div className="editor-preview-label">미리보기</div>
                    {draft.content ? <Markdown links={resolver}>{draft.content}</Markdown> : <p className="muted">입력하면 여기에 렌더링됩니다.</p>}
                  </div>
                </div>
              </>
            )}
            <div className="editor-foot">
              <p className="editor-hint">
                {editorMode === "wysiwyg" ? (
                  <>
                    빈 줄에서 <code>/</code> 슬래시 메뉴 · 텍스트 드래그 서식 · <code>[[페이지 제목]]</code>{" "}
                    <code>{project.key}-12</code> · 이미지 붙여넣기 · 저장 <code>⌘S</code>
                  </>
                ) : (
                  <>
                    <code>[[페이지 제목]]</code> <code>{project.key}-12</code> <code># 제목</code> <code>**굵게**</code>{" "}
                    <code>- [ ] 체크</code> <code>| 표 |</code> <code>```언어</code> <code>[링크](url)</code>{" "}
                    <code>&gt; 인용</code> · 저장 <code>⌘S</code>
                  </>
                )}
              </p>
              {canCreate && (
                <>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => imageInput.current?.click()}>
                    이미지 첨부
                  </button>
                  <input
                    ref={imageInput}
                    type="file"
                    hidden
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    onChange={async (e) => {
                      const img = e.target.files?.[0];
                      e.target.value = "";
                      if (!img) return;
                      if (editorMode === "wysiwyg") {
                        try {
                          const att = await attachmentsApi.upload(project.id, img, { wiki_page_id: page.id });
                          const alt = att.filename.replace(/[\[\]]/g, "");
                          crepeRef.current?.insertMarkdown(`![${alt}](${att.url})`);
                        } catch (err) {
                          alert(err instanceof ApiError ? `이미지 업로드 실패: ${String(err.detail)}` : "이미지 업로드에 실패했습니다.");
                        }
                      } else {
                        insertUploadedImage(project.id, img, draft.content, editorRef.current, (content) => setDraft((d) => ({ ...d, content })));
                      }
                    }}
                  />
                </>
              )}
              <button
                type="button"
                className={`btn btn-sm ${focusMode ? "btn-accent" : "btn-ghost"}`}
                aria-pressed={focusMode}
                onClick={() => setFocusMode((f) => !f)}
                title="사이드바와 트리를 접고 편집에 집중"
              >
                {focusMode ? "집중 해제" : "집중 보기"}
              </button>
              <button className="btn btn-ghost" onClick={cancelEdit}>
                취소
              </button>
              <button className="btn btn-primary" disabled={saving} onClick={() => save()}>
                {saving ? "저장 중…" : conflict ? "비교하고 합치기" : "저장"}
              </button>
            </div>
          </div>
        )}
      </article>
      {historyOpen && page && (
        <WikiHistoryDrawer
          projectId={project.id}
          pageId={page.id}
          users={members}
          canEdit={canEdit}
          onRestored={(restored) => {
            setPage(restored);
            reloadTree();
            reloadLinks(restored.id);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      <WikiTemplateModal
        open={tplModalOpen}
        projectId={project.id}
        templates={customTemplates}
        canCreate={canCreate}
        canEdit={canEdit}
        canDelete={canDelete}
        initialDraft={tplModalDraft}
        onChanged={setCustomTemplates}
        onUseTemplate={(tpl) => createFromCustomTemplate(tpl, page?.id ?? null)}
        onClose={() => {
          setTplModalOpen(false);
          setTplModalDraft(null);
        }}
      />
    </div>
    </TaskBlockRenderer.Provider>
  );
}

/** 문서 하단 '연결': 이 문서가 링크한 문서 · 이 문서를 링크한 문서(백링크) · 링크 안 된 언급 */
function Connections({
  links,
  mentions,
  names,
  canLink,
  onLink,
  basePath,
  taskBase,
  projectKey,
}: {
  links: PageLinks;
  mentions: UnlinkedMention[];
  names: string[]; // 미리보기에서 강조할 제목·별칭
  canLink: boolean;
  onLink: (sources: UnlinkedMention[]) => void;
  basePath: string;
  taskBase: string;
  projectKey: string;
}) {
  const empty = !links.outgoing.length && !links.backlinks.length && !mentions.length;
  if (empty && (links.tasks.length || links.incoming_tasks?.length || links.missing_tasks.length)) return null;
  return (
    <section className="connections">
      <h3>연결</h3>
      {empty && (
        <p className="muted">
          아직 연결이 없습니다. 본문에 <code>[[페이지 제목]]</code> 이나 <code>{projectKey}-12</code> 를 쓰면 여기에 모입니다.
        </p>
      )}
      {links.backlinks.length > 0 && (
        <div className="conn-group backlinks-list">
          <span className="conn-label">이 문서를 링크한 문서 {links.backlinks.length}</span>
          {links.backlinks.map((b) => (
            <div key={b.id} className="backlink-item">
              <Link to={`${basePath}/${b.id}`} className="conn-chip">
                ← {b.title}
              </Link>
              {b.snippets && b.snippets.length > 0 && (
                <div className="backlink-snippets">
                  {b.snippets.map((s, i) => (
                    <p key={i} className="mention-snippet">
                      {highlightNames(s, names)}
                    </p>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {links.outgoing.length > 0 && (
        <div className="conn-group">
          <span className="conn-label">이 문서가 링크한 문서 {links.outgoing.length}</span>
          {links.outgoing.map((o) =>
            o.page_id ? (
              <Link key={o.title} to={`${basePath}/${o.page_id}`} className="conn-chip">
                → {o.title}
              </Link>
            ) : (
              <span key={o.title} className="conn-chip missing" title="아직 없는 페이지">
                → {o.title}
              </span>
            ),
          )}
        </div>
      )}
      {mentions.length > 0 && (
        <div className="conn-group mentions">
          <span className="conn-label">
            링크 안 된 언급 {mentions.reduce((n, m) => n + m.count, 0)}
            {canLink && (
              <button className="btn btn-sm" onClick={() => onLink(mentions)}>
                모두 링크로 바꾸기
              </button>
            )}
          </span>
          {mentions.map((m) => (
            <div key={m.source_type + m.source_id} className="mention">
              <Link to={m.source_type === "wiki" ? `${basePath}/${m.source_id}` : `${taskBase}/${m.source_id}`} className="mention-title">
                {m.source_type === "task" ? `${projectKey}-${m.number} ` : ""}
                {m.title}
                <span className="muted"> · {m.count}곳</span>
              </Link>
              {m.snippets.map((s, i) => (
                <p key={i} className="mention-snippet">
                  {highlightNames(s, names)}
                </p>
              ))}
              {canLink && (
                <button className="btn btn-sm btn-ghost mention-link" onClick={() => onLink([m])}>
                  링크로 바꾸기
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** 미리보기 문장에서 제목·별칭을 강조 (대소문자 무시, 긴 이름 우선) */
function highlightNames(text: string, names: string[]) {
  const alts = names.filter((n) => n.trim().length >= 2).sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!alts.length) return text;
  return text.split(new RegExp(`(${alts.join("|")})`, "gi")).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}
