import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';

import { SkinProvider } from '@/shared/context/SkinProvider';
import { ThemeProvider } from '@/shared/context/ThemeProvider';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import { AuthProvider, ProtectedRoute } from '@/modules/auth';
import { TaskMasterProvider,TasksSettingsProvider } from '@/modules/task-master';
import { WebSocketProvider } from '@/shared/context/WebSocketProvider';
import { PluginsProvider } from '@/modules/plugins';
import { ProjectWorkspaceRoute } from '@/modules/project-workspace';
import { i18n } from '@/modules/i18n';
import { detectRouterBasename } from '@/routerBasename';

/** Rendered by main.tsx; mounts the shared providers, the auth gate and the project workspace routes. */
export default function App() {
  const routerBasename = detectRouterBasename();

  return (
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <SkinProvider>
        <UiPreferencesProvider>
        <AuthProvider>
          <WebSocketProvider>
            <PluginsProvider>
              <TasksSettingsProvider>
                <TaskMasterProvider>
                <ProtectedRoute>
                  <Router basename={routerBasename}>
                    <Routes>
                      <Route path="/" element={<ProjectWorkspaceRoute />} />
                      <Route path="/session/:sessionId" element={<ProjectWorkspaceRoute />} />
                    </Routes>
                  </Router>
                </ProtectedRoute>
                </TaskMasterProvider>
              </TasksSettingsProvider>
            </PluginsProvider>
          </WebSocketProvider>
        </AuthProvider>
        </UiPreferencesProvider>
        </SkinProvider>
      </ThemeProvider>
    </I18nextProvider>
  );
}
