import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { RequireAuth } from "./auth/RequireAuth";
import { Layout } from "./components/Layout";
import { VersionUpdatePrompt } from "./components/VersionUpdatePrompt";
import { LoginPage } from "./pages/LoginPage";
import { ConsentPage } from "./features/oauth/ConsentPage";
import { ConnectedAppsPage } from "./features/oauth/ConnectedAppsPage";
import { NotificationsPage } from "./features/notifications/NotificationsPage";
import { ProjectsProvider } from "./features/projects/ProjectsContext";
import { ProjectListPage } from "./features/projects/ProjectListPage";
import { ProjectLayout } from "./features/projects/ProjectLayout";
import { MembersPage } from "./features/projects/MembersPage";
import { SearchPage } from "./features/projects/SearchPage";
import { TrashPage } from "./features/projects/TrashPage";
import { TriagePage } from "./features/tasks/TriagePage";
import { MyTasksPage } from "./features/tasks/MyTasksPage";
import { CyclesPage } from "./features/planning/CyclesPage";

// 보드·달력, 위키 편집기와 지식 그래프는 해당 화면을 열 때 불러온다.
const TaskBoardPage = lazy(() => import("./features/tasks/TaskBoardPage").then((m) => ({ default: m.TaskBoardPage })));
const TaskDetailRoute = lazy(() => import("./features/tasks/TaskBoardPage").then((m) => ({ default: m.TaskDetailRoute })));
const WikiPage = lazy(() => import("./features/wiki/WikiPage").then((m) => ({ default: m.WikiPage })));
const KnowledgePage = lazy(() => import("./features/knowledge/KnowledgePage").then((m) => ({ default: m.KnowledgePage })));
const PublicWikiPage = lazy(() => import("./pages/PublicWikiPage").then((m) => ({ default: m.PublicWikiPage })));
const publicWikiElement = (
  <Suspense fallback={<p className="muted" style={{ padding: 24 }}>불러오는 중…</p>}>
    <PublicWikiPage />
  </Suspense>
);
const wikiElement = (
  <Suspense fallback={<p className="muted">불러오는 중…</p>}>
    <WikiPage />
  </Suspense>
);
const knowledgeElement = (
  <Suspense fallback={<p className="muted">불러오는 중…</p>}>
    <KnowledgePage />
  </Suspense>
);

export default function App() {
  return (
    <>
      <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/share/wiki/:token" element={publicWikiElement} />
      <Route element={<RequireAuth />}>
        {/* OAuth 동의 화면 — 사이드바 없이 단독 (로그인 필요) */}
        <Route path="/oauth/consent" element={<ConsentPage />} />
        <Route
          element={
            <ProjectsProvider>
              <Layout />
            </ProjectsProvider>
          }
        >
          <Route index element={<Navigate to="/projects" replace />} />
          <Route path="/projects" element={<ProjectListPage />} />
          <Route path="/my-tasks" element={<MyTasksPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/settings/apps" element={<ConnectedAppsPage />} />
          <Route path="/projects/:projectId" element={<ProjectLayout />}>
            <Route index element={<Navigate to="tasks" replace />} />
            <Route path="tasks" element={<Suspense fallback={<p className="muted">일감 불러오는 중…</p>}><TaskBoardPage /></Suspense>}>
              <Route path=":taskId" element={<Suspense fallback={null}><TaskDetailRoute /></Suspense>} />
            </Route>
            <Route path="triage" element={<TriagePage />} />
            <Route path="cycles" element={<CyclesPage />} />
            <Route path="wiki" element={wikiElement} />
            <Route path="knowledge" element={knowledgeElement} />
            <Route path="members" element={<MembersPage />} />
            <Route path="trash" element={<TrashPage />} />
            <Route path="search" element={<SearchPage />} />
            <Route path="wiki/:pageId" element={wikiElement} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <VersionUpdatePrompt />
    </>
  );
}
