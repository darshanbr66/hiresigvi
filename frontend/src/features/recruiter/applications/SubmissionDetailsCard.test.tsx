import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ApplicationResponse } from "../../../types/recruitment";
import { SubmissionDetailsCard } from "./SubmissionDetailsCard";
import { makeApplication } from "./testUtils";

function renderCard(application: ApplicationResponse) {
  return render(<SubmissionDetailsCard application={application} />);
}

function value(group: HTMLElement, label: string) {
  return within(group).getByText(label).closest(".detail-row")!.lastElementChild!.textContent;
}

describe("SubmissionDetailsCard", () => {
  it("renders nothing when nothing was recorded", () => {
    const { container } = renderCard(makeApplication(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("groups the approximate location and the system information", () => {
    renderCard(
      makeApplication(1, {
        submission_location_status: "RESOLVED",
        submission_city: "Mysuru",
        submission_state: "Karnataka",
        submission_country: "India",
        submission_latitude: 12.2958,
        submission_longitude: 76.6394,
        submission_system_info: {
          operating_system: "Windows 11",
          browser_name: "Chrome",
          browser_version: "131.0.6778.86",
          device_type: "desktop",
          screen_resolution: "1920x1080",
          browser_language: "en-IN",
          timezone: "Asia/Kolkata",
          cpu_cores: 8,
          device_memory_gb: 8,
        },
      }),
    );
    expect(screen.getByRole("heading", { name: "Submission details" })).toBeInTheDocument();
    expect(screen.getByText(/approximate, based on the candidate's IP address/)).toBeInTheDocument();

    const location = screen.getByRole("group", { name: "Location" });
    expect(value(location, "City")).toBe("Mysuru");
    expect(value(location, "State")).toBe("Karnataka");
    expect(value(location, "Country")).toBe("India");
    expect(value(location, "Approx. coordinates")).toBe("12.2958, 76.6394");
    expect(within(location).getByRole("link", { name: "IP Geolocation by DB-IP" })).toBeInTheDocument();

    const system = screen.getByRole("group", { name: "System" });
    expect(value(system, "Operating system")).toBe("Windows 11");
    expect(value(system, "Browser")).toBe("Chrome 131");
    expect(value(system, "Device type")).toBe("Computer");
    expect(value(system, "Screen resolution")).toBe("1920 × 1080");
    expect(value(system, "Language")).toBe("en-IN");
    expect(value(system, "Time zone")).toBe("Asia/Kolkata");
    expect(value(system, "CPU cores")).toBe("8");
    expect(value(system, "Device memory")).toBe("8 GB or more");
    // No IP address is ever shown.
    expect(screen.queryByText(/\bIP:|\d+\.\d+\.\d+\.\d+/)).toBeNull();
  });

  it("shows only what is known: no location group and no placeholders without a place", () => {
    for (const status of ["UNAVAILABLE", "NO_CLIENT_IP", "NOT_FOUND"] as const) {
      const { unmount } = renderCard(
        makeApplication(2, {
          submission_location_status: status,
          submission_system_info: { browser_name: "Firefox" },
        }),
      );
      expect(screen.queryByRole("group", { name: "Location" })).toBeNull();
      expect(screen.queryByRole("link", { name: /DB-IP/ })).toBeNull();
      const system = screen.getByRole("group", { name: "System" });
      expect(value(system, "Browser")).toBe("Firefox");
      // Unknown fields are left out, not shown as a placeholder.
      expect(within(system).queryByText("CPU cores")).toBeNull();
      expect(screen.getByRole("region", { name: "Submission details" })).not.toHaveTextContent(
        /Not available|Unavailable|Not recorded|NO_CLIENT_IP|IP address/,
      );
      unmount();
    }
  });

  it("shows a place without coordinates, leaving the missing rows out", () => {
    renderCard(makeApplication(3, { submission_location_status: "RESOLVED", submission_country: "India" }));
    const location = screen.getByRole("group", { name: "Location" });
    expect(value(location, "Country")).toBe("India");
    expect(within(location).queryByText("City")).toBeNull();
    expect(within(location).queryByText("Approx. coordinates")).toBeNull();
    expect(screen.queryByRole("group", { name: "System" })).toBeNull();
  });

  it("renders nothing when there is no place and no system information", () => {
    const { container } = renderCard(
      makeApplication(4, { submission_location_status: "NO_CLIENT_IP", submission_system_info: {} }),
    );
    expect(container).toBeEmptyDOMElement();
  });
});
