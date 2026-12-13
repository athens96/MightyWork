import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError } from "../../api/http";
import { briefApi, type BriefQuery, type KnowledgeBrief } from "../../api/knowledgeBrief";
import { CloseIcon, SearchIcon, SparklesIcon } from "../../components/icons";
import { briefParams, type BriefScope } from "../../lib/knowledgeBrief";
import { useCurrentProject } from "../projects/ProjectLayout";
import { BriefStart } from "./BriefStart";
import { BriefResults } from "./BriefResults";
import "./knowledgeBrief.css";

export function KnowledgeBriefPanel() {
  const project = useCurrentProject();
  const [params, setParams] = useSearchParams();
  const focus = params.get("focus") || undefined;
  const [question, setQuestion] = useState(params.get("q") ?? "");
  const [scope, setScope] = useState<BriefScope>(() => ({
    comments: params.get("comments") !== "0",
    linked: params.get("linked") !== "0",
  }));
  const { comments, linked } = scope;
  const [query, setQuery] = useState<BriefQuery | null>(() =>
    question.trim() || focus ? { question: question.trim(), focus, include_comments: comments, include_linked: linked } : null,
  );
  const [brief, setBrief] = useState<KnowledgeBrief | null>(null);
  const [error, setError] = useState("");
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const loading = !!query && !brief && !error;

  useEffect(() => {
    if (!query) return;
    let active = true;
    briefApi.find(project.id, query).then((result) => {
      if (active) setBrief(result);
    }, (err) => {
      if (!active) return;
      setError(err instanceof ApiError && typeof err.detail === "string" ? err.detail : "근거를 찾지 못했습니다. 잠시 후 다시 시도해 주세요.");
    });
    return () => { active = false; };
  }, [project.id, query]);

  const changeScope = (name: keyof BriefScope, checked: boolean) => {
    // 라우터가 URL을 반영하기 전에 다음 옵션을 바꿔도 이전 선택을 보존한다.
    const next = { ...scope, [name]: checked };
    setScope(next);
    setParams(briefParams(next, focus, query?.question), { replace: true });
    if (query) {
      setBrief(null);
      setError("");
      setQuery({ ...query, include_comments: next.comments, include_linked: next.linked });
    }
  };

  const find = (event: FormEvent) => {
    event.preventDefault();
    if (loading || (!question.trim() && !focus)) return;
    const next = briefParams(scope, focus, question);
    if (next.get("q") !== params.get("q") || next.get("focus") !== params.get("focus")) {
      setParams(next);
      return;
    }
    setBrief(null);
    setError("");
    setQuery({ question: question.trim(), focus, include_comments: comments, include_linked: linked, limit: query?.limit });
  };

  const anchor = focus ? brief?.sources[0] : undefined;
  const reset = () => setParams(briefParams(scope));
  return (
    <div className="kb-brief">
      <form className="card brief-find" onSubmit={find}>
        <div className="brief-find-heading">
          <SparklesIcon size={18} />
          <h2>{anchor ? `${anchor.key ? anchor.key + " · " : ""}${anchor.title}` : "일감과 위키에서 근거 찾기"}</h2>
          {query && <button type="button" className="btn btn-sm btn-ghost" onClick={reset}><CloseIcon size={11} />새 검색</button>}
        </div>
        {!query && <p>질문을 입력하거나 아래 자료를 선택하세요. 결정 기록과 남은 일을 출처별로 정리합니다.</p>}
        <div className="brief-search">
          <input type="search" maxLength={500} value={question} disabled={loading} aria-label="지식 브리핑 질문"
            placeholder={focus ? "이 자료에 질문하기" : `질문 또는 ${project.key}-12`}
            onChange={(e) => setQuestion(e.target.value)} />
          <button type="submit" className="btn btn-primary" disabled={loading || (!question.trim() && !focus)}>
            <SearchIcon /> {loading ? "찾는 중…" : "근거 찾기"}
          </button>
        </div>
        <div className="brief-options">
          <label><input type="checkbox" checked={comments} onChange={(e) => changeScope("comments", e.target.checked)} />댓글 포함</label>
          <label><input type="checkbox" checked={linked} onChange={(e) => changeScope("linked", e.target.checked)} />연결 자료 포함</label>
          <span>{focus ? "선택한 자료 기준" : "현재 프로젝트에서만 검색"}</span>
        </div>
      </form>
      {!query && <BriefStart comments={comments} linked={linked} />}
      {loading && <p role="status" className="card empty">관련 일감과 위키를 찾고 있습니다…</p>}
      {error && <p className="card empty error" role="alert">{error}</p>}
      {brief && query && (brief.sources.length === 0 ? (
        <div className="card empty" role="status">
          <strong>‘{brief.question}’에 대한 근거가 없습니다.</strong>
          <p>일감 키나 위키 제목, 프로젝트 용어로 다시 검색해 보세요.</p>
        </div>
      ) : <BriefResults brief={brief} query={query} excluded={excluded} onExclude={setExcluded} onMore={() => {
          setBrief(null);
          setQuery({ ...query, limit: 12 });
        }} />)}
    </div>
  );
}
