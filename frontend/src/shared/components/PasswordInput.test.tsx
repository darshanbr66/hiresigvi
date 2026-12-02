import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PasswordResetModal } from "../../features/auth/PasswordResetModal";
import { PasswordInput } from "./PasswordInput";

describe("PasswordInput", () => {
  it("is hidden by default and toggles between shown and hidden", () => {
    render(
      <label className="field">
        <span>New password</span>
        <PasswordInput value="Secret12345" onChange={() => {}} />
      </label>,
    );
    const input = screen.getByLabelText("New password");
    expect(input).toHaveAttribute("type", "password");

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(input).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide password" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(input).toHaveAttribute("type", "password");
  });

  it("disables the toggle with the input", () => {
    render(<PasswordInput aria-label="Password" disabled />);
    expect(screen.getByRole("button", { name: "Show password" })).toBeDisabled();
  });
});

describe("PasswordResetModal: show/hide toggles", () => {
  it("toggles New and Confirm fields independently", () => {
    render(
      <PasswordResetModal
        accountName="Ivan Interviewer"
        accountEmail="ivan@acme.dev"
        onSubmit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const dialog = within(screen.getByRole("dialog"));
    const next = dialog.getByLabelText(/^New password/);
    const confirm = dialog.getByLabelText("Confirm new password");
    expect(next).toHaveAttribute("type", "password");
    expect(confirm).toHaveAttribute("type", "password");

    const [nextToggle] = dialog.getAllByRole("button", { name: "Show password" });
    fireEvent.click(nextToggle);
    expect(next).toHaveAttribute("type", "text");
    expect(confirm).toHaveAttribute("type", "password");

    fireEvent.click(dialog.getByRole("button", { name: "Show password" }));
    expect(confirm).toHaveAttribute("type", "text");
    expect(next).toHaveAttribute("type", "text");

    fireEvent.click(dialog.getAllByRole("button", { name: "Hide password" })[0]);
    expect(next).toHaveAttribute("type", "password");
    expect(confirm).toHaveAttribute("type", "text");
  });
});
