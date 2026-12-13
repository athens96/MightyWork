import { useRef, useState } from "react";
import { saveBlob } from "../../api/http";
import { CloseIcon, LinkIcon } from "../../components/icons";
import { tasksToCsv, tasksToMarkdownTable } from "../../lib/taskExport";
import { isSavedView, shareTaskPath, type TaskView } from "../../lib/taskView";
import { DEFAULT_TASK_ROWS, taskBlockMarkdown } from "../../lib/wikiTaskBlock";
import type { PipelineStageInfo, Project, SavedView, Task, User } from "../../types";

interface Props {
  project: Project;
  view: TaskView;
  savedViews: SavedView[];
  visible: Task[];
  stages: PipelineStageInfo[];
  usersById: Map<string, User>;
  today: string;
}

export function TaskViewShare({ project, view, savedViews, visible, stages, usersById, today }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState("");
  const [fallback, setFallback] = useState("");
  const url = new URL(shareTaskPath(project.id, view, today), window.location.origin).href;
  const match = savedViews.find((saved) => saved.project_id === project.id && isSavedView(view, saved));
  const context = { projectKey: project.key, stages, usersById };
  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`${label} 복사 완료`);
      setFallback("");
    } catch {
      setMessage("자동으로 복사하지 못했습니다. 아래 내용을 직접 복사하세요.");
      setFallback(text);
    }
  };
  return (
    <>
      <button className="btn btn-sm" type="button" aria-haspopup="dialog" onClick={() => {
        setMessage("");
        setFallback("");
        modal.current?.showModal();
      }}>공유 · 내보내기</button>
      <dialog className="task-view-share" ref={modal} aria-labelledby="task-share-heading">
        <header>
          <h3 id="task-share-heading">일감 보기 공유</h3>
          <button type="button" className="icon-btn" onClick={() => modal.current?.close()} aria-label="공유 창 닫기"><CloseIcon size={16} /></button>
        </header>
        <p>프로젝트 멤버에게 현재 보기와 필터를 전달합니다. 내 일감과 구독은 링크를 여는 사람을 기준으로 합니다.</p>
        <div className="task-share-url">
          <input aria-label="일감 보기 주소" value={url} readOnly onFocus={(e) => e.target.select()} />
          <button type="button" className="btn btn-sm btn-primary" onClick={() => copy(url, "보기 링크")}><LinkIcon size={13} /> 링크 복사</button>
        </div>
        {match && <div className="task-share-saved">
          <span>{match.name}</span>
          <button className="btn btn-sm" type="button" title="위키의 원문 MD 편집기에 붙여넣으세요."
            onClick={() => copy(taskBlockMarkdown({ view: match.id, limit: DEFAULT_TASK_ROWS }), "위키 목록 코드")}>위키 목록 코드 복사</button>
        </div>}
        <footer>
          <strong>현재 결과 {visible.length}건</strong>
          <button type="button" className="btn btn-sm" disabled={!visible.length}
            onClick={() => copy(tasksToMarkdownTable(visible, context), "Markdown 표")}>Markdown 표 복사</button>
          <button type="button" className="btn btn-sm" disabled={!visible.length} onClick={() => {
            const csv = tasksToCsv(visible, context);
            saveBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${project.key}-tasks-${today}.csv`);
            setMessage("CSV 다운로드를 시작했습니다.");
            setFallback("");
          }}>CSV 다운로드</button>
        </footer>
        {message && <div className="task-share-message" role="status">{message}</div>}
        {fallback && <textarea rows={4} readOnly value={fallback} aria-label="직접 복사할 내용" onFocus={(e) => e.target.select()} />}
      </dialog>
    </>
  );
}
