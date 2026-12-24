import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { describeError } from "../../../lib/describeError";
import { Alert } from "../../../shared/components/Alert";
import { BackLink } from "../../../shared/components/BackLink";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { Spinner } from "../../../shared/components/Spinner";
import { useToast } from "../../../shared/components/ToastContext";
import {
  AWARD_FREQUENCY_LABELS,
  EDUCATION_LEVEL_LABELS,
  type AwardFrequency,
  type EducationLevel,
  type ScholarshipFields,
  type ScholarshipResponse,
} from "../../../types/scholarship";
import { useAuth } from "../../auth/AuthContext";
import { createScholarship, getScholarship, updateScholarship } from "../api";
import { closingInstant, openingInstant, toDateInput } from "../format";

const LEVELS = Object.keys(EDUCATION_LEVEL_LABELS) as EducationLevel[];
const FREQUENCIES = Object.keys(AWARD_FREQUENCY_LABELS) as AwardFrequency[];
const DEFAULT_YEARS = [1, 2, 3, 4, 5, 6];

interface FormValue {
  title: string;
  description: string;
  levels: EducationLevel[];
  years: number[];
  maxAmount: string;
  currency: string;
  frequency: AwardFrequency | "";
  opens: string;
  closes: string;
  terms: string;
}

function emptyForm(): FormValue {
  return {
    title: "",
    description: "",
    levels: [],
    years: [],
    maxAmount: "",
    currency: "INR",
    frequency: "",
    // Both optional: empty opens on publishing / never closes.
    opens: "",
    closes: "",
    terms: "",
  };
}

function fromScholarship(s: ScholarshipResponse): FormValue {
  return {
    title: s.title,
    description: s.description,
    levels: s.eligible_education_levels,
    years: s.eligible_study_years,
    maxAmount: s.max_amount === null ? "" : String(Number(s.max_amount)),
    currency: s.currency ?? "INR",
    frequency: s.award_frequency ?? "",
    opens: toDateInput(s.opens_at),
    closes: toDateInput(s.closes_at),
    terms: s.terms ?? "",
  };
}

/** Empty optional inputs are sent as null so a draft can be saved
 * incomplete; the server decides what publishing requires. */
function toPayload(v: FormValue): ScholarshipFields {
  const blank = (s: string) => (s.trim() === "" ? null : s.trim());
  return {
    title: v.title.trim(),
    description: v.description.trim(),
    eligible_education_levels: v.levels,
    eligible_study_years: [...v.years].sort((a, b) => a - b),
    max_amount: blank(v.maxAmount),
    currency: blank(v.currency)?.toUpperCase() ?? null,
    award_frequency: v.frequency || null,
    opens_at: openingInstant(v.opens),
    closes_at: closingInstant(v.closes),
    terms: blank(v.terms),
  };
}

/** On edit, only what HR changed: both sides go through `toPayload`, so an
 * untouched field (e.g. an opening instant shown as a date) is never
 * re-sent — re-sending it could shift the instant and needlessly start a
 * new terms version. */
function changedFields(value: FormValue, original: ScholarshipResponse): ScholarshipFields {
  const next = toPayload(value);
  const before = toPayload(fromScholarship(original));
  const changed: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof ScholarshipFields)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(before[key])) changed[key] = next[key];
  }
  return changed as ScholarshipFields;
}

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** Create (as a draft) or edit a scholarship. Only the approved fields;
 * the server validates everything and reports what blocks publishing. */
export function ScholarshipEditorPage() {
  const { scholarshipId } = useParams<{ scholarshipId: string }>();
  const isNew = !scholarshipId;
  const { accessToken } = useAuth();
  const token = accessToken as string;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const existing = useQuery({
    queryKey: ["recruiter", "scholarship", scholarshipId],
    queryFn: () => getScholarship(scholarshipId as string, token),
    enabled: !isNew && accessToken !== null,
  });

  const [form, setForm] = useState<FormValue | null>(isNew ? emptyForm() : null);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  if (!form && existing.data) setForm(fromScholarship(existing.data));

  const save = useMutation({
    mutationFn: (value: FormValue) =>
      isNew
        ? createScholarship(toPayload(value), token)
        : updateScholarship(
            scholarshipId as string,
            changedFields(value, existing.data as ScholarshipResponse),
            token,
          ),
    onSuccess: (saved) => {
      showToast(isNew ? "Scholarship saved as a draft." : "Scholarship saved.", "success");
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarships"] });
      queryClient.setQueryData(["recruiter", "scholarship", saved.id], saved);
      navigate(`/recruiter/scholarships/${saved.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setError(err.message);
        const listed = err.data?.problems;
        setProblems(Array.isArray(listed) ? listed.map(String) : []);
      } else {
        setError(describeError(err));
      }
    },
  });

  if (!isNew && existing.isPending) return <SkeletonTable columns={2} />;
  if (!isNew && existing.isError) {
    return <Alert>{describeError(existing.error, "Could not load the scholarship.")}</Alert>;
  }
  if (!form) return null;
  if (existing.data?.status === "ARCHIVED") {
    return <Alert variant="info">An archived scholarship can't be edited.</Alert>;
  }

  const value = form;
  const set = (fields: Partial<FormValue>) => setForm({ ...value, ...fields });
  const busy = save.isPending;
  const yearOptions = [...new Set([...DEFAULT_YEARS, ...value.years])].sort((a, b) => a - b);
  const published = existing.data?.status === "PUBLISHED";

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setProblems([]);
    if (!value.title.trim() || !value.description.trim()) {
      setError("A name and description are required.");
      return;
    }
    save.mutate(value);
  }

  const back = isNew ? "/recruiter/scholarships" : `/recruiter/scholarships/${scholarshipId}`;

  return (
    <div className="stack-lg">
      <p>
        <BackLink to={back}>{isNew ? "Back to scholarships" : "Back to scholarship"}</BackLink>
      </p>
      <div className="page-header">
        <div>
          <h1>{isNew ? "New scholarship" : `Edit ${existing.data?.title ?? "scholarship"}`}</h1>
          <p className="muted">
            {isNew
              ? "Saved as a draft. Candidates see nothing until you publish it."
              : published
                ? "This scholarship is live: changes appear on the scholarship page as soon as you save. Changing what candidates accept starts a new terms version."
                : "Changes are saved to this scholarship; publish it from its page when it is complete."}
          </p>
        </div>
      </div>

      <form className="card stack" onSubmit={submit} noValidate>
        <label className="field">
          <span>Scholarship name</span>
          <input
            required
            maxLength={255}
            value={value.title}
            onChange={(e) => set({ title: e.target.value })}
            disabled={busy}
          />
        </label>
        <label className="field">
          <span>Description</span>
          <textarea
            required
            rows={5}
            value={value.description}
            onChange={(e) => set({ description: e.target.value })}
            disabled={busy}
          />
        </label>

        <fieldset className="field" disabled={busy}>
          <legend>Eligible education levels</legend>
          <div className="btn-group">
            {LEVELS.map((level) => (
              <label key={level} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={value.levels.includes(level)}
                  onChange={() => set({ levels: toggle(value.levels, level) })}
                />
                {EDUCATION_LEVEL_LABELS[level]}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="field" disabled={busy}>
          <legend>
            Eligible years of study <span className="optional-mark">(Optional)</span>
          </legend>
          <div className="btn-group">
            {yearOptions.map((year) => (
              <label key={year} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={value.years.includes(year)}
                  onChange={() => set({ years: toggle(value.years, year) })}
                />
                Year {year}
              </label>
            ))}
          </div>
          <span className="field-hint">Leave all unticked to accept any year of study.</span>
        </fieldset>

        <div className="field-row">
          <label className="field">
            <span>Maximum amount</span>
            <input
              inputMode="decimal"
              value={value.maxAmount}
              onChange={(e) => set({ maxAmount: e.target.value.replace(/[^\d.]/g, "") })}
              placeholder="e.g. 150000"
              disabled={busy}
            />
            <span className="field-hint">Per award period — shown as "Up to …".</span>
          </label>
          <label className="field">
            <span>Currency</span>
            <input
              maxLength={3}
              value={value.currency}
              onChange={(e) => set({ currency: e.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase() })}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>Award frequency</span>
            <select
              value={value.frequency}
              onChange={(e) => set({ frequency: e.target.value as AwardFrequency | "" })}
              disabled={busy}
            >
              <option value="">Choose…</option>
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {AWARD_FREQUENCY_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="field-row">
          <label className="field">
            <span>
              Opening date <span className="optional-mark">(Optional)</span>
            </span>
            <input type="date" value={value.opens} onChange={(e) => set({ opens: e.target.value })} disabled={busy} />
            <span className="field-hint">
              Applications open at the start of this day. Leave empty to open as soon as it is published.
            </span>
          </label>
          <label className="field">
            <span>
              Closing date <span className="optional-mark">(Optional)</span>
            </span>
            <input
              type="date"
              value={value.closes}
              min={value.opens || undefined}
              onChange={(e) => set({ closes: e.target.value })}
              disabled={busy}
            />
            <span className="field-hint">
              Applications close at the end of this day. Leave empty to keep them open until you close the
              scholarship.
            </span>
          </label>
        </div>

        <label className="field">
          <span>Candidate terms and commitments</span>
          <textarea
            rows={8}
            value={value.terms}
            onChange={(e) => set({ terms: e.target.value })}
            disabled={busy}
          />
          <span className="field-hint">
            Shown to every candidate, who must accept them to apply. Each application records the exact
            version accepted.
          </span>
        </label>

        {error && (
          <Alert>
            {error}
            {problems.length > 0 && (
              <ul>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        <div className="btn-group">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? <Spinner label="Saving…" /> : isNew ? "Save as draft" : "Save changes"}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => navigate(back)} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
