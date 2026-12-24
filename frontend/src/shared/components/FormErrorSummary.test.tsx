import { fireEvent, render, screen } from "@testing-library/react";
import { useState, type FormEvent } from "react";
import { describe, expect, it } from "vitest";
import { fieldAria } from "../lib/fieldAria";
import { useFormErrorFocus } from "../hooks/useFormErrorFocus";
import { FormErrorSummary, type FormIssue } from "./FormErrorSummary";

/** A small form wired the way pages wire it: inline messages, aria links,
 * summary for two or more problems, focus after a failed submit. */
function Form() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [issues, setIssues] = useState<FormIssue[]>([]);
  const { summaryRef, focusProblems } = useFormErrorFocus();
  const message = (id: string) => issues.find((issue) => issue.fieldId === id)?.message;

  function submit(event: FormEvent) {
    event.preventDefault();
    const next: FormIssue[] = [];
    if (!name) next.push({ fieldId: "name", label: "Name", message: "Enter your name." });
    if (!email.includes("@")) next.push({ fieldId: "email", label: "Email", message: "Enter a valid email address." });
    setIssues(next);
    focusProblems(next.map((issue) => issue.fieldId));
  }

  return (
    <form onSubmit={submit} noValidate>
      <FormErrorSummary ref={summaryRef} issues={issues} />
      <label htmlFor="name">Name</label>
      <input {...fieldAria("name", message("name"))} value={name} onChange={(e) => setName(e.target.value)} />
      {message("name") && <p id="name-message">{message("name")}</p>}
      <label htmlFor="email">Email</label>
      <input {...fieldAria("email", message("email"))} value={email} onChange={(e) => setEmail(e.target.value)} />
      {message("email") && <p id="email-message">{message("email")}</p>}
      <button type="submit">Save</button>
    </form>
  );
}

describe("FormErrorSummary and useFormErrorFocus", () => {
  it("lists two or more problems and takes focus after a failed submit", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const summary = screen.getByRole("group", { name: "Please fix 2 problems before continuing" });
    expect(summary).toHaveFocus();
    expect(summary).toHaveClass("alert-error", "form-error-summary");
    expect(screen.getByRole("link", { name: "Name: Enter your name." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Email: Enter a valid email address." })).toBeInTheDocument();
  });

  it("is not a second live region: the field messages are the announcement", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("marks each invalid field and links it to its message", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const name = screen.getByLabelText("Name");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription("Enter your name.");
  });

  it("moves focus to a field when its entry is chosen", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    fireEvent.click(screen.getByRole("link", { name: "Email: Enter a valid email address." }));
    expect(screen.getByLabelText("Email")).toHaveFocus();
  });

  it("with one problem, skips the summary and focuses that field", () => {
    render(<Form />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Asha" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveFocus();
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
  });

  it("focuses again on every failed submit, even with the same problems", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    screen.getByLabelText("Name").focus();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("group")).toHaveFocus();
  });

  it("disappears once the form is valid", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Asha" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "asha@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email")).not.toHaveAttribute("aria-invalid");
  });
});
