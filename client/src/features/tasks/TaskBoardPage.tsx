import { useTaskPath } from "./useTaskPath";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Link, Outlet, useMatch, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { cyclesApi, membersApi, milestonesApi, pipelineApi, tasksApi, trashApi, triageApi, usersApi, viewsApi } from "../../api";
import { ApiError } from "../../api/http";
import { can as canDo } from "../../lib/permissions";
import { TaskViewShare } from "./TaskViewShare";
import { useAuth } from "../../auth/AuthContext";
import { ChevronIcon, CloseIcon, PlusIcon, SearchIcon } from "../../components/icons";
import { TASK_CREATED_EVENT } from "../../components/QuickCreateModal";
import { RefreshButton } from "../../components/RefreshButton";
import { UndoToast } from "../../components/UndoToast";
import { buildInverseTaskPatch, bulkInverse, canUndoTask, describeTaskPatch, type UndoEntry } from "../../lib/undoToast";
import type { ProjectEventDetail } from "../../lib/sse";
import { useProjectSSE } from "../../lib/useProjectSSE";
import {
  groupTasks,
  matchesStageGroup,
  partitionDoneByMonth,
  sortVersionLabels,
  type DoneDisplayMode,
  type GroupBy,
} from "../../lib/taskGrouping";
import { useAutoRefresh } from "../../lib/useAutoRefresh";
import { formatDate, todayYmd } from "../../lib/time";
import type { Cycle, Milestone, Permission, PipelineStage, PipelineStageInfo, Priority, SavedView, Task, TaskBulkRequest, TaskUpdate, User } from "../../types";
import { useCurrentProject } from "../projects/ProjectLayout";
import type { BoardContext } from "./boardContext";
import { DONE_MODES, DUE_LABELS, readTaskView, selectTaskView, taskViewFilters, taskViewParams } from "../../lib/taskView";
import { stageFilterLabel, TaskOverview } from "./TaskOverview";
import { BulkDeadline } from "./BulkDeadline";
import { TaskCalendarView } from "./TaskCalendarView";
import { TaskCard } from "./TaskCard";
import { TaskHierarchyView } from "./TaskHierarchyView";
import { TaskListView } from "./TaskListView";
import { TaskQuickActionPopover, type QuickActionKind } from "./TaskQuickActionPopover";
import { TaskTimelineView } from "./TaskTimelineView";
import { PRIORITY_LABEL, STAGE_TONE } from "./tones";

// 상세 패널(마크다운 렌더러 포함)은 열 때만 로드
export const TaskDetailPanel = lazy(() => import("./TaskDetailPanel").then((m) => ({ default: m.TaskDetailPanel })));
export function TaskDetailRoute() {
  const { taskId } = useParams();
  return (
    <Suspense fallback={null}>
      <TaskDetailPanel key={taskId} />
    </Suspense>
  );
}

const COL_PAGE_SIZE = 12;
const DENSITY_KEY = "mw:board-density";

function loadSavedDoneMode(projectId: string): DoneDisplayMode | null {
  try {
    const raw = localStorage.getItem(`mw:done-mode:${projectId}`) as DoneDisplayMode | null;
    return raw && DONE_MODES.includes(raw) ? raw : null;
  } catch {
    return null;
  }
}

function persistDoneMode(projectId: string, mode: DoneDisplayMode | null) {
  try {
    if (mode) localStorage.setItem(`mw:done-mode:${projectId}`, mode);
    else localStorage.removeItem(`mw:done-mode:${projectId}`);
  } catch {
    // ignore storage quota errors
  }
}

function loadCollapsedCols(projectId: string): Set<PipelineStage> {
  try {
    const raw = localStorage.getItem(`mw:collapsed-cols:${projectId}`);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr as PipelineStage[]) : new Set();
  } catch {
    return new Set();
  }
}

/** 프로젝트 일감 화면: 보드 / 리스트 / 타임라인 + 완료 월별 묶음 · 컴팩트 밀도 · 스윔레인 · 컬럼 접기 · KPI 필터 */
export function TaskBoardPage() {
  const project = useCurrentProject();
  const { user: me } = useAuth();
  const taskPath = useTaskPath(project.id);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const openTaskId = useMatch("/projects/:projectId/tasks/:taskId")?.params.taskId;

  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [stages, setStages] = useState<PipelineStageInfo[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [members, setMembers] = useState<User[]>([]);
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [cycles, setCycles] = useState<Cycle[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [triageCount, setTriageCount] = useState(0);
  const [newTitle, setNewTitle] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<PipelineStage | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkTag, setBulkTag] = useState("");
  const [bulkVersion, setBulkVersion] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);

  // MW-16: 대량 일감 정리 UI 상태
  const [compact, setCompact] = useState<boolean>(() => {
    try {
      return localStorage.getItem(DENSITY_KEY) === "compact";
    } catch {
      return false;
    }
  });
  const [collapsedCols, setCollapsedCols] = useState<Set<PipelineStage>>(() => loadCollapsedCols(project.id));
  const [savedDoneMode, setSavedDoneMode] = useState<DoneDisplayMode | null>(() => loadSavedDoneMode(project.id));
  const [expandedMonths, setExpandedMonths] = useState<Set<string>>(() => new Set());
  const [expandedLongCols, setExpandedLongCols] = useState<Set<string>>(() => new Set());
  const [collapsedLanes, setCollapsedLanes] = useState<Set<string>>(() => new Set());
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [saveName, setSaveName] = useState<string | null>(null);
  const [savingView, setSavingView] = useState(false);
  const [viewError, setViewError] = useState("");
  const [creating, setCreating] = useState(false);
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const hoveredTaskIdRef = useRef<string | null>(null);
  const [quickAction, setQuickAction] = useState<{ kind: QuickActionKind; taskId: string; rect: DOMRect | null } | null>(null);
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null);
  const undoSeqRef = useRef(0);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const quickSearchRef = useRef<HTMLInputElement>(null);

  const pushUndo = useCallback((message: string, undo: () => Promise<void>) => {
    setUndoEntry({ id: ++undoSeqRef.current, message, undo });
  }, []);

  useEffect(() => {
    setCollapsedCols(loadCollapsedCols(project.id));
    setSavedDoneMode(loadSavedDoneMode(project.id));
    setExpandedMonths(new Set());
    setExpandedLongCols(new Set());
    setCollapsedLanes(new Set());
  }, [project.id]);

  const toggleCompact = () => {
    setCompact((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(DENSITY_KEY, next ? "compact" : "comfortable");
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const toggleCollapseCol = (stageKey: PipelineStage) => {
    setCollapsedCols((prev) => {
      const next = new Set(prev);
      if (next.has(stageKey)) next.delete(stageKey);
      else next.add(stageKey);
      try {
        localStorage.setItem(`mw:collapsed-cols:${project.id}`, JSON.stringify([...next]));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const toggleMonth = (key: string) => {
    setExpandedMonths((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const setBucketsExpanded = (keys: string[], expand: boolean) => {
    setExpandedMonths((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (expand) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  };

  const toggleLongCol = (key: string) => {
    setExpandedLongCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleLane = (key: string) => {
    setCollapsedLanes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const hasVersionedDone = useMemo(() => tasks.some((t) => t.stage === "done" && Boolean(t.version?.trim())), [tasks]);
  const autoDefaultDoneMode: DoneDisplayMode = hasVersionedDone ? "version" : "monthly";
  const view = useMemo(
    () => readTaskView(params, project.custom_fields, savedDoneMode ?? autoDefaultDoneMode),
    [params, project.custom_fields, savedDoneMode, autoDefaultDoneMode],
  );
  const { layout, assignee, priority, tag, dueFilter, cycleFilter, milestoneFilter, versionFilter,
    sort, quickQuery, stageGroup, doneMode, group } = view;
  // 주소 변경은 전환 중 지연될 수 있어 IME와 연속 입력은 즉시 로컬 상태에 반영한다.
  const [searchText, setSearchText] = useState(quickQuery);
  useEffect(() => setSearchText(quickQuery), [quickQuery]);
  const boardGroupBy: GroupBy = group && group !== "stage" ? group : "none";
  const listGroupBy: GroupBy = group || "stage";

  const today = todayYmd();
  const selectedDay = view.day || today;
  const createDue = layout === "calendar" ? selectedDay : undefined;
  const showGrouping = layout === "board" || layout === "list";
  const groupDone = showGrouping && !view.hierarchy;
  const setParam = (key: string, val: string) => {
    const next = new URLSearchParams(params);
    if (
      !val ||
      (key === "assignee" && val === "all") ||
      (key === "view" && val === "board") ||
      (key === "sort" && val === "number") ||
      (key === "done" && val === autoDefaultDoneMode) ||
      (key === "group" && ((layout === "board" && val === "none") || (layout === "list" && val === "stage")))
    ) {
      next.delete(key);
    } else {
      next.set(key, val);
    }
    if (key === "view" && val !== "list" && next.get("group") === "hierarchy") next.delete("group");
    if (key === "done" && val === "hide" && stageGroup === "done") next.delete("sg");
    if (key === "due" && val === "today" && layout === "calendar") next.set("day", today);
    setParams(next, { replace: true });
  };

  const setDoneMode = (mode: DoneDisplayMode) => {
    setSavedDoneMode(mode);
    persistDoneMode(project.id, mode);
    setParam("done", mode);
  };

  const reload = useCallback(async () => {
    const [p, t, u, m, v, c, ms, tr] = await Promise.all([
      pipelineApi.forProject(project.id),
      tasksApi.list(project.id),
      usersApi.listByProject(project.id),
      membersApi.list(project.id),
      viewsApi.list(project.id).catch(() => [] as SavedView[]),
      cyclesApi.list(project.id).catch(() => [] as Cycle[]),
      milestonesApi.list(project.id).catch(() => [] as Milestone[]),
      triageApi.list(project.id).catch(() => [] as Task[]),
    ]).catch((error) => {
      setLoadState("error");
      throw error;
    });
    setLoadState("ready");
    setStages(p);
    setTasks(t);
    setUsers(u);
    setMembers(m.flatMap((x) => (x.user ? [x.user] : [])));
    setSavedViews(v);
    setCycles(c);
    setMilestones(ms);
    setTriageCount(tr.filter((x) => x.triage_status === "pending").length);
  }, [project.id]);

  useEffect(() => {
    void reload().catch(() => {});
  }, [reload]);

  const { refreshing, lastUpdated, refresh, markUpdated } = useAutoRefresh(reload, {
    intervalMs: 30_000,
    shortcutKey: true,
  });

  useEffect(() => {
    const onQuick = (e: Event) => {
      const created = (e as CustomEvent<Task>).detail;
      if (created?.project_id === project.id) {
        setTasks((prev) => (prev.some((x) => x.id === created.id) ? prev : [...prev, created]));
        markUpdated();
      }
    };
    window.addEventListener(TASK_CREATED_EVENT, onQuick);
    return () => window.removeEventListener(TASK_CREATED_EVENT, onQuick);
  }, [project.id, markUpdated]);

  // MW-5 & MW-14 & MW-40: Layout 의 단일 프로젝트 SSE 스트림을 공유 구독 + 재연결 시 전체 동기화
  const sseRefreshTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    return () => {
      if (sseRefreshTimerRef.current) window.clearTimeout(sseRefreshTimerRef.current);
    };
  }, [project.id]);

  const handleProjectEvent = useCallback(
    (msg: ProjectEventDetail) => {
      if (msg.event === "pipeline.updated") {
        pipelineApi.forProject(project.id).then((p) => {
          setStages(p);
          markUpdated();
        }, () => {});
      }
      if (msg.event === "cycle.updated") {
        cyclesApi.list(project.id).then(setCycles, () => {});
      }
      if (msg.event === "milestone.updated") {
        milestonesApi.list(project.id).then(setMilestones, () => {});
      }
      if (msg.event === "triage.updated") {
        triageApi.list(project.id).then((tr) => setTriageCount(tr.filter((x) => x.triage_status === "pending").length), () => {});
      }
      if (msg.event.startsWith("task.") || msg.event.startsWith("comment.") || msg.event === "github.linked") {
        if (sseRefreshTimerRef.current) window.clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = window.setTimeout(() => {
          tasksApi.list(project.id).then((list) => {
            setTasks(list);
            markUpdated();
          }, () => {});
        }, 150);
      }
    },
    [project.id, markUpdated],
  );
  const handleProjectReconnect = useCallback(() => {
    void reload().then(markUpdated, () => {});
  }, [reload, markUpdated]);
  const liveStatus = useProjectSSE(project.id, handleProjectEvent, handleProjectReconnect);

  const usersById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const allTags = useMemo(() => [...new Set(tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b)), [tasks]);
  const allVersions = useMemo(
    () => sortVersionLabels([...new Set(tasks.flatMap((t) => (t.version ? [t.version] : [])))]),
    [tasks],
  );

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    setViewError("");
    try {
      const task = await tasksApi.create(project.id, { title: newTitle.trim(), due_date: createDue });
      onCreated(task);
      setNewTitle("");
      navigate(taskPath(task.id));
    } catch {
      setViewError("일감을 등록하지 못했습니다. 제목과 연결 상태를 확인해 주세요.");
    } finally {
      setCreating(false);
    }
  };

  const onCreated = useCallback((task: Task) =>
    setTasks((prev) => prev.some((t) => t.id === task.id) ? prev : [...prev, task]), []);
  const onChanged = useCallback((task: Task) => setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t))), []);
  const onDeleted = useCallback(
    (id: string) => {
      const removed = tasksRef.current.find((t) => t.id === id);
      setTasks((prev) => prev.filter((t) => t.id !== id));
      if (removed) {
        pushUndo(`${project.key}-${removed.number}을(를) 휴지통으로 이동했습니다`, async () => {
          await trashApi.restore(project.id, "task", id);
          const refreshed = await tasksApi.list(project.id);
          setTasks(refreshed);
        });
      }
    },
    [project.id, project.key, pushUndo],
  );

  const { visible, stageCounts, attention, hiddenDoneCount } = useMemo(
    () => selectTaskView(tasks, view, project.key, me?.id, today),
    [tasks, view, project.key, me?.id, today],
  );

  useEffect(() => {
    // 필터 변경이나 실시간 갱신으로 사라진 일감은 일괄 수정에서 제외한다.
    setSelectedIds((prev) => {
      if (!prev.size) return prev;
      if (layout !== "list" && layout !== "board") return new Set();
      const present = new Set(visible.map((t) => t.id));
      const next = new Set([...prev].filter((id) => present.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [visible, layout]);

  const advancedFilters = [
    ...(!["all", "me", "none"].includes(assignee) ? [["assignee", usersById.get(assignee)?.name || "지정 작업자"]] : []),
    ["priority", priority && PRIORITY_LABEL[priority]],
    ["tag", tag && `#${tag}`],
    ["due", dueFilter && DUE_LABELS[dueFilter]],
    ["blocked", view.blocked ? "차단됨" : ""],
    ["by", view.involvement === "watching" ? "구독 중" : view.involvement === "reported" ? "내가 등록" : ""],
    ["cycle", cycleFilter && (cycleFilter === "none" ? "사이클 미지정" : cycles.find((c) => c.id === cycleFilter)?.name || "지정 사이클")],
    ["milestone", milestoneFilter && (milestoneFilter === "none" ? "마일스톤 미지정" : milestones.find((m) => m.id === milestoneFilter)?.name || "지정 마일스톤")],
    ...view.custom.map(({ key, filter }) => [`cf_${key}`, `${project.custom_fields?.find((cf) => cf.key === key)?.name} · ${filter === "none" ? "미지정" : filter}`]),
    ["sort", { number: "", updated: "최신 수정순", priority: "우선순위순", due: "마감일순" }[sort]],
  ].filter(([, label]) => label);
  const advancedFilterCount = advancedFilters.length;
  const hasFilters =
    assignee !== "all" ||
    advancedFilterCount > 0 ||
    !!versionFilter ||
    !!quickQuery ||
    !!stageGroup ||
    doneMode !== autoDefaultDoneMode ||
    (layout === "board" && boardGroupBy !== "none") ||
    (layout === "list" && (listGroupBy !== "stage" || view.hierarchy));

  const visibleStages = useMemo(() => {
    const active = stages.filter((s) => !s.hidden);
    return active.length > 0 ? active : stages;
  }, [stages]);

  // 보드에서 실제로 렌더할 컬럼 (KPI 타일 필터 및 '완료 숨김' 반영)
  const boardStages = useMemo(() => {
    return visibleStages.filter((s) => {
      if (stageGroup && !matchesStageGroup(s.key, stageGroup)) return false;
      if (s.key === "done" && doneMode === "hide" && stageGroup !== "done") return false;
      return true;
    });
  }, [visibleStages, stageGroup, doneMode]);


  const boardSwimlanes = useMemo(() => {
    if (layout !== "board" || boardGroupBy === "none") return null;
    return groupTasks(visible, boardGroupBy, { stages: boardStages, usersById, milestones, cycles });
  }, [layout, boardGroupBy, visible, boardStages, usersById, milestones, cycles]);

  const can = (perm: Permission) => canDo(project, perm);
  const canEdit = can("edit");
  const context: BoardContext = { project, tasks, stages: visibleStages, cycles, milestones, users, members, can, onCreated, onChanged, onDeleted };

  const undoEdits = async (changes: { after: Task; inverse: TaskUpdate }[]) => {
    const latest = await tasksApi.list(project.id);
    const byId = new Map(latest.map((task) => [task.id, task]));
    const results = await Promise.allSettled(changes.map(async ({ after, inverse }) => {
      const current = byId.get(after.id);
      if (!current || !canUndoTask(after, current, inverse)) return false;
      await tasksApi.update(project.id, after.id, { ...inverse, expected_updated_at: current.updated_at });
      return true;
    }));
    await refresh();
    const skipped = results.filter((r) => r.status === "rejected" || !r.value).length;
    if (skipped) {
      setViewError(`이미 변경되었거나 저장하지 못한 일감 ${skipped}건은 되돌리지 않았습니다.`);
      throw new Error("Undo incomplete");
    }
  };

  const patchTask = async (taskId: string, body: TaskUpdate) => {
    const current = tasks.find((t) => t.id === taskId);
    if (!current || !canEdit) return false;
    setViewError("");
    const inverse = buildInverseTaskPatch(current, body);
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, ...body } : t)));
    try {
      const updated = await tasksApi.update(project.id, taskId, { ...body, expected_updated_at: current.updated_at });
      onChanged(updated);
      if (inverse) {
        const assigneeUser = body.assignee_id ? usersById.get(body.assignee_id) : null;
        const msg = describeTaskPatch(`${project.key}-${current.number}`, body, {
          stages,
          assigneeName: assigneeUser?.name || assigneeUser?.email || null,
        });
        pushUndo(msg, () => undoEdits([{ after: updated, inverse }]));
      }
      return true;
    } catch (error) {
      onChanged(current);
      setViewError(error instanceof ApiError && error.status === 409
        ? `${project.key}-${current.number}의 최신 변경을 확인한 뒤 다시 시도하세요.`
        : `${project.key}-${current.number} 변경을 저장하지 못했습니다.`);
      await refresh();
      return false;
    }
  };

  const moveStage = (taskId: string, target: PipelineStage) => {
    const current = tasks.find((t) => t.id === taskId);
    if (!current || current.stage === target) return;
    if (
      target === "in_progress" &&
      (current.blocked_by_count ?? 0) > 0 &&
      !confirm(`미완료 선행 일감 ${current.blocked_by_count}건에 차단되어 있습니다. 그래도 '진행 중'으로 이동할까요?`)
    ) {
      return;
    }
    patchTask(taskId, { stage: target });
  };

  const handleDrop = (e: DragEvent, target: PipelineStage) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData("text/plain") || draggingId;
    setDropStage(null);
    setDraggingId(null);
    if (taskId) moveStage(taskId, target);
  };

  const saveCurrentView = async (e: FormEvent) => {
    e.preventDefault();
    if (!saveName?.trim() || savingView) return;
    setSavingView(true);
    setViewError("");
    try {
      const created = await viewsApi.create(project.id, { name: saveName.trim(), layout, filters: taskViewFilters(view) });
      setSavedViews((prev) => [...prev, created]);
      setSaveName(null);
    } catch {
      setViewError("보기를 저장하지 못했습니다. 이름과 연결 상태를 확인해 주세요.");
    } finally {
      setSavingView(false);
    }
  };

  const applyView = (v: SavedView) => {
    setParams(taskViewParams(v), { replace: true });
    setMoreFiltersOpen(false);
  };

  const removeView = async (v: SavedView) => {
    if (!confirm(`저장된 뷰 '${v.name}' 을 삭제할까요?`)) return;
    try {
      await viewsApi.remove(project.id, v.id);
      setSavedViews((prev) => prev.filter((x) => x.id !== v.id));
    } catch {
      setViewError("저장된 뷰를 삭제하지 못했습니다.");
    }
  };

  const toggleSelect = useCallback((taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback((checked: boolean, visibleIds: string[]) => {
    setSelectedIds(checked ? new Set(visibleIds) : new Set());
  }, []);

  // MW-28: 보드·리스트 키보드 내비게이션 (/ 검색 포커스, J/K 이동, Enter 열기, X 일괄 선택)
  useEffect(() => {
    if (openTaskId || quickAction) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]")) return;
      const target = e.target instanceof Element ? e.target : null;
      const typing = Boolean(target?.closest("input, textarea, select, [contenteditable='true']"));
      if (typing) {
        if (e.key === "Escape" && target === quickSearchRef.current) {
          quickSearchRef.current?.blur();
        }
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        quickSearchRef.current?.focus();
        quickSearchRef.current?.select();
        return;
      }
      if (e.defaultPrevented || e.isComposing || layout === "timeline" || layout === "calendar") return;
      const k = e.key.toLowerCase();
      if (!["j", "k", "arrowup", "arrowdown", "enter", "escape", "x", "s", "p", "a", "l", "v", "d"].includes(k)) return;
      if (k === "enter" && target?.closest("a, button, [role='button']")) return;
      // 접힌 그룹과 더 보기 뒤의 일감을 건너뛰고 실제 화면 순서로 이동한다.
      const navigableTaskIds = Array.from(
        document.querySelectorAll<HTMLElement>(".board [data-task-id], .task-list-table [data-task-id], .task-tree [data-task-id]"),
        (row) => row.dataset.taskId!,
      );
      if (navigableTaskIds.length === 0) return;

      // MW-46: 포커스(J/K) 또는 호버된 일감에 대해 즉시 단축키 팝오버 (S/P/A/L/V/D)
      const quickMap: Record<string, QuickActionKind> = {
        s: "stage",
        p: "priority",
        a: "assignee",
        l: "tags",
        v: "version",
        d: "due",
      };
      if (canEdit && quickMap[k]) {
        const activeId =
          (focusedTaskId && navigableTaskIds.includes(focusedTaskId) ? focusedTaskId : null) ?? hoveredTaskIdRef.current;
        if (activeId && navigableTaskIds.includes(activeId)) {
          e.preventDefault();
          setFocusedTaskId(activeId);
          const rect = document.querySelector(`[data-task-id="${activeId}"]`)?.getBoundingClientRect() ?? null;
          setQuickAction({ kind: quickMap[k], taskId: activeId, rect });
          return;
        }
      }

      if (k === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedTaskId((cur) => {
          const idx = cur ? navigableTaskIds.indexOf(cur) : -1;
          const nextId = navigableTaskIds[(idx + 1) % navigableTaskIds.length];
          requestAnimationFrame(() =>
            document.querySelector(`[data-task-id="${nextId}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
          );
          return nextId;
        });
      } else if (k === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedTaskId((cur) => {
          const idx = cur ? Math.max(0, navigableTaskIds.indexOf(cur)) : 0;
          const nextId = navigableTaskIds[(idx - 1 + navigableTaskIds.length) % navigableTaskIds.length];
          requestAnimationFrame(() =>
            document.querySelector(`[data-task-id="${nextId}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
          );
          return nextId;
        });
      } else if (e.key === "Enter" && focusedTaskId && navigableTaskIds.includes(focusedTaskId)) {
        e.preventDefault();
        navigate(taskPath(focusedTaskId));
      } else if (k === "x" && canEdit && focusedTaskId && navigableTaskIds.includes(focusedTaskId)) {
        e.preventDefault();
        toggleSelect(focusedTaskId);
      } else if (e.key === "Escape" && focusedTaskId) {
        setFocusedTaskId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openTaskId, layout, quickAction, focusedTaskId, canEdit, navigate, taskPath, toggleSelect]);

  const selectedTasks = useMemo(() => tasks.filter((t) => selectedIds.has(t.id)), [tasks, selectedIds]);
  const runBulk = async (patch: Omit<TaskBulkRequest, "task_ids" | "expected_versions">) => {
    const ids = selectedTasks.map((t) => t.id);
    if (!ids.length || bulkBusy) return false;
    if (ids.length > 200) {
      setViewError("한 번에 최대 200건까지 편집할 수 있습니다.");
      return false;
    }
    if (patch.delete && !confirm(`선택한 일감 ${ids.length}건을 삭제할까요?`)) return false;
    const versions = Object.fromEntries(selectedTasks.map((t) => [t.id, t.updated_at]));
    setViewError("");
    setBulkBusy(true);
    try {
      const res = await tasksApi.bulk(project.id, {
        task_ids: ids, expected_versions: patch.delete ? undefined : versions, ...patch,
      });
      if (patch.delete) {
        const gone = new Set(ids);
        setTasks((prev) => prev.filter((t) => !gone.has(t.id)));
        pushUndo(`일감 ${res.affected}건을 휴지통으로 이동했습니다`, async () => {
          await Promise.all(ids.map((id) => trashApi.restore(project.id, "task", id)));
          await refresh();
        });
      } else if (res.tasks.length > 0) {
        const byId = new Map(res.tasks.map((t) => [t.id, t]));
        setTasks((prev) => prev.map((t) => byId.get(t.id) ?? t));
        const changes = selectedTasks.flatMap((before) => {
          const after = byId.get(before.id);
          if (!after) return [];
          const inverse = bulkInverse(before, after, patch);
          return inverse ? [{ after, inverse }] : [];
        });
        if (changes.length) {
          const label = patch.due_date === undefined ? "일괄 수정했습니다" : patch.due_date ? "마감일을 변경했습니다" : "마감일을 해제했습니다";
          pushUndo(`일감 ${changes.length}건 ${label}`, () => undoEdits(changes));
        }
      }
      setSelectedIds(new Set());
      setBulkTag("");
      setBulkVersion("");
      return true;
    } catch (error) {
      setViewError(error instanceof ApiError && error.status === 409
        ? "선택한 일감에 새 변경이 있습니다. 일괄 편집을 적용하지 않았습니다."
        : "일괄 편집을 완료하지 못했습니다. 선택한 일감을 확인해 주세요.");
      await refresh();
      return false;
    } finally {
      setBulkBusy(false);
    }
  };

  const renderCard = (task: Task) => (
    <TaskCard
      key={task.id}
      task={task}
      taskKey={`${project.key}-${task.number}`}
      href={taskPath(task.id)}
      assignee={task.assignee_id ? usersById.get(task.assignee_id) : undefined}
      stages={stages}
      customFields={project.custom_fields}
      selected={task.id === openTaskId}
      focused={task.id === focusedTaskId}
      compact={compact}
      checked={selectedIds.has(task.id)}
      onToggleCheck={canEdit ? toggleSelect : undefined}
      onMoveStage={canEdit ? moveStage : undefined}
      draggable={canEdit}
      dragging={draggingId === task.id}
      onHover={(id) => {
        hoveredTaskIdRef.current = id;
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", task.id);
        e.dataTransfer.effectAllowed = "move";
        setDraggingId(task.id);
      }}
      onDragEnd={() => {
        setDraggingId(null);
        setDropStage(null);
      }}
    />
  );

  const renderColumn = (stage: PipelineStageInfo, colTasks: Task[], laneKey?: string) => {
    const overWip = !laneKey && stage.wip_limit != null && colTasks.length > stage.wip_limit;
    const tone = stage.color || STAGE_TONE[stage.key];
    const isCollapsed = !laneKey && collapsedCols.has(stage.key);
    const colKey = laneKey ? `${laneKey}:${stage.key}` : stage.key;

    if (isCollapsed) {
      return (
        <section
          key={colKey}
          className={`column is-collapsed ${tone} ${dropStage === stage.key ? "is-drop-target" : ""}`}
          onClick={() => toggleCollapseCol(stage.key)}
          onDragOver={(e) => {
            if (!canEdit) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (dropStage !== stage.key) setDropStage(stage.key);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropStage((cur) => (cur === stage.key ? null : cur));
          }}
          onDrop={(e) => handleDrop(e, stage.key)}
          role="button"
          tabIndex={0}
          aria-label={`${stage.label} 컬럼 펼치기 (${colTasks.length}건)`}
          title={`${stage.label} 펼치기 (${colTasks.length}건 · 카드 드롭 가능)`}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && toggleCollapseCol(stage.key)}
        >
          <span className="dot" />
          <span className="col-collapsed-count mono">{colTasks.length}</span>
          <span className="col-collapsed-label">{stage.label}</span>
        </section>
      );
    }

    const donePartition = stage.key === "done" ? partitionDoneByMonth(colTasks, doneMode) : null;
    const shouldTruncate =
      stage.key !== "done" && !quickQuery.trim() && !expandedLongCols.has(colKey) && colTasks.length > COL_PAGE_SIZE;
    const visibleColTasks = shouldTruncate ? colTasks.slice(0, COL_PAGE_SIZE) : colTasks;

    return (
      <section
        key={colKey}
        className={`column ${tone} ${dropStage === stage.key ? "is-drop-target" : ""} ${overWip ? "is-wip-exceeded" : ""}`}
        onDragOver={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (dropStage !== stage.key) setDropStage(stage.key);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropStage((cur) => (cur === stage.key ? null : cur));
        }}
        onDrop={(e) => handleDrop(e, stage.key)}
      >
        <h3 className="column-head">
          <span className="dot" />
          <span>{stage.label}</span>
          <span
            className={`count ${overWip ? "wip-over" : ""}`}
            title={stage.wip_limit ? `WIP 상한 ${stage.wip_limit}건${overWip ? " 초과" : ""}` : undefined}
          >
            {stage.wip_limit && !laneKey ? `${colTasks.length}/${stage.wip_limit}` : colTasks.length}
            {overWip && " !"}
          </span>
          {stage.key === "done" && !(laneKey && boardGroupBy === "version") && (
            <button
              type="button"
              className={`done-mode-toggle ${doneMode === "version" ? "is-active" : ""}`}
              onClick={() => setDoneMode(doneMode === "version" ? "monthly" : "version")}
              aria-pressed={doneMode === "version"}
              title={
                doneMode === "version"
                  ? "완료 컬럼: 버전별 묶음 중 (클릭하여 월별로 전환)"
                  : "완료 컬럼만 버전별로 묶어 보기"
              }
            >
              버전별
            </button>
          )}
          {!laneKey && (
            <button
              type="button"
              className="icon-btn col-collapse-btn"
              onClick={() => toggleCollapseCol(stage.key)}
              title={`${stage.label} 컬럼 접기`}
              aria-label={`${stage.label} 컬럼 접기`}
            >
              ‹
            </button>
          )}
        </h3>

        {colTasks.length === 0 && <div className="column-empty">비어 있음</div>}

        {donePartition ? (
          <>
            {doneMode === "version" && donePartition.buckets.length > 0 && (() => {
              const bucketKeys = donePartition.buckets.map((b) => `${colKey}:${b.key}`);
              const allOpen = Boolean(quickQuery.trim()) || bucketKeys.every((k) => expandedMonths.has(k));
              return (
                <div className="done-subhead">
                  <span>버전별 묶음 · {donePartition.buckets.length}개</span>
                  {!quickQuery.trim() && (
                    <button
                      type="button"
                      className="done-subhead-btn"
                      onClick={() => setBucketsExpanded(bucketKeys, !allOpen)}
                    >
                      {allOpen ? "모두 접기" : "모두 펼치기"}
                    </button>
                  )}
                </div>
              );
            })()}
            {donePartition.buckets.length > 0 && donePartition.expandedLabel && (
              <div className="done-subhead">
                <span>{donePartition.expandedLabel}</span>
                <span className="mono">{donePartition.expanded.length}</span>
              </div>
            )}
            {donePartition.expanded.length === 0 && donePartition.buckets.length > 0 && donePartition.expandedLabel && (
              <div className="done-empty-note">해당 기간 완료 일감이 없습니다</div>
            )}
            {donePartition.expanded.map(renderCard)}
            {donePartition.buckets.map((bucket) => {
              const bKey = `${colKey}:${bucket.key}`;
              const open = Boolean(quickQuery.trim()) || expandedMonths.has(bKey);
              return (
                <div key={bKey} className={`month-bucket ${bucket.kind === "version" ? "is-version" : ""} ${open ? "is-open" : ""}`}>
                  <button type="button" className="month-bucket-head" aria-expanded={open} onClick={() => toggleMonth(bKey)}>
                    <ChevronIcon size={11} className={open ? "is-open" : ""} />
                    <span className={`month-bucket-label ${bucket.kind === "version" ? "mono" : ""}`}>{bucket.label}</span>
                    <span className="month-bucket-count mono">{bucket.tasks.length}건</span>
                  </button>
                  {open && <div className="month-bucket-body">{bucket.tasks.map(renderCard)}</div>}
                </div>
              );
            })}
          </>
        ) : (
          <>
            {visibleColTasks.map(renderCard)}
            {shouldTruncate && (
              <button type="button" className="col-more-btn" onClick={() => toggleLongCol(colKey)}>
                + 나머지 {colTasks.length - COL_PAGE_SIZE}건 더 보기
              </button>
            )}
            {!shouldTruncate && !quickQuery.trim() && colTasks.length > COL_PAGE_SIZE && (
              <button type="button" className="col-more-btn" onClick={() => toggleLongCol(colKey)}>
                접기 ({COL_PAGE_SIZE}건만 보기)
              </button>
            )}
          </>
        )}
      </section>
    );
  };

  if (loadState !== "ready" && !stages.length) {
    return (
      <div className="card task-board-loading" role="status">
        {loadState === "loading" ? "일감을 불러오는 중…" : (
          <>
            <span>일감을 불러오지 못했습니다.</span>
            <button className="btn" disabled={refreshing} onClick={refresh}>다시 시도</button>
          </>
        )}
      </div>
    );
  }

  return (
    <>
      {loadState === "error" && (
        <div className="task-view-notice" role="alert">
          새로고침하지 못해 마지막으로 불러온 일감을 표시합니다.
          <button className="btn btn-sm" disabled={refreshing} onClick={refresh}>다시 시도</button>
        </div>
      )}
      <TaskOverview stages={visibleStages} stageCounts={stageCounts} attention={attention} view={view} onFilter={setParam} />
      {viewError && (
        <div className="task-view-notice" role="alert">
          {viewError}
          <button className="icon-btn" aria-label="오류 닫기" onClick={() => setViewError("")}><CloseIcon size={12} /></button>
        </div>
      )}

      <div className="board-toolbar">
        {can("create") ? (
          <form onSubmit={create} className="board-create">
            <input
              disabled={creating} value={newTitle} onChange={(e) => setNewTitle(e.target.value)}
              maxLength={200} aria-label="새 일감 제목"
              placeholder={createDue ? `${formatDate(createDue)} 마감 일감 제목` : "새 일감 제목을 입력하세요"}
            />
            <button type="submit" className="btn btn-primary" disabled={creating || !newTitle.trim()}>
              <PlusIcon size={11} /> 일감 등록
            </button>
          </form>
        ) : (
          <span className="board-create muted readonly-note">보기 권한만 있어 일감을 등록할 수 없습니다.</span>
        )}
        <div className="row board-actions">
          <RefreshButton refreshing={refreshing} lastUpdated={lastUpdated} onClick={refresh} shortcut />
          <Link to={`/projects/${project.id}/triage`} className="btn btn-sm" title="트리아지 / 인테이크 대기열">
            트리아지{triageCount > 0 && <span className="pill tone-wait" style={{ marginLeft: 5 }}>{triageCount}</span>}
          </Link>
          <span
            className={`live-pill ${liveStatus === "connected" ? "is-live" : ""}`}
            title={liveStatus === "connected" ? "실시간 동기화 연결됨 (SSE) · 30초마다 자동 보강" : "실시간 연결 재시도 중 · 30초마다 자동 새로고침"}
          >
            <span className="live-dot" />
            {liveStatus === "connected" ? "실시간" : "연결 중"}
          </span>
          <div className="segment" role="group" aria-label="보기 방식">
            {([
              ["board", "보드"],
              ["list", "리스트"],
              ["timeline", "타임라인"],
              ["calendar", "달력"],
            ] as const).map(([v, label]) => (
              <button key={v} aria-pressed={layout === v} onClick={() => setParam("view", v)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* MW-16: 핵심 정리 컨트롤 바 (즉시 검색 · 완료 월별 묶음 · 그룹핑 · 밀도 · 상세 필터 토글) */}
      <div className={`organize-bar ${moreFiltersOpen ? "filters-open" : ""}`}>
        <div className="segment" role="group" aria-label="작업자 필터">
          {(["all", "me", "none"] as const).map((f) => (
            <button key={f} aria-pressed={assignee === f} onClick={() => setParam("assignee", f)}>
              {{ all: "전체", me: "내 일감", none: "미지정" }[f]}
            </button>
          ))}
        </div>

        <label className="quick-filter" aria-label="보드 내 빠른 검색">
          <SearchIcon size={12} />
          <input
            ref={quickSearchRef}
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              setParam("q", e.target.value);
            }}
            placeholder="키·제목·#레이블 필터 (/)"
          />
          {searchText && (
            <button type="button" className="icon-btn" onClick={() => { setSearchText(""); setParam("q", ""); quickSearchRef.current?.focus(); }} aria-label="검색어 지우기">
              <CloseIcon size={11} />
            </button>
          )}
        </label>

        <select
          className="filter-select"
          value={groupDone ? doneMode : doneMode === "hide" ? "hide" : "all"}
          onChange={(e) => setDoneMode(e.target.value as DoneDisplayMode)}
          aria-label="완료 일감 표시 방식"
          title="완료 컬럼 정리 방식"
        >
          {groupDone && (
            <>
              <option value="version">완료: 버전별 묶음</option>
              <option value="monthly">완료: 이번 달 펼침 (이전 월 묶음)</option>
              <option value="recent7">완료: 최근 7일만 펼침</option>
            </>
          )}
          <option value="hide">완료: 모두 숨김 (진행 집중)</option>
          <option value="all">{groupDone ? "완료: 전체 펼침" : "완료 포함"}</option>
        </select>

        {(allVersions.length > 0 || versionFilter) && (
          <select
            className="filter-select"
            value={versionFilter}
            onChange={(e) => setParam("ver", e.target.value)}
            aria-label="버전 필터"
            title="버전별 필터"
          >
            <option value="">모든 버전</option>
            <option value="none">버전 미지정</option>
            {versionFilter && versionFilter !== "none" && !allVersions.includes(versionFilter) && <option value={versionFilter}>{versionFilter}</option>}
            {allVersions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        )}

        {showGrouping && (
          <select
            className="filter-select"
            value={view.hierarchy ? "hierarchy" : layout === "board" ? boardGroupBy : listGroupBy}
            onChange={(e) => setParam("group", e.target.value)}
            aria-label="그룹핑 기준"
            title={layout === "board" ? "보드 스윔레인 묶기" : "리스트 섹션 묶기"}
          >
            {layout === "list" && <option value="stage">그룹: 단계별</option>}
            {layout === "list" && <option value="hierarchy">그룹: 상하위 구조</option>}
            <option value="none">{layout === "board" ? "스윔레인: 없음" : "그룹: 없음 (평면)"}</option>
            {allVersions.length > 0 && <option value="version">그룹: 버전별</option>}
            <option value="priority">그룹: 우선순위별</option>
            <option value="assignee">그룹: 작업자별</option>
            {milestones.length > 0 && <option value="milestone">그룹: 마일스톤별</option>}
            {cycles.length > 0 && <option value="cycle">그룹: 사이클별</option>}
          </select>
        )}

        {showGrouping && (
          <button
            type="button"
            className={`btn btn-sm ${compact ? "btn-accent" : ""}`}
            aria-pressed={compact}
            onClick={toggleCompact}
            title="카드를 슬림하게 줄여 한 화면에 더 많은 일감 보기"
          >
            {compact ? "컴팩트 켜짐" : "컴팩트"}
          </button>
        )}

        <button
          type="button"
          className={`btn btn-sm filter-toggle ${moreFiltersOpen ? "btn-primary" : ""}`}
          aria-expanded={moreFiltersOpen}
          onClick={() => setMoreFiltersOpen((o) => !o)}
        >
          필터{advancedFilterCount > 0 && <span className="pill tone-wait">{advancedFilterCount}</span>}
        </button>

        {hasFilters && (
          <button
            type="button"
            className="btn btn-sm btn-ghost filter-reset"
            onClick={() => {
              setSavedDoneMode(null);
              persistDoneMode(project.id, null);
              setParams(layout === "board" ? {} : { view: layout }, { replace: true });
            }}
          >
            초기화
          </button>
        )}
        {can("create") && (
          <button type="button" className="btn btn-sm" aria-expanded={saveName !== null} onClick={() => setSaveName((name) => name === null ? "" : null)}>
            + 뷰 저장
          </button>
        )}
        <TaskViewShare project={project} view={view} savedViews={savedViews} visible={visible}
          stages={visibleStages} usersById={usersById} today={today} />
      </div>

      {saveName !== null && (
        <form className="task-save-form" onSubmit={saveCurrentView}>
          <input
            autoFocus
            value={saveName}
            maxLength={60}
            aria-label="저장할 뷰 이름"
            placeholder="예: 이번 주에 마감하는 내 일감"
            onChange={(e) => setSaveName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) setSaveName(null); }}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={!saveName.trim() || savingView}>저장</button>
          <button type="button" className="btn btn-sm" onClick={() => setSaveName(null)}>취소</button>
          <span className="muted">프로젝트 멤버 모두에게 표시됩니다.</span>
        </form>
      )}

      {moreFiltersOpen && (
        <div className="filter-bar is-advanced">
          <select className="filter-select" value={stageGroup} onChange={(e) => setParam("sg", e.target.value)} aria-label="단계 필터">
            <option value="">모든 단계</option>
            <option value="open">미완료</option>
            <option value="todo_backlog">대기 중</option>
            <option value="review_qa">{stageFilterLabel("review_qa", visibleStages)}</option>
            {visibleStages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <select className="filter-select" value={view.involvement} onChange={(e) => setParam("by", e.target.value)} aria-label="참여 필터">
            <option value="">모든 참여 유형</option>
            <option value="watching">구독 중</option>
            <option value="reported">내가 등록</option>
          </select>
          <select
            className="filter-select"
            value={["all", "me", "none"].includes(assignee) ? "" : assignee}
            onChange={(e) => setParam("assignee", e.target.value || "all")}
            aria-label="작업자 선택"
          >
            <option value="">작업자별…</option>
            {members.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name || u.email}
              </option>
            ))}
          </select>
          <select className="filter-select" value={priority} onChange={(e) => setParam("priority", e.target.value)} aria-label="우선순위 필터">
            <option value="">모든 우선순위</option>
            {(["urgent", "high", "medium", "low"] as Priority[]).map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABEL[p]}
              </option>
            ))}
          </select>
          {allTags.length > 0 && (
            <select className="filter-select" value={tag} onChange={(e) => setParam("tag", e.target.value)} aria-label="레이블 필터">
              <option value="">모든 레이블</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </select>
          )}
          {cycles.length > 0 && (
            <select className="filter-select" value={cycleFilter} onChange={(e) => setParam("cycle", e.target.value)} aria-label="사이클 필터">
              <option value="">모든 사이클</option>
              <option value="none">사이클 미지정</option>
              {cycles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.status === "active" ? "● " : ""}
                  {c.name}
                </option>
              ))}
            </select>
          )}
          {milestones.length > 0 && (
            <select className="filter-select" value={milestoneFilter} onChange={(e) => setParam("milestone", e.target.value)} aria-label="마일스톤 필터">
              <option value="">모든 마일스톤</option>
              <option value="none">마일스톤 미지정</option>
              {milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
          {(project.custom_fields ?? [])
            .filter((cf) => cf.kind === "select" && cf.options.length > 0)
            .map((cf) => (
              <select
                key={cf.key}
                className="filter-select"
                value={params.get(`cf_${cf.key}`) ?? ""}
                onChange={(e) => setParam(`cf_${cf.key}`, e.target.value)}
                aria-label={`${cf.name} 필터`}
              >
                <option value="">모든 {cf.name}</option>
                <option value="none">{cf.name} 미지정</option>
                {cf.options.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            ))}
          <select className="filter-select" value={dueFilter} onChange={(e) => setParam("due", e.target.value)} aria-label="마감일 필터">
            <option value="">모든 일정</option>
            {Object.entries(DUE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <select className="filter-select" value={sort} onChange={(e) => setParam("sort", e.target.value)} aria-label="정렬">
            <option value="number">번호순</option>
            <option value="priority">우선순위순</option>
            <option value="due">마감일순</option>
            <option value="updated">최신 수정순</option>
          </select>
        </div>
      )}

      {(savedViews.length > 0 || hiddenDoneCount > 0 || hasFilters) && (
        <div className="saved-views-bar">
          {hasFilters && <strong className="muted" role="status">{visible.length}건</strong>}
          {advancedFilters.map(([key, label]) => (
            <span key={key} className="conn-chip task-filter-chip">
              {label}
              <button type="button" className="chip-del" onClick={() => setParam(key, "")} aria-label={`${label} 필터 해제`}>×</button>
            </span>
          ))}
          {stageGroup && (
            <span className="conn-chip tone-run">
              {stageFilterLabel(stageGroup, visibleStages)}
              <button type="button" className="chip-del" onClick={() => setParam("sg", "")} title="필터 해제">
                ×
              </button>
            </span>
          )}
          {hiddenDoneCount > 0 && (
            <span className="conn-chip">
              완료 {hiddenDoneCount}건 숨김
              <button
                type="button"
                className="link-btn"
                style={{ marginLeft: 4, color: "var(--accent)", fontWeight: 600 }}
                onClick={() => setDoneMode(autoDefaultDoneMode)}
              >
                {autoDefaultDoneMode === "version" ? "버전별 보기" : "이번 달 보기"}
              </button>
            </span>
          )}
          {savedViews.length > 0 && <span className="muted" style={{ fontSize: 11.5 }}>저장된 뷰</span>}
          {savedViews.map((v) => (
            <span key={v.id} className="conn-chip att-chip">
              <button type="button" className="link-btn" onClick={() => applyView(v)}>
                {v.name}
              </button>
              {(v.created_by === me?.id || can("delete") || can("admin")) && (
                <button type="button" className="chip-del" title="뷰 삭제" onClick={() => removeView(v)}>
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      {layout === "board" && !visible.length && hasFilters && (
        <div className="task-view-notice" role="status">조건에 맞는 일감이 없습니다. 필터를 해제하면 전체 목록을 볼 수 있습니다.</div>
      )}

      {layout === "board" && (
        <div className="canvas">
          {boardSwimlanes ? (
            boardSwimlanes.length === 0 ? (
              <div className="empty">조건에 맞는 일감이 없습니다.</div>
            ) : (
              <div className="swimlanes">
                {boardSwimlanes.map((lane) => {
                  const collapsed = collapsedLanes.has(lane.key);
                  return (
                    <div key={lane.key} className={`swimlane ${lane.tone ?? ""}`}>
                      <button type="button" className="swimlane-head" aria-expanded={!collapsed} onClick={() => toggleLane(lane.key)}>
                        <ChevronIcon size={12} className={!collapsed ? "is-open" : ""} />
                        {lane.tone && <span className="dot" />}
                        <strong>{lane.label}</strong>
                        <span className="pill">{lane.tasks.length}건</span>
                      </button>
                      {!collapsed && (
                        <div className="board swimlane-board">
                          {boardStages.map((stage) =>
                            renderColumn(
                              stage,
                              lane.tasks.filter((t) => t.stage === stage.key),
                              lane.key,
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="board">
              {boardStages.map((stage) =>
                renderColumn(
                  stage,
                  visible.filter((t) => t.stage === stage.key),
                ),
              )}
            </div>
          )}
        </div>
      )}

      {view.hierarchy && (
        <TaskHierarchyView
          board={context}
          visible={visible}
          usersById={usersById}
          compact={compact}
          focusedTaskId={focusedTaskId}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onToggleAll={toggleAllVisible}
          onMoveStage={moveStage}
          onMoveParent={(id, parent_id) => patchTask(id, { parent_id })}
          onHoverTask={(id) => { hoveredTaskIdRef.current = id; }}
        />
      )}

      {layout === "list" && !view.hierarchy && (
        <TaskListView
          projectId={project.id}
          projectKey={project.key}
          tasks={visible}
          stages={visibleStages}
          usersById={usersById}
          milestones={milestones}
          cycles={cycles}
          groupBy={listGroupBy}
          doneMode={doneMode}
          compact={compact}
          canEdit={canEdit}
          focusedTaskId={focusedTaskId}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onToggleAll={toggleAllVisible}
          onMoveStage={moveStage}
          onHoverTask={(id) => {
            hoveredTaskIdRef.current = id;
          }}
        />
      )}

      {layout === "timeline" && (
        <TaskTimelineView
          projectId={project.id}
          projectKey={project.key}
          tasks={visible}
          milestones={milestones}
          usersById={usersById}
          canEdit={canEdit}
          onPatchTask={async (id, patch) => { await patchTask(id, patch); }}
        />
      )}

      {layout === "calendar" && (
        <TaskCalendarView
          projectId={project.id}
          projectKey={project.key}
          tasks={visible}
          stages={visibleStages}
          usersById={usersById}
          canEdit={canEdit}
          day={selectedDay}
          today={today}
          onSelect={(day) => setParam("day", day)}
          onChangeDue={(id, due_date) => patchTask(id, { due_date })}
        />
      )}

      {selectedIds.size > 0 && canEdit && (
        <div className="bulk-bar" role="region" aria-label="일괄 편집">
          <strong className="mono">{selectedIds.size}건 선택</strong>
          <BulkDeadline tasks={selectedTasks} projectKey={project.key} busy={bulkBusy}
            onApply={(due_date) => runBulk({ due_date })} />
          <select
            className="filter-select"
            value=""
            disabled={bulkBusy}
            aria-label="일괄 단계 변경"
            onChange={(e) => e.target.value && runBulk({ stage: e.target.value as PipelineStage })}
          >
            <option value="">단계 이동…</option>
            {stages.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            className="filter-select"
            value=""
            disabled={bulkBusy}
            aria-label="일괄 우선순위 변경"
            onChange={(e) => e.target.value && runBulk({ priority: e.target.value as Priority })}
          >
            <option value="">우선순위…</option>
            {(["urgent", "high", "medium", "low"] as Priority[]).map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABEL[p]}
              </option>
            ))}
          </select>
          <select
            className="filter-select"
            value=""
            disabled={bulkBusy}
            aria-label="일괄 작업자 배정"
            onChange={(e) => {
              if (!e.target.value) return;
              runBulk({ assignee_id: e.target.value === "__none__" ? null : e.target.value });
            }}
          >
            <option value="">작업자 배정…</option>
            <option value="__none__">미지정으로 해제</option>
            {members.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name || u.email}
              </option>
            ))}
          </select>
          {milestones.length > 0 && (
            <select className="filter-select" value="" disabled={bulkBusy} aria-label="일괄 마일스톤 변경"
              onChange={(e) => {
                if (e.target.value) void runBulk({ milestone_id: e.target.value === "__none__" ? null : e.target.value });
              }}>
              <option value="">마일스톤…</option>
              <option value="__none__">마일스톤 해제</option>
              {milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          )}
          {cycles.length > 0 && (
            <select
              className="filter-select"
              value=""
              disabled={bulkBusy}
              aria-label="일괄 사이클 배정"
              onChange={(e) => {
                if (!e.target.value) return;
                runBulk({ cycle_id: e.target.value === "__none__" ? null : e.target.value });
              }}
            >
              <option value="">사이클…</option>
              <option value="__none__">사이클 해제</option>
              {cycles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <form
            className="row"
            style={{ gap: 4 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (bulkVersion.trim()) runBulk({ version: bulkVersion.trim() });
            }}
          >
            <input
              className="bulk-tag-input mono"
              list="mw-bulk-versions"
              value={bulkVersion}
              maxLength={40}
              onChange={(e) => setBulkVersion(e.target.value)}
              placeholder="버전 (v0.1.0)"
              aria-label="일괄 버전 지정"
            />
            {allVersions.length > 0 && (
              <datalist id="mw-bulk-versions">
                {allVersions.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            )}
          </form>
          <form
            className="row"
            style={{ gap: 4 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (bulkTag.trim()) runBulk({ add_tags: [bulkTag.trim()] });
            }}
          >
            <input
              className="bulk-tag-input"
              value={bulkTag}
              onChange={(e) => setBulkTag(e.target.value)}
              placeholder="+ 레이블"
              aria-label="일괄 레이블 추가"
            />
          </form>
          {can("delete") && (
            <button type="button" className="btn btn-sm btn-danger" disabled={bulkBusy} onClick={() => runBulk({ delete: true })}>
              삭제
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedIds(new Set())}>
            해제
          </button>
        </div>
      )}

      {quickAction &&
        (() => {
          const targetTask = tasks.find((t) => t.id === quickAction.taskId);
          if (!targetTask) return null;
          return (
            <TaskQuickActionPopover
              kind={quickAction.kind}
              task={targetTask}
              taskKey={`${project.key}-${targetTask.number}`}
              anchorRect={quickAction.rect}
              stages={visibleStages}
              users={users}
              meId={me?.id}
              allTags={allTags}
              allVersions={allVersions}
              onApply={(patch) => {
                if (patch.stage !== undefined) {
                  moveStage(targetTask.id, patch.stage);
                } else {
                  void patchTask(targetTask.id, patch);
                }
              }}
              onClose={() => setQuickAction(null)}
            />
          );
        })()}

      <UndoToast key={undoEntry?.id} entry={undoEntry}
        onDismiss={() => setUndoEntry((current) => current?.id === undoEntry?.id ? null : current)} />

      <Outlet context={context} />
    </>
  );
}
