/** The backend's base URL: shared by the API client and the connectivity
 * probe (lib/connectivity.ts), which must not import each other's internals. */
export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";
