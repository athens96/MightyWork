import type {
  AutomationAction,
  AutomationRule,
  AutomationTrigger,
  RecurringFrequency,
  RecurringTaskRule,
} from "../types";

export const WEEKDAY_LABELS = ["월", "화", "수", "목", "금", "토", "일"] as const;

export const STAGE_LABELS: Record<string, string> = {
  backlog: "백로그",
  todo: "할 일",
  in_progress: "진행 중",
  review: "코드 리뷰",
  qa: "QA",
  done: "완료",
};

export const PRIORITY_LABELS: Record<string, string> = {
  low: "낮음",
  medium: "보통",
  high: "높음",
  urgent: "긴급",
};

export const FREQUENCY_LABELS: Record<RecurringFrequency, string> = {
  daily: "매일",
  weekly: "매주",
  monthly: "매월",
};

export const TRIGGER_LABELS: Record<AutomationTrigger, string> = {
  all_subtasks_done: "하위 일감이 모두 완료되면 (상위 일감 대상)",
  task_created_urgent: "긴급(urgent) 일감이 생성되면",
  task_stage_changed: "일감이 특정 단계로 이동하면",
  task_tag_added: "일감에 특정 레이블이 추가되면",
};

export const ACTION_LABELS: Record<AutomationAction, string> = {
  move_stage: "단계를 변경",
  assign_user: "작업자 자동 배정",
  add_tag: "레이블 자동 추가",
  set_priority: "우선순위 변경",
};

export function formatRecurringSchedule(rule: Pick<RecurringTaskRule, "frequency" | "interval" | "day_of_week" | "day_of_month">): string {
  const step = Math.max(1, rule.interval || 1);
  if (rule.frequency === "daily") {
    return step === 1 ? "매일" : `${step}일마다`;
  }
  if (rule.frequency === "weekly") {
    const dow = rule.day_of_week !== null && rule.day_of_week >= 0 && rule.day_of_week <= 6 ? ` ${WEEKDAY_LABELS[rule.day_of_week]}요일` : "";
    return `${step === 1 ? "매주" : `${step}주마다`}${dow}`;
  }
  const dom = rule.day_of_month ? ` ${rule.day_of_month}일` : "";
  return `${step === 1 ? "매월" : `${step}개월마다`}${dom}`;
}

export function formatAutomationSummary(
  rule: Pick<AutomationRule, "trigger" | "trigger_value" | "action" | "action_value">,
  userNameById: Map<string, string>,
): string {
  const when = (() => {
    switch (rule.trigger) {
      case "all_subtasks_done":
        return "하위 일감 전원 완료 시";
      case "task_created_urgent":
        return "긴급 일감 생성 시";
      case "task_stage_changed":
        return rule.trigger_value
          ? `단계가 '${STAGE_LABELS[rule.trigger_value] ?? rule.trigger_value}'(으)로 이동 시`
          : "단계 이동 시";
      case "task_tag_added":
        return `레이블 '#${rule.trigger_value || ""}' 추가 시`;
    }
  })();

  const then = (() => {
    switch (rule.action) {
      case "move_stage":
        return `단계 → ${STAGE_LABELS[rule.action_value] ?? rule.action_value}`;
      case "assign_user":
        return `담당자 → ${userNameById.get(rule.action_value) ?? rule.action_value}`;
      case "add_tag":
        return `레이블 '#${rule.action_value}' 추가`;
      case "set_priority":
        return `우선순위 → ${PRIORITY_LABELS[rule.action_value] ?? rule.action_value}`;
    }
  })();

  return `IF ${when} → THEN ${then}`;
}
