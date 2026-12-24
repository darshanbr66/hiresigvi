import type { ReactNode } from "react";
import { describeError } from "../../../lib/describeError";
import { Alert } from "../../../shared/components/Alert";
import { PendingPlaceholder } from "../../../shared/components/PendingPlaceholder";

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  return new Date(value).toLocaleString();
}

/** "2 minutes ago"-style, for "last run" columns. */
export function formatRelative(value: string | null | undefined, now: number = Date.now()): string {
  if (!value) return "never";
  const seconds = Math.round((now - new Date(value).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

/** Turns a `<input type="date">` value into an ISO bound for the API. */
export function dayBound(day: string, end = false): string | undefined {
  if (!day) return undefined;
  return new Date(`${day}T${end ? "23:59:59.999" : "00:00:00"}`).toISOString();
}

export type PillTone = "green" | "red" | "blue" | "grey" | "orange";

export function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return <span className={`cc-pill cc-pill-${tone}`}>{children}</span>;
}

/** Loading / error wrapper for one query's content. */
export function QueryState({
  isPending,
  error,
  label,
  children,
}: {
  isPending: boolean;
  error: unknown;
  label: string;
  children: ReactNode;
}) {
  if (isPending) {
    return (
      <PendingPlaceholder what={label}>
        <p role="status" className="muted">
          Loading {label}…
        </p>
      </PendingPlaceholder>
    );
  }
  if (error) return <Alert>{describeError(error, `Could not load ${label}.`)}</Alert>;
  return <>{children}</>;
}

export function PageHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <header className="cc-page-header">
      <div>
        <h1>{title}</h1>
        <p className="muted">{description}</p>
      </div>
      {actions && <div className="cc-page-actions">{actions}</div>}
    </header>
  );
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="cc-kv">
      {items.map(([key, value]) => (
        <div key={key} className="cc-kv-row">
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const PERMISSION_TONE: Record<string, PillTone> = {
  NONE: "grey",
  PENDING: "orange",
  GRANTED: "green",
  REVOKED: "red",
  USED: "blue",
};

export const PERMISSION_LABEL: Record<string, string> = {
  NONE: "No restriction",
  PENDING: "Awaiting permission",
  GRANTED: "Granted",
  REVOKED: "Revoked",
  USED: "Used",
};

export function humanize(code: string): string {
  return code
    .toLowerCase()
    .split("_")
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}
