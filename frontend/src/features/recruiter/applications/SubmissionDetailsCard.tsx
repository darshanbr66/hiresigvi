import type { ApplicationResponse } from "../../../types/recruitment";
import { browserLabel, deviceTypeLabel, submissionLocationDisplay } from "./applicationDisplay";
import { IpGeolocationAttribution } from "./IpGeolocationAttribution";

type RowValue = string | number | null | undefined;

/** Only the rows with a value: nothing unknown is shown as a placeholder. */
function Rows({ rows }: { rows: [label: string, value: RowValue][] }) {
  return (
    <>
      {rows
        .filter(([, value]) => value !== null && value !== undefined && value !== "")
        .map(([label, value]) => (
          <div className="detail-row" key={label}>
            <span className="detail-row-label">{label}</span>
            <span>{value}</span>
          </div>
        ))}
    </>
  );
}

/**
 * Where and from what device the application was submitted
 * (docs/security.md § 6b), separate from the candidate's profile location.
 * The place is approximate, from the client's IP address (never shown);
 * the system information is as the browser reported it. A group appears
 * only when it has something to show, and the card only when either does.
 */
export function SubmissionDetailsCard({ application }: { application: ApplicationResponse }) {
  const location = submissionLocationDisplay(application);
  const info = application.submission_system_info;
  const systemRows: [string, RowValue][] = info
    ? [
        ["Operating system", info.operating_system],
        ["Browser", browserLabel(info)],
        ["Device type", deviceTypeLabel(info.device_type)],
        ["Screen resolution", info.screen_resolution?.replace("x", " × ")],
        ["Language", info.browser_language],
        ["Time zone", info.timezone],
        ["CPU cores", info.cpu_cores],
        ["Device memory", info.device_memory_gb ? `${info.device_memory_gb} GB or more` : null],
      ]
    : [];
  const hasSystem = systemRows.some(([, value]) => value !== null && value !== undefined && value !== "");
  if (!location && !hasSystem) return null;

  const latitude = application.submission_latitude;
  const longitude = application.submission_longitude;
  const coordinates =
    latitude !== null && latitude !== undefined && longitude !== null && longitude !== undefined
      ? `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`
      : null;

  return (
    <section className="card submission-details" aria-labelledby="submission-details-heading">
      <h2 id="submission-details-heading">Submission details</h2>
      <p className="muted" style={{ marginTop: 0, fontSize: "0.85rem" }}>
        Captured automatically when the application was submitted.
        {location &&
          " The location is approximate, based on the candidate's IP address, and is separate from the location on their profile."}
      </p>
      <div className="submission-details-groups">
        {location && (
          <div role="group" aria-labelledby="submission-location-heading">
            <h3 id="submission-location-heading">Location</h3>
            <Rows
              rows={[
                ["City", application.submission_city],
                ["State", application.submission_state],
                ["Country", application.submission_country],
                ["Approx. coordinates", coordinates],
              ]}
            />
            <p className="muted submission-details-note">{location.explanation}</p>
            {application.submission_location_status === "RESOLVED" && <IpGeolocationAttribution />}
          </div>
        )}
        {hasSystem && (
          <div role="group" aria-labelledby="submission-system-heading">
            <h3 id="submission-system-heading">System</h3>
            <Rows rows={systemRows} />
            <p className="muted submission-details-note">As reported by the candidate's browser.</p>
          </div>
        )}
      </div>
    </section>
  );
}
