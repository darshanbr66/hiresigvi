import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { ApiError } from "../../lib/apiClient";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastContext";

export interface DeletableItem {
  id: string;
  title: string;
}

/**
 * Permanent deletion behind an explicit confirmation. `requestDelete(item)`
 * opens the confirmation dialog (render `dialog`); nothing is sent until the
 * user confirms. On success a toast is shown and `onDeleted` runs (refresh a
 * list, leave a detail page). A refusal from the server — which decides
 * whether the item may be deleted and says why not — is returned as `error`
 * for the page to show.
 */
export function useConfirmedDelete<T extends DeletableItem>({
  noun,
  remove,
  onDeleted,
}: {
  /** Lower-case, e.g. "program". */
  noun: string;
  remove: (id: string) => Promise<unknown>;
  onDeleted: (item: T) => void;
}): {
  requestDelete: (item: T) => void;
  dialog: ReactNode;
  error: string | null;
  clearError: () => void;
} {
  const { showToast } = useToast();
  const [target, setTarget] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const capitalized = noun.charAt(0).toUpperCase() + noun.slice(1);

  const mutation = useMutation({
    mutationFn: (item: T) => remove(item.id),
    onSuccess: (_, item) => {
      setTarget(null);
      setError(null);
      showToast(`${capitalized} "${item.title}" was deleted.`, "success");
      onDeleted(item);
    },
    onError: (err) => {
      setTarget(null);
      setError(err instanceof ApiError ? err.message : "Unable to reach the server.");
    },
  });

  const dialog = target ? (
    <ConfirmDialog
      title={`Delete "${target.title}"?`}
      message={`Are you sure you want to delete this ${noun}? This action cannot be undone.`}
      confirmLabel={`Delete ${noun}`}
      isConfirming={mutation.isPending}
      onConfirm={() => mutation.mutate(target)}
      onCancel={() => {
        if (!mutation.isPending) setTarget(null);
      }}
    />
  ) : null;

  return {
    requestDelete: (item) => {
      setError(null);
      setTarget(item);
    },
    dialog,
    error,
    clearError: () => setError(null),
  };
}
