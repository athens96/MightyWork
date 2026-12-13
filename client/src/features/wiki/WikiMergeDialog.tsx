import { useEffect, useMemo, useRef, useState } from "react";
import type { PageStatus, PageType, User, WikiPageSummary } from "../../types";
import { planWikiMerge, resolveWikiMerge, type MergeChoice, type MergeConflict, type WikiDraft } from "../../lib/wikiMerge";
import { PAGE_STATUS_LABEL, PAGE_TYPE_LABEL } from "./pageProps";
import "./wikiMerge.css";

const labels = {
  title: "문서 제목", aliases: "별칭", parent_id: "상위 문서", owner_id: "담당자", status: "상태",
  page_type: "문서 유형", tags: "태그", content: "본문",
};

interface Props {
  base: WikiDraft | null;
  mine: WikiDraft;
  latest: WikiDraft;
  members: User[];
  pages: WikiPageSummary[];
  onApply: (merged: WikiDraft) => void;
  onClose: () => void;
}

export function WikiMergeDialog({ base, mine, latest, members, pages, onApply, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<Partial<Record<number, MergeChoice>>>({});
  const plan = useMemo(() => planWikiMerge(base, mine, latest), [base, mine, latest]);
  const merged = useMemo(() => resolveWikiMerge(plan, choices), [plan, choices]);
  const remaining = plan.conflicts.length - Object.keys(choices).length;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function describe(field: MergeConflict["field"], value: string[] | string | null) {
    if (Array.isArray(value)) {
      if (field === "content") return value.length ? value.join("\n") || "(빈 줄)" : "(삭제)";
      return value.join(", ") || "(없음)";
    }
    if (!value) return "(없음)";
    if (field === "owner_id") return members.find((m) => m.id === value)?.name ?? value;
    if (field === "parent_id") return pages.find((p) => p.id === value)?.title ?? value;
    if (field === "status") return PAGE_STATUS_LABEL[value as PageStatus] ?? value;
    if (field === "page_type") return PAGE_TYPE_LABEL[value as PageType] ?? value;
    return value;
  }

  return (
    <dialog ref={dialog} className="wiki-merge" aria-labelledby="wiki-merge-title" onCancel={onClose}>
      <header>
        <h2 id="wiki-merge-title">변경 내용 합치기</h2>
        <p>{!base ? "이전 초안에 기준 원고가 없어 다른 부분을 직접 선택해야 합니다."
          : plan.conflicts.length ? "다른 곳을 편집한 내용은 합쳤습니다. 겹치는 부분만 선택하세요."
          : "두 원고가 서로 다른 부분을 수정했습니다. 합친 내용을 확인하세요."}</p>
      </header>
      <div className="wiki-merge-body">
        {plan.conflicts.map((conflict, i) => (
          <fieldset className="wiki-merge-section" key={i}>
            <legend>{labels[conflict.field]}{conflict.field === "content" && base ? ` · 원본 ${conflict.line}행` : ""}</legend>
            {base && <details><summary>수정 전 보기</summary><pre>{describe(conflict.field, conflict.original)}</pre></details>}
            <div className="wiki-merge-options">
              {(["mine", "latest"] as const).map((side) => (
                <label key={side} className={choices[i] === side ? "is-chosen" : ""}>
                  <span>
                    <input type="radio" name={`pick-${i}`} checked={choices[i] === side}
                      onChange={() => setChoices((prev) => ({ ...prev, [i]: side }))} />
                    {side === "mine" ? "내 초안" : "최신 저장본"}
                  </span>
                  <pre>{describe(conflict.field, conflict[side])}</pre>
                </label>
              ))}
            </div>
            {conflict.field === "content" && !!conflict.mine.length && !!conflict.latest.length && (
              <label className="wiki-merge-both">
                <input type="radio" name={`pick-${i}`} checked={choices[i] === "both"}
                  onChange={() => setChoices((prev) => ({ ...prev, [i]: "both" }))} />
                둘 다 유지하기 · 내 초안 다음에 최신 저장본 추가
              </label>
            )}
          </fieldset>
        ))}
        {merged && (
          <section className="wiki-merge-result">
            <strong>합친 초안 미리보기</strong>
            <h3>{merged.title}</h3>
            <dl>
              {(Object.keys(labels) as (keyof WikiDraft)[]).filter((key) =>
                key !== "title" && key !== "content" && JSON.stringify(mine[key]) !== JSON.stringify(latest[key]),
              ).map((key) => (
                <div key={key}><dt>{labels[key]}</dt><dd>{describe(key, merged[key])}</dd></div>
              ))}
            </dl>
            <pre>{merged.content || "(빈 문서)"}</pre>
          </section>
        )}
      </div>
      <footer>
        <span role="status">{remaining ? `${remaining}곳을 더 선택하세요` : "초안에 적용한 뒤 따로 저장하세요."}</span>
        <button type="button" className="btn" onClick={onClose}>돌아가기</button>
        <button type="button" className="btn btn-primary" disabled={!merged} onClick={() => merged && onApply(merged)}>초안에 적용</button>
      </footer>
    </dialog>
  );
}
