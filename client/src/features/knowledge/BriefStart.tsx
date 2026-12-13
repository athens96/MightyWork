import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { briefApi, type InboxRow, type KnowledgeInbox } from "../../api/knowledgeBrief";
import { BoardIcon, ChevronIcon, DocIcon } from "../../components/icons";
import { briefPath, type BriefScope } from "../../lib/knowledgeBrief";
import { timeAgo } from "../../lib/time";
import { useCurrentProject } from "../projects/ProjectLayout";

const reasonLabel = {
  undocumented: "위키 미연결", draft: "초안", review: "검토 중", expired: "검증 만료",
  changed: "검증 후 수정", stale: "90일 이상 경과", recent: "위키",
};

export function BriefStart(scope: BriefScope) {
  const project = useCurrentProject();
  const [data, setData] = useState<KnowledgeInbox | null>(null);
  const [recent, setRecent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    let active = true;
    setFailed(false);
    briefApi.inbox(project.id, offset).then((result) => {
      if (!active) return;
      if (offset && offset >= Math.max(result.undocumented_count, result.review_count)) setOffset(0);
      else setData(result);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [project.id, offset]);

  if (failed) return <p className="card error empty" role="alert">추천 목록을 불러오지 못했습니다. 위에서 직접 검색할 수 있습니다.</p>;
  if (!data) return <p className="card empty" role="status">정리할 일감과 위키를 찾고 있습니다…</p>;
  const count = data.undocumented_count + data.review_count;
  const showRecent = !count || recent;
  const pages = Math.ceil(Math.max(data.undocumented_count, data.review_count) / 5);

  const list = (kind: "task" | "wiki", rows: InboxRow[], total: number) => {
    const task = kind === "task";
    const label = showRecent ? (task ? "최근 일감" : "최근 위키") : (task ? "위키가 연결되지 않은 완료 일감" : "검토할 위키");
    return (
      <section className="card">
        <h3>{task ? <BoardIcon /> : <DocIcon />}{label}{!showRecent && <span>{total}</span>}</h3>
        {rows.map((row) => (
          <Link className="brief-start-row" key={row.id} to={briefPath(project.id, kind, row.id, scope)} title={`${row.title} 브리핑 열기`}>
            <span className={`key-badge${task ? "" : " doc"}`}>{row.key ?? reasonLabel[row.reason]}</span>
            <span>{row.title}</span><small>{timeAgo(row.updated_at)}</small><ChevronIcon size={12} />
          </Link>
        ))}
        {!rows.length && <p className="muted">{showRecent
          ? <>아직 자료가 없습니다. <Link to={`/projects/${project.id}/${task ? "tasks" : "wiki"}`}>{task ? "보드" : "위키"} 열기 →</Link></>
          : total ? "이 페이지에 남은 항목이 없습니다." : "정리할 항목이 없습니다."}</p>}
      </section>
    );
  };

  return (
    <>
      {count > 0 && <div className="brief-start-options">
        <div className="segment">
          <button aria-pressed={!recent} onClick={() => setRecent(false)}>정리할 자료 {count}</button>
          <button aria-pressed={recent} onClick={() => setRecent(true)}>최근 자료</button>
        </div>
        {!recent && pages > 1 && <div>
          <button className="btn btn-sm btn-ghost" disabled={!offset} onClick={() => setOffset(offset - 5)}>이전</button>
          <span aria-live="polite">{offset / 5 + 1} / {pages}</span>
          <button className="btn btn-sm btn-ghost" disabled={offset / 5 + 1 >= pages} onClick={() => setOffset(offset + 5)}>다음</button>
        </div>}
      </div>}
      <div className="brief-start">
        {list("task", showRecent ? data.recent_tasks : data.undocumented, data.undocumented_count)}
        {list("wiki", showRecent ? data.recent_pages : data.review, data.review_count)}
      </div>
    </>
  );
}
