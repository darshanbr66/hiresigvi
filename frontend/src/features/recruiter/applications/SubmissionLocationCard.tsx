import type { ApplicationResponse } from "../../../types/recruitment";
import { submissionLocationDisplay } from "./applicationDisplay";

/**
 * Where the candidate submitted this application from: the city only,
 * separate from the candidate's profile location (where they say they
 * live). It uses the same mapping as the Applications table
 * (applicationDisplay.ts): the city, "Not shared", "Unavailable" or "Not
 * available". It is rendered only for applications that recorded a
 * location outcome. No coordinates exist, and no other place level is
 * shown.
 */
export function SubmissionLocationCard({ application }: { application: ApplicationResponse }) {
  const location = submissionLocationDisplay(application);
  if (!location) return null;

  return (
    <section className="card" aria-labelledby="submission-location-heading">
      <h2 id="submission-location-heading">Submitted from</h2>
      <p className="muted" style={{ marginTop: 0, fontSize: "0.85rem" }}>
        Where the candidate was when they submitted this application. This is separate from the
        location on their profile.
      </p>
      <div className="detail-row">
        <span className="detail-row-label">City</span>
        <span title={location.explanation}>
          {location.isCity ? location.text : <span className="muted">{location.text}</span>}
        </span>
      </div>
    </section>
  );
}
