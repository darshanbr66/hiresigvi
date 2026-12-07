import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { PublicApplicationResult } from "../../types/careers";
import { ApplicationOutcome } from "./ApplicationOutcome";

const result = (overrides: Partial<PublicApplicationResult> = {}): PublicApplicationResult => ({
  id: "app-1",
  job_title: "Patent Engineer",
  candidate_email: "eli@example.com",
  confirmation_email_sent: true,
  confirmation_email_status: "SENT",
  careers_contact_email: "zpr@zodiacpatent.com",
  submitted_at: new Date().toISOString(),
  ...overrides,
});

function renderOutcome(r: PublicApplicationResult) {
  render(
    <MemoryRouter>
      <ApplicationOutcome result={r} careersHref="/careers/acme" />
    </MemoryRouter>,
  );
}

describe("ApplicationOutcome — confirmation email status", () => {
  it("claims the email was sent only when it was", () => {
    renderOutcome(result());
    expect(screen.getByText(/A confirmation email has been sent to/)).toHaveTextContent(
      "eli@example.com",
    );
  });

  it("says plainly when the email could not be sent", () => {
    renderOutcome(result({ confirmation_email_sent: false, confirmation_email_status: "FAILED" }));
    expect(screen.getByText(/We couldn't send a confirmation email right now/)).toBeInTheDocument();
    expect(screen.queryByText(/has been sent to/)).not.toBeInTheDocument();
  });

  it("reports an unconfirmed delivery as uncertain — neither sent nor failed", () => {
    renderOutcome(
      result({ confirmation_email_sent: false, confirmation_email_status: "UNCERTAIN" }),
    );
    expect(
      screen.getByText(/We couldn't confirm that the confirmation email was sent to/),
    ).toHaveTextContent("eli@example.com");
    expect(screen.queryByText(/has been sent to/)).not.toBeInTheDocument();
    expect(screen.queryByText(/We couldn't send a confirmation email/)).not.toBeInTheDocument();
  });
});
