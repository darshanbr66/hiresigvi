import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Alert, type AlertVariant } from "./Alert";

const VARIANTS: { variant: AlertVariant; role: "alert" | "status"; icon: string }[] = [
  { variant: "error", role: "alert", icon: "status-error" },
  { variant: "warning", role: "status", icon: "status-warning" },
  { variant: "info", role: "status", icon: "status-info" },
  { variant: "success", role: "status", icon: "status-success" },
];

describe("Alert", () => {
  it.each(VARIANTS)("renders the $variant variant with its class, icon and role", ({ variant, role, icon }) => {
    render(<Alert variant={variant}>Message for {variant}</Alert>);

    const alert = screen.getByRole(role);
    expect(alert).toHaveClass("alert", `alert-${variant}`);
    expect(alert).toHaveTextContent(`Message for ${variant}`);
    const glyph = alert.querySelector(`[data-icon="${icon}"]`);
    expect(glyph).not.toBeNull();
    // Decorative: the text carries the meaning.
    expect(glyph).toHaveAttribute("aria-hidden", "true");
  });

  it("is an error by default — the existing call sites", () => {
    render(<Alert>Could not save.</Alert>);
    expect(screen.getByRole("alert")).toHaveClass("alert-error");
  });

  it("interrupts a screen reader only for errors", () => {
    render(
      <>
        <Alert variant="warning">Careful</Alert>
        <Alert variant="info">For your information</Alert>
        <Alert variant="success">Done</Alert>
      </>,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(3);
  });

  it("shows an optional title above the message", () => {
    render(
      <Alert variant="warning" title="This can't be undone">
        The account is removed for good.
      </Alert>,
    );
    expect(screen.getByText("This can't be undone")).toHaveClass("alert-title");
    expect(screen.getByText("The account is removed for good.")).toBeInTheDocument();
  });

  it("renders without a title or message body when neither is given", () => {
    const { container } = render(<Alert variant="info" title="Heads up" />);
    expect(container.querySelector(".alert-message")).toBeNull();
  });

  it("offers a Retry action that can be relabelled and disabled", () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <Alert onRetry={onRetry}>Could not load jobs.</Alert>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <Alert onRetry={onRetry} retryLabel="Retry (0:30)" retryDisabled>
        Could not load jobs.
      </Alert>,
    );
    expect(screen.getByRole("button", { name: "Retry (0:30)" })).toBeDisabled();
  });

  it("renders a custom action", () => {
    render(<Alert variant="info" action={<a href="/jobs">Create a job</a>}>No open roles.</Alert>);
    expect(screen.getByRole("link", { name: "Create a job" })).toBeInTheDocument();
  });
});
