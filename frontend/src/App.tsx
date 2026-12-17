import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { getToken } from "./api";
import Layout from "./components/Layout";
import LoginPage from "./pages/LoginPage";
import AuthCallbackPage from "./pages/AuthCallbackPage";
import DashboardPage from "./pages/DashboardPage";
import CapturePage from "./pages/CapturePage";
import SearchPage from "./pages/SearchPage";
import TasksPage from "./pages/TasksPage";
import TicketsPage from "./pages/TicketsPage";
import PrsPage from "./pages/PrsPage";
import MindMapPage from "./pages/MindMapPage";
import SignalsPage from "./pages/SignalsPage";
import DeploymentsPage from "./pages/DeploymentsPage";
import AgentQueuePage from "./pages/AgentQueuePage";
import ProjectsPage from "./pages/ProjectsPage";

function RequireAuth({ children }: { children: React.ReactNode }) {
  return getToken() ? <Layout>{children}</Layout> : <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/" element={<RequireAuth><DashboardPage /></RequireAuth>} />
        <Route path="/capture" element={<RequireAuth><CapturePage /></RequireAuth>} />
        <Route path="/search" element={<RequireAuth><SearchPage /></RequireAuth>} />
        <Route path="/tasks" element={<RequireAuth><TasksPage /></RequireAuth>} />
        <Route path="/tickets" element={<RequireAuth><TicketsPage /></RequireAuth>} />
        <Route path="/prs" element={<RequireAuth><PrsPage /></RequireAuth>} />
        <Route path="/signals" element={<RequireAuth><SignalsPage /></RequireAuth>} />
        <Route path="/deployments" element={<RequireAuth><DeploymentsPage /></RequireAuth>} />
        <Route path="/agent-queue" element={<RequireAuth><AgentQueuePage /></RequireAuth>} />
        <Route path="/projects" element={<RequireAuth><ProjectsPage /></RequireAuth>} />
        <Route path="/mind-map" element={<RequireAuth><MindMapPage /></RequireAuth>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
