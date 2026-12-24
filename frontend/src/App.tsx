import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { AppRoutes } from "./app/routes";
import { AuthProvider } from "./features/auth/AuthContext";
import { AppErrorBoundary } from "./features/errors/ErrorBoundary";
import { ThemeProvider } from "./features/theme/ThemeContext";
import { queryClient } from "./lib/queryClient";
import { ConnectionBanner } from "./shared/components/ConnectionBanner";
import { ToastProvider } from "./shared/components/ToastContext";

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <BrowserRouter>
            {/* Nothing that fails to render leaves a blank page
                (features/errors/ErrorBoundary.tsx). */}
            <AppErrorBoundary>
              <AuthProvider>
                <AppRoutes />
              </AuthProvider>
            </AppErrorBoundary>
            {/* One outage notice for every surface (lib/connectivity.ts),
                outside the boundary so it stays even if a page fails. */}
            <ConnectionBanner />
          </BrowserRouter>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
