import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export type LightboxMedia =
  | { kind: "image"; src: string; alt?: string; title?: string }
  | { kind: "svg"; html: string; title?: string };

/** 이미지 및 Mermaid 다이어그램 풀스크린 라이트박스 확대 모달 */
export function MediaLightbox({ media, onClose }: { media: LightboxMedia | null; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    setZoomed(false);
  }, [media]);

  useEffect(() => {
    if (!media) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [media, onClose]);

  if (!media) return null;

  const caption = media.kind === "image" ? media.title || media.alt || "" : media.title || "Mermaid 다이어그램";

  return createPortal(
    <div
      className="media-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={caption || "미디어 확대 보기"}
      onClick={onClose}
    >
      <div className="media-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="media-lightbox-caption">{caption}</span>
        <div className="media-lightbox-actions">
          <button type="button" className="btn btn-sm" onClick={() => setZoomed((z) => !z)}>
            {zoomed ? "화면 맞춤" : "확대"}
          </button>
          {media.kind === "image" && (
            <a href={media.src} target="_blank" rel="noopener noreferrer" className="btn btn-sm">
              새 탭
            </a>
          )}
          <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
            닫기 (Esc)
          </button>
        </div>
      </div>
      <div
        className={`media-lightbox-stage ${zoomed ? "is-zoomed" : ""}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {media.kind === "image" ? (
          <img
            src={media.src}
            alt={media.alt ?? ""}
            className={`media-lightbox-img ${zoomed ? "is-zoomed" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              setZoomed((z) => !z);
            }}
          />
        ) : (
          <div
            className={`media-lightbox-svg ${zoomed ? "is-zoomed" : ""}`}
            onClick={(e) => e.stopPropagation()}
            dangerouslySetInnerHTML={{ __html: media.html }}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
