import { useEffect, useId, useState } from "react";

let mermaidSeq = 0;

function readTheme(): "dark" | "default" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "default";
}

/**
 * ```mermaid 코드 블록 지연 로드 렌더러.
 * mermaid 패키지는 실제 다이어그램 블록이 화면에 등장할 때만 동적 import() 되어
 * 일반 페이지·메인 번들 크기에 영향을 주지 않는다.
 */
export default function MermaidBlock({ code, onExpand }: { code: string; onExpand?: (svgHtml: string) => void }) {
  const reactId = useId();
  const [theme, setTheme] = useState<"dark" | "default">(readTheme);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);

  // 라이트/다크 테마 전환 시 다이어그램 자동 재렌더
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(readTheme());
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg(null);
      setError(null);
      return;
    }

    setError(null);
    void import("mermaid")
      .then(async ({ default: mermaid }) => {
        if (!active) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme,
          fontFamily: "var(--font-body)",
        });
        const id = `mw-mmd-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}-${++mermaidSeq}`;
        const result = await mermaid.render(id, trimmed);
        if (!active) return;
        setSvg(result.svg);
      })
      .catch((err) => {
        if (!active) return;
        setSvg(null);
        setError(err instanceof Error ? err.message : "Mermaid 다이어그램 문법을 확인하세요.");
      });

    return () => {
      active = false;
    };
  }, [code, theme, reactId]);

  const copySource = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 클립보드 권한 거부 시 무시
    }
  };

  return (
    <div className="md-mermaid-card">
      <div className="md-mermaid-bar">
        <span className="md-mermaid-badge">Mermaid</span>
        <span className="spacer" />
        {svg && onExpand && (
          <button type="button" className="md-code-btn" onClick={() => onExpand(svg)} title="다이어그램 크게 보기">
            확대
          </button>
        )}
        <button type="button" className="md-code-btn" onClick={() => setShowCode((s) => !s)}>
          {showCode ? "다이어그램" : "코드"}
        </button>
        <button type="button" className="md-code-btn" onClick={copySource}>
          {copied ? "복사됨 ✓" : "복사"}
        </button>
      </div>

      {showCode || error ? (
        <div className="md-mermaid-fallback">
          {error && <div className="md-mermaid-error">다이어그램 렌더링 오류: {error}</div>}
          <pre>
            <code>{code}</code>
          </pre>
        </div>
      ) : svg ? (
        <div
          className="md-mermaid-canvas"
          role="button"
          tabIndex={0}
          title="클릭해 크게 보기"
          onClick={() => onExpand?.(svg)}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && onExpand) {
              e.preventDefault();
              onExpand(svg);
            }
          }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="md-mermaid-loading muted">다이어그램 그리는 중…</div>
      )}
    </div>
  );
}
