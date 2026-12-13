import { createContext, type ReactNode } from "react";

/** 내부 위키 화면에서만 제공한다. 공개 문서와 일감에서는 프로젝트를 조회하지 않는다. */
export const TaskBlockRenderer = createContext<((raw: string) => ReactNode) | null>(null);
