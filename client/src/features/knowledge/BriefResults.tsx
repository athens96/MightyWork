import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../api/http";
import { briefApi, type BriefEvidence, type BriefQuery, type BriefSource, type KnowledgeBrief, type SummaryItem } from "../../api/knowledgeBrief";
import { BoardIcon, DocIcon, LinkIcon, SparklesIcon } from "../../components/icons";
import { connectionLabel, copyContext, evidenceRows, needsReview, passageLabel, sectionOrder, selectedEvidence, sourceKind, sourceStatus, summaryLabel } from "../../lib/knowledgeBrief";
import { can } from "../../lib/permissions";
import { timeAgo } from "../../lib/time";
import { useCurrentProject } from "../projects/ProjectLayout";
import { BriefDraftDialog } from "./BriefDraftDialog";

function Citation({ source }: { source: BriefSource }) {
  return (
    <Link className="brief-ref" to={source.link} target="_blank" rel="noopener noreferrer"
      title={source.title} aria-label={`${source.ref} ${source.title} 원문 새 탭에서 열기`}>
      {source.ref}
    </Link>
  );
}

function Excerpts({ evidence }: { evidence: BriefEvidence }) {
  const byRef = new Map(evidence.sources.map((s) => [s.ref, s]));
  const sections = sectionOrder.map((kind) => ({ kind, group: evidenceRows(evidence, kind) })).filter(({ group }) => group.length);
  return (
    <>
      {sections.map(({ kind, group }) => {
        return (
          <section className={`brief-group brief-${kind}`} key={kind}>
            <h4>{passageLabel[kind]} <span>{group.length}</span></h4>
            <ul>
              {group.map(({ text, refs, updated_at }, i) => (
                <li key={`${refs.join("-")}-${i}`}>
                  <span className="brief-citations">{refs.map((ref) => <Citation key={ref} source={byRef.get(ref)!} />)}</span>
                  <span>
                    {text}
                    {updated_at && <small> · {timeAgo(updated_at)}</small>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {evidence.connections.length > 0 && (
        <section className="brief-group">
          <h4>연결 관계 <span>{evidence.connections.length}</span></h4>
          <div className="brief-edges">
            {evidence.connections.map((c) => (
              <span key={`${c.source}-${c.kind}-${c.target}`}>
                <Citation source={byRef.get(c.source)!} />{connectionLabel[c.kind] ?? c.kind} →<Citation source={byRef.get(c.target)!} />
              </span>
            ))}
          </div>
        </section>
      )}
      {sections.length === 0 && <p className="muted">선택한 자료에 발췌할 본문이나 댓글이 없습니다.</p>}
    </>
  );
}

interface Props {
  brief: KnowledgeBrief;
  query: BriefQuery;
  excluded: Set<string>;
  onExclude: (ids: Set<string>) => void;
  onMore: () => void;
}

export function BriefResults({ brief, query, excluded, onExclude, onMore }: Props) {
  const project = useCurrentProject();
  const refs = new Set(brief.sources.filter((s) => !excluded.has(s.id)).map((s) => s.ref));
  const [summary, setSummary] = useState<SummaryItem[]>([]);
  const [dialog, setDialog] = useState<"wiki" | "task" | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const evidence = selectedEvidence(brief, refs);
  if (!query.question && !refs.has(brief.sources[0].ref)) evidence.question = "선택한 자료의 핵심 내용과 남은 일";
  const all = refs.size === brief.sources.length;
  const empty = !refs.size;

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const changeSelection = (next: Set<string>) => {
    pending.current?.abort();
    pending.current = null;
    const ids = new Set(excluded);
    for (const source of brief.sources) {
      if (next.has(source.ref)) ids.delete(source.id);
      else ids.add(source.id);
    }
    onExclude(ids);
    setSummary([]);
    setBusy(false);
    setError("");
    setCopyState("idle");
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyContext(evidence, window.location.origin));
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  };

  const summarize = async () => {
    if (busy || empty || !brief.model) return;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    pending.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 50_000);
    try {
      const result = await briefApi.summarize(project.id, query, brief.revision, [...refs], controller.signal);
      if (pending.current === controller) setSummary(result.items);
    } catch (err) {
      if (pending.current === controller) {
        setSummary([]);
        setError(err instanceof ApiError && typeof err.detail === "string" ? err.detail : "요약에 실패했습니다. 선택한 근거는 아래에서 확인할 수 있습니다.");
      }
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <div className="brief-grid">
      <aside className="card brief-sources" aria-label="근거 선택">
        <header>
          <h3>근거 자료 <span aria-live="polite">{refs.size} / {brief.sources.length}</span></h3>
          <button className="btn btn-ghost btn-sm" onClick={() => changeSelection(new Set(all ? [] : brief.sources.map((s) => s.ref)))}>
            {all ? "전체 해제" : "전체 선택"}
          </button>
        </header>
        {brief.sources.map((s) => (
          <div key={s.ref} className={`brief-source${refs.has(s.ref) ? " checked" : ""}`}>
            <label>
              <input type="checkbox" checked={refs.has(s.ref)} aria-label={`${s.ref} ${s.title} 포함`}
                onChange={(event) => {
                  const next = new Set(refs);
                  if (event.target.checked) next.add(s.ref);
                  else next.delete(s.ref);
                  changeSelection(next);
                }} />
              <span>
                <span className="brief-source-type">
                  <b>{s.ref}</b> {s.key || sourceKind[s.kind]}
                  {s.reason !== "match" && <small>{s.reason === "focus" ? "기준" : "연결됨"}</small>}
                </span>
                <strong>{s.title}</strong>
                <span className="brief-source-meta">
                  {sourceStatus(s) && <span className={needsReview(s) ? "needs-review" : undefined}>{sourceStatus(s)}</span>}
                  <time dateTime={s.updated_at} title={new Date(s.updated_at).toLocaleString("ko-KR")}>{timeAgo(s.updated_at)}</time>
                </span>
              </span>
            </label>
            <Link to={s.link} target="_blank" rel="noopener noreferrer" className="icon-btn" title="원문 새 탭에서 열기" aria-label={`${s.title} 원문 열기`}><LinkIcon size={13} /></Link>
          </div>
        ))}
        {brief.truncated && ((query.limit ?? 8) < 12
          ? <button className="btn btn-ghost" onClick={onMore}>근거 더 보기</button>
          : <p className="muted">관련도 순으로 12개까지 표시합니다. 더 구체적인 검색어를 입력해 보세요.</p>)}
      </aside>

      <article className="card brief-reading">
        <header>
          <div>
            <h3>{brief.question}</h3>
            {brief.terms.length > 0 && <details className="brief-terms">
              <summary>검색어 {brief.terms.length}개</summary>
              <p>{brief.terms.join(" · ")}</p>
            </details>}
          </div>
          <div className="brief-tools">
            <button className="btn" onClick={copy} disabled={empty}>{copyState === "copied" ? "복사됨" : "AI용 복사"}</button>
            {can(project, "create") && <>
              <button className="btn" disabled={empty || busy} onClick={() => setDialog("wiki")}><DocIcon size={13} />위키 초안</button>
              <button className="btn" disabled={empty || busy} onClick={() => setDialog("task")}><BoardIcon size={13} />후속 일감</button>
            </>}
          </div>
        </header>
        {copyState === "manual" && (
          <label className="brief-manual">자동 복사가 차단되었습니다. 아래 내용을 직접 복사해 주세요.
            <textarea readOnly autoFocus rows={5} onFocus={(e) => e.currentTarget.select()} value={copyContext(evidence, window.location.origin)} />
          </label>
        )}
        {empty ? <p className="empty">브리핑에 포함할 근거를 선택해 주세요.</p> : <>
          {brief.model ? (
            <div className="brief-ai">
              <span>질문과 선택한 근거 {refs.size}개를 <strong>{brief.model.name}</strong> ({brief.model.host})에 보냅니다.</span>
              <button className="btn btn-primary" disabled={busy} onClick={summarize}>
                <SparklesIcon size={13} />{busy ? "요약 중…" : summary.length ? "다시 요약" : "AI로 요약"}
              </button>
            </div>
          ) : (
            <details className="brief-model-help">
              <summary>외부 전송 없이 원문을 정리했습니다. AI와 함께 쓰는 방법</summary>
              <p>‘AI용 복사’로 질문과 선택한 근거를 복사하거나, 연결된 앱에서 <code>get_knowledge_brief</code>를 호출할 수 있습니다. 이 화면의 AI 요약은 서버에 모델을 설정하면 사용할 수 있습니다.</p>
            </details>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          {summary.length > 0 && (
            <section className="brief-group brief-summary" aria-live="polite">
              <h4><SparklesIcon />AI 요약 <span>원문과 대조해 주세요</span></h4>
              <ul>
                {summary.map((item, i) => (
                  <li key={i}>
                    <Citation source={evidence.sources.find((s) => s.ref === item.source)!} />
                    <span>
                      <b>{summaryLabel[item.kind]}</b> {item.text}
                      <q>{item.quote}</q>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Excerpts evidence={evidence} />
        </>}
      </article>
      {dialog && <BriefDraftDialog kind={dialog} evidence={evidence} summary={summary} onClose={() => setDialog(null)} />}
    </div>
  );
}
