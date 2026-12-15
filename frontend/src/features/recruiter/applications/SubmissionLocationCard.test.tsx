import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ApplicationResponse, SubmissionLocationSource } from "../../../types/recruitment";
import { SubmissionLocationCard } from "./SubmissionLocationCard";
import { makeApplication } from "./testUtils";

function renderCard(application: ApplicationResponse) {
  return render(<SubmissionLocationCard application={application} />);
}

describe("SubmissionLocationCard", () => {
  it("renders nothing for an application with no recorded location", () => {
    const { container } = renderCard(makeApplication(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows only the city, labelled as where the application was submitted from", () => {
    const application = {
      ...makeApplication(1, { submission_location_source: "BROWSER_GPS", submission_city: "Mysuru" }),
      // Even if a response ever carried more, the card shows the city only.
      submission_state: "Karnataka",
      submission_district: "Mysuru District",
      submission_country: "India",
    } as ApplicationResponse;
    const { container } = renderCard(application);

    expect(screen.getByRole("heading", { name: "Submitted from" })).toBeInTheDocument();
    expect(screen.getByText("Mysuru")).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/Karnataka|District|India/);
    expect(container).not.toHaveTextContent(/coordinates|latitude|longitude/i);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each<[SubmissionLocationSource, string | null, string]>([
    ["NOT_SHARED", null, "Not shared"],
    ["PERMISSION_DENIED", null, "Not shared"],
    ["UNAVAILABLE", null, "Unavailable"],
    ["GEOCODING_FAILED", null, "Not available"],
    ["BROWSER_GPS", null, "Not available"],
  ])("shows %s (city %s) the same way as the table: %s", (source, city, label) => {
    renderCard(makeApplication(2, { submission_location_source: source, submission_city: city }));
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
