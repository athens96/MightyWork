/** 시간(hours)을 한국어 가독성 단위로 변환 (예: 0.5 → "30분", 6.4 → "6.4시간", 36 → "1.5일") */
export function formatDurationHours(hours: number | null | undefined): string {
  if (hours == null || Number.isNaN(hours)) return "—";
  if (hours < 1) {
    const mins = Math.max(1, Math.round(hours * 60));
    return `${mins}분`;
  }
  if (hours < 24) {
    return `${Math.round(hours * 10) / 10}시간`;
  }
  const days = Math.round((hours / 24) * 10) / 10;
  return `${days}일`;
}
