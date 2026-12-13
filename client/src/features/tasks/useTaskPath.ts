import { useCallback } from "react";
import { useLocation } from "react-router-dom";

/** 상세 패널과 연결된 일감을 오가도 현재 프로젝트의 보기·필터를 유지한다. */
export function useTaskPath(projectId: string) {
  const { search } = useLocation();
  return useCallback(
    (taskId?: string) => `/projects/${projectId}/tasks${taskId ? `/${taskId}` : ""}${search}`,
    [projectId, search],
  );
}
