import { useCallback, useMemo, useRef, useState } from "react";
import { pipelineApi, tasksApi, viewsApi } from "../../api";
import type { PipelineStageInfo, Project, SavedView, Task, User } from "../../types";
import { todayYmd } from "../../lib/time";

/** 한 문서에 목록이 여러 개 있어도 프로젝트마다 한 번만 조회한다. */
export function useWikiTasks(project: Project, meId: string | undefined, members: User[]) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [views, setViews] = useState<SavedView[]>([]);
  const [stages, setStages] = useState<PipelineStageInfo[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [viewsStatus, setViewsStatus] = useState<"loading" | "ready" | "error">("loading");
  const taskRequest = useRef(0);
  const metadataRequest = useRef(0);
  const reloadTasks = useCallback(async () => {
    const request = ++taskRequest.current;
    try {
      const list = await tasksApi.list(project.id);
      if (request !== taskRequest.current) return;
      setTasks(list);
      setStatus("ready");
    } catch {
      if (request === taskRequest.current) setStatus("error");
    }
  }, [project.id]);
  const reloadTaskMetadata = useCallback(async () => {
    const request = ++metadataRequest.current;
    const [viewList, pipeline] = await Promise.allSettled([viewsApi.list(project.id), pipelineApi.forProject(project.id)]);
    if (request !== metadataRequest.current) return;
    if (pipeline.status === "fulfilled") setStages(pipeline.value);
    if (viewList.status === "fulfilled") {
      setViews(viewList.value);
      setViewsStatus("ready");
    } else setViewsStatus("error");
  }, [project.id]);
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const users = useMemo(() => new Map(members.map((u) => [u.id, u])), [members]);
  const today = todayYmd();
  const taskData = useMemo(() => ({
    project, meId, today, tasks, byId, users, stages, status, views, viewsStatus, reloadTasks, reloadTaskMetadata,
  }), [project, meId, today, tasks, byId, users, stages, status, views, viewsStatus, reloadTasks, reloadTaskMetadata]);
  return taskData;
}

export type WikiTasks = ReturnType<typeof useWikiTasks>;
