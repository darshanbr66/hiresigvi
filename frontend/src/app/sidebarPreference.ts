/** The recruiter/admin sidebar's collapsed-rail preference, kept across
 * visits. Read by the shell and by the session-restore skeleton, so the
 * skeleton's rail already has the width the real sidebar will have. */
export const SIDEBAR_COLLAPSED_KEY = "ai-recruitment-sidebar-collapsed";

export function readStoredCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}
