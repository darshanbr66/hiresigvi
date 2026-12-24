import { useSyncExternalStore } from "react";
import { getConnectivity, subscribeConnectivity, type ConnectivityState } from "../../lib/connectivity";

/** The app-wide connectivity state (lib/connectivity.ts), re-rendering on change. */
export function useConnectivity(): ConnectivityState {
  return useSyncExternalStore(subscribeConnectivity, getConnectivity, getConnectivity);
}
