import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { Alert } from "../../../shared/components/Alert";
import { Icon } from "../../../shared/components/Icon";
import { SkeletonCard } from "../../../shared/components/Skeleton";
import { Spinner } from "../../../shared/components/Spinner";
import {
  EDUCATION_LEVEL_LABELS,
  type EducationLevel,
  type PublicScholarshipApplicationResult,
  type PublicScholarshipView,
} from "../../../types/scholarship";
import { ApplyStepper } from "../../careers/apply/ApplyStepper";
import { fieldAria } from "../../careers/apply/fieldAria";
import { FormField } from "../../careers/apply/formFields";
import { PhoneInput } from "../../careers/apply/PhoneInput";
import {
  MAX_RESUME_MB,
  emailError,
  formatFileSize,
  fullNameError,
  phoneError,
  resumeFileError,
  splitPhone,
} from "../../careers/apply/validation";
import { scholarshipApplyPath, scholarshipPath, scholarshipStatusPath } from "../../careers/scholarshipContent";
import { PublicHeader } from "../../public/PublicHeader";
import {
  applyForScholarship,
  getPublicScholarship,
  requestScholarshipEmailCode,
  verifyScholarshipEmailCode,
} from "../api";
import { applicationWindow, awardLine, formatDate } from "../format";

type StepKey = "details" | "verify" | "application";
const STEPS: { key: StepKey; label: string }[] = [
  { key: "details", label: "Your details" },
  { key: "verify", label: "Verify email" },
  { key: "application", label: "Application" },
];

const ALL_LEVELS = Object.keys(EDUCATION_LEVEL_LABELS) as EducationLevel[];
const MAX_STUDY_YEAR = 10;

/** "+91 98765 43210" -> "+919876543210": what the server is sent. */
function normalizedPhone(value: string): string {
  const { code, number } = splitPhone(value);
  return `${code}${number.replace(/\D/g, "").replace(/^0+/, "")}`;
}

interface Details {
  full_name: string;
  email: string;
  phone: string;
}

interface Studies {
  education_level: EducationLevel | "";
  study_year: string;
  institution_name: string;
  specialization: string;
}

function studyProblems(s: PublicScholarshipView, v: Studies, resume: File | null, accepted: boolean) {
  const problems: Partial<Record<keyof Studies | "resume" | "terms", string>> = {};
  if (!v.education_level) problems.education_level = "Choose your current education level.";
  if (!v.study_year) problems.study_year = "Choose your current year of study.";
  else if (s.eligible_study_years.length > 0 && !s.eligible_study_years.includes(Number(v.study_year))) {
    problems.study_year = `This scholarship is open to year ${s.eligible_study_years.join(", ")} students.`;
  }
  if (!v.institution_name.trim()) problems.institution_name = "Enter your college or university.";
  if (!v.specialization.trim()) problems.specialization = "Enter your specialization.";
  if (!resume) problems.resume = "Upload your resume as a PDF.";
  else {
    const fileProblem = resumeFileError(resume);
    if (fileProblem) problems.resume = fileProblem;
  }
  if (!accepted) problems.terms = "Read and accept the scholarship terms to apply.";
  return problems;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function Confirmation({
  slug,
  result,
}: {
  slug: string;
  result: PublicScholarshipApplicationResult;
}) {
  const statusPath = scholarshipStatusPath(slug, result.tracking_token);
  const statusUrl = `${window.location.origin}${statusPath}`;
  const [copied, setCopied] = useState(false);
  return (
    <section className="card apply-card stack-sm" role="status" aria-labelledby="sch-done-title">
      <h2 id="sch-done-title">
        <Icon name="check" size={20} /> Application submitted
      </h2>
      <p>
        Thank you — your application for <strong>{result.scholarship_title}</strong> was received on{" "}
        {formatDate(result.submitted_at)}.
      </p>
      {result.confirmation_email_status === "SENT" ? (
        <p className="muted">We've emailed you a confirmation with a private link to check your application status.</p>
      ) : (
        <p className="muted">
          We couldn't confirm that the confirmation email was delivered. Please save the private link below — it's
          the way to check your application status.
        </p>
      )}
      <div className="field">
        <span className="field-label">Your private status link</span>
        <input readOnly value={statusUrl} onFocus={(e) => e.currentTarget.select()} aria-label="Your private status link" />
        <span className="field-hint">Keep it private: anyone with this link can see your application status.</span>
      </div>
      <div className="apply-actions">
        <Link to={statusPath} className="btn btn-primary">
          Check my application status <Icon name="arrow-right" size={16} />
        </Link>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(statusUrl).then(() => setCopied(true));
          }}
        >
          {copied ? "Link copied" : "Copy link"}
        </button>
      </div>
      {result.careers_contact_email && (
        <p className="field-hint">
          Questions? Write to <a href={`mailto:${result.careers_contact_email}`}>{result.careers_contact_email}</a>.
        </p>
      )}
    </section>
  );
}

/**
 * Applying for one scholarship (`/org/<slug>/scholarship/apply/<id>`): the
 * candidate's contact details, a one-time email code, then their studies,
 * PDF resume and acceptance of the exact terms shown. The server checks
 * everything again; on success the candidate gets their private status
 * link (also emailed).
 */
export function ScholarshipApplyPage() {
  const { slug = "", scholarshipId = "" } = useParams<{ slug: string; scholarshipId: string }>();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["public", "scholarship", scholarshipId],
    queryFn: () => getPublicScholarship(scholarshipId),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

  const [step, setStep] = useState<StepKey>("details");
  const [details, setDetails] = useState<Details>({ full_name: "", email: "", phone: "" });
  const [detailErrors, setDetailErrors] = useState<Partial<Record<keyof Details, string>>>({});
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [deliveryConfirmed, setDeliveryConfirmed] = useState(true);
  const [resendIn, setResendIn] = useState(0);
  const [code, setCode] = useState("");
  const [verification, setVerification] = useState<{ email: string; token: string } | null>(null);
  const [studies, setStudies] = useState<Studies>({
    education_level: "",
    study_year: "",
    institution_name: "",
    specialization: "",
  });
  const [resume, setResume] = useState<File | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [progress, setProgress] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<PublicScholarshipApplicationResult | null>(null);
  const ids = {
    name: useId(),
    email: useId(),
    phone: useId(),
    code: useId(),
    level: useId(),
    year: useId(),
    inst: useId(),
    spec: useId(),
    resume: useId(),
    terms: useId(),
  };

  const normalizedEmail = details.email.trim().toLowerCase();
  const verified = verification !== null && verification.email === normalizedEmail;

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const scholarship = query.data;

  useEffect(() => {
    document.title = scholarship
      ? `Apply: ${scholarship.title} | ${scholarship.organization_name}`
      : "Scholarship application | ZPHIREX";
  }, [scholarship]);

  const sendCode = useMutation({
    mutationFn: () => requestScholarshipEmailCode(scholarshipId, details.email.trim()),
    onSuccess: (data) => {
      setCodeSentTo(normalizedEmail);
      setDeliveryConfirmed(data.delivery_confirmed !== false);
      setResendIn(data.resend_available_in_seconds);
      setCode("");
      setFormError(null);
      setStep("verify");
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "otp_resend_throttled") {
        // A code went to this address moments ago (e.g. before a page
        // reload) and is still valid: let the candidate enter it rather
        // than wait for the resend cooldown.
        const wait = /(\d+) seconds/.exec(err.serverMessage);
        if (codeSentTo !== normalizedEmail) {
          setCodeSentTo(normalizedEmail);
          setDeliveryConfirmed(true);
          setCode("");
          setFormError("A code was sent to this address moments ago. Enter it below, or request a new one shortly.");
        }
        if (wait) setResendIn(Number(wait[1]));
        setStep("verify");
        return;
      }
      setFormError(errorMessage(err, "We couldn't send the code. Please try again."));
    },
  });

  const verify = useMutation({
    mutationFn: () => verifyScholarshipEmailCode(scholarshipId, details.email.trim(), code.trim()),
    onSuccess: (data) => {
      setVerification({ email: normalizedEmail, token: data.verification_token });
      setFormError(null);
      setStep("application");
    },
    onError: (err) => setFormError(errorMessage(err, "We couldn't verify the code.")),
  });

  const submit = useMutation({
    mutationFn: () => {
      if (!scholarship || !verification || !resume || !studies.education_level || !accepted) {
        throw new Error("The application is incomplete.");
      }
      setProgress(0);
      return applyForScholarship(
        scholarshipId,
        {
          full_name: details.full_name.trim(),
          email: details.email.trim(),
          phone: normalizedPhone(details.phone),
          education_level: studies.education_level,
          study_year: Number(studies.study_year),
          institution_name: studies.institution_name.trim(),
          specialization: studies.specialization.trim(),
          terms_version: scholarship.terms_version,
          terms_accepted: accepted,
          verification_token: verification.token,
        },
        resume,
        setProgress,
      );
    },
    onSuccess: (data) => {
      setResult(data);
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.code === "email_not_verified" || err.code === "verification_expired")) {
        setVerification(null);
        setStep("details");
        setFormError("Your email verification has expired. Please verify your email again.");
        return;
      }
      if (err instanceof ApiError && err.code === "terms_outdated") {
        // HR changed the scholarship while the candidate was applying:
        // show the new terms and ask for acceptance again.
        setAccepted(false);
        void queryClient.invalidateQueries({ queryKey: ["public", "scholarship", scholarshipId] });
      }
      setFormError(errorMessage(err, "We couldn't submit your application. Please try again."));
    },
  });

  const busy = sendCode.isPending || verify.isPending || submit.isPending;
  const levels =
    scholarship && scholarship.eligible_education_levels.length > 0
      ? scholarship.eligible_education_levels
      : ALL_LEVELS;
  const years =
    scholarship && scholarship.eligible_study_years.length > 0
      ? scholarship.eligible_study_years
      : Array.from({ length: MAX_STUDY_YEAR }, (_, i) => i + 1);
  const problems = scholarship ? studyProblems(scholarship, studies, resume, accepted) : {};
  const shown = showProblems ? problems : {};

  function handleDetails(event: FormEvent) {
    event.preventDefault();
    const errors = {
      full_name: fullNameError(details.full_name) ?? undefined,
      email: emailError(details.email) ?? undefined,
      phone: phoneError(details.phone) ?? undefined,
    };
    setDetailErrors(errors);
    if (errors.full_name || errors.email || errors.phone) return;
    setFormError(null);
    if (verified) {
      setStep("application");
    } else if (codeSentTo === normalizedEmail && resendIn > 0) {
      setStep("verify");
    } else {
      sendCode.mutate();
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setShowProblems(true);
    setFormError(null);
    if (Object.keys(problems).length > 0) return;
    submit.mutate();
  }

  // The scholarship belongs to one organization: under another
  // organization's address, go to its own (the server never mixes them).
  if (scholarship && scholarship.organization_slug !== slug) {
    return <Navigate replace to={scholarshipApplyPath(scholarship.organization_slug, scholarship.id)} />;
  }

  const award = scholarship ? awardLine(scholarship, { compact: true }) : null;

  const back = (
    <Link to={scholarshipPath(slug)} className="job-back">
      <Icon name="arrow-right" size={16} className="back-link-icon" />
      Back to scholarships
    </Link>
  );

  return (
    <div className="public-page careers-page job-page scholarship-page">
      <PublicHeader title={scholarship?.organization_name ?? "Scholarships"} />
      <main className="careers">
        <div className="careers-hero job-hero-band">
          <div className="careers-container job-container">
            {back}
            {scholarship && (
              <>
                <p className="careers-eyebrow">{scholarship.organization_name} Scholarship Program</p>
                <h1 className="careers-title job-title">{scholarship.title}</h1>
                <ul className="job-facts" aria-label="Scholarship summary">
                  {award && <li className="job-pill job-pill-pay">{award}</li>}
                  {scholarship.closes_at && <li className="job-pill">Apply by {formatDate(scholarship.closes_at)}</li>}
                </ul>
              </>
            )}
          </div>
        </div>

        <div className="careers-container job-container job-body">
          {query.isPending && <SkeletonCard lines={5} />}
          {query.isError && (
            <Alert>{errorMessage(query.error, "This scholarship could not be found.")}</Alert>
          )}

          {scholarship && result && <Confirmation slug={slug} result={result} />}

          {scholarship && !result && (
            <>
              <section className="card job-section" aria-labelledby="sch-about-title">
                <h2 id="sch-about-title">About this scholarship</h2>
                <p style={{ whiteSpace: "pre-line" }}>{scholarship.description}</p>
                <dl className="apply-summary">
                  <dt>Eligibility</dt>
                  <dd>
                    {scholarship.eligible_education_levels.map((l) => EDUCATION_LEVEL_LABELS[l]).join(", ") || "—"}
                    {scholarship.eligible_study_years.length > 0 &&
                      ` · year ${scholarship.eligible_study_years.join(", ")} of study`}
                  </dd>
                  {award && (
                    <>
                      <dt>Award</dt>
                      <dd>{award}</dd>
                    </>
                  )}
                  <dt>Applications</dt>
                  <dd>
                    {applicationWindow(scholarship.opens_at, scholarship.closes_at)}
                  </dd>
                </dl>
              </section>

              {!scholarship.accepting_applications ? (
                <Alert>{scholarship.not_accepting_reason ?? "This scholarship isn't accepting applications."}</Alert>
              ) : (
                <section id="apply" className="card apply-card" aria-labelledby="apply-title">
                  <h2 id="apply-title">Apply for {scholarship.title}</h2>
                  <p className="muted apply-intro">
                    Fields marked <span className="required-mark">*</span> are required.
                  </p>
                  <ApplyStepper steps={STEPS} current={step} />

                  {step === "details" && (
                    <form className="apply-step-body" onSubmit={handleDetails} noValidate>
                      <p className="muted apply-step-lead">
                        Start with your contact details. We'll send a verification code to your email.
                      </p>
                      <FormField id={ids.name} label="Full name" message={detailErrors.full_name}>
                        <input
                          {...fieldAria(ids.name, detailErrors.full_name)}
                          required
                          maxLength={200}
                          autoComplete="name"
                          value={details.full_name}
                          onChange={(e) => setDetails({ ...details, full_name: e.target.value })}
                        />
                      </FormField>
                      <FormField id={ids.email} label="Email address" message={detailErrors.email}>
                        <input
                          {...fieldAria(ids.email, detailErrors.email)}
                          type="email"
                          required
                          maxLength={320}
                          autoComplete="email"
                          value={details.email}
                          onChange={(e) => setDetails({ ...details, email: e.target.value })}
                        />
                      </FormField>
                      <FormField
                        id={ids.phone}
                        label="Mobile number"
                        hint="Select your country code and enter your mobile number."
                        message={detailErrors.phone}
                      >
                        <PhoneInput
                          id={ids.phone}
                          value={details.phone}
                          onChange={(next) => setDetails({ ...details, phone: next })}
                          invalid={Boolean(detailErrors.phone)}
                          describedBy={detailErrors.phone ? `${ids.phone}-message ${ids.phone}-hint` : `${ids.phone}-hint`}
                        />
                      </FormField>
                      {verified && (
                        <p className="verify-status verify-status-ok">
                          <Icon name="check" size={15} /> {details.email.trim()} is verified.
                        </p>
                      )}
                      {formError && <Alert>{formError}</Alert>}
                      <div className="apply-actions apply-actions-end">
                        <button type="submit" className="btn btn-primary" disabled={busy}>
                          {busy ? <Spinner label="Please wait…" /> : verified ? "Continue" : "Continue & verify email"}
                          {!busy && <Icon name="arrow-right" size={16} />}
                        </button>
                      </div>
                    </form>
                  )}

                  {step === "verify" && (
                    <div className="apply-step-body apply-verify">
                      {deliveryConfirmed ? (
                        <p>
                          We sent a 6-digit code to <strong>{details.email.trim()}</strong>. Enter it below to verify
                          your email address. Check your spam folder if it doesn't arrive.
                        </p>
                      ) : (
                        <p>
                          We couldn't confirm that your 6-digit code was sent to <strong>{details.email.trim()}</strong>
                          . If it arrives (check your spam folder), enter it below. If it doesn't, request a new code.
                        </p>
                      )}
                      <form
                        className="verify-code-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (code.length === 6 && !busy) verify.mutate();
                        }}
                      >
                        <FormField id={ids.code} label="Verification code">
                          <input
                            {...fieldAria(ids.code)}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            pattern="[0-9]{6}"
                            maxLength={6}
                            required
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                            className="verify-code-input"
                          />
                        </FormField>
                        <button type="submit" className="btn btn-primary" disabled={busy || code.length !== 6}>
                          {verify.isPending ? <Spinner label="Verifying…" /> : "Verify email"}
                        </button>
                      </form>
                      <div className="apply-verify-links">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => sendCode.mutate()}
                          disabled={busy || resendIn > 0}
                        >
                          {sendCode.isPending ? (
                            <Spinner label="Sending…" />
                          ) : resendIn > 0 ? (
                            `Resend code in ${resendIn}s`
                          ) : (
                            "Resend code"
                          )}
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStep("details")} disabled={busy}>
                          Change email
                        </button>
                      </div>
                      {formError && <Alert>{formError}</Alert>}
                    </div>
                  )}

                  {step === "application" && (
                    <form className="apply-step-body" onSubmit={handleSubmit} noValidate>
                      <p className="verify-status verify-status-ok">
                        <Icon name="check" size={15} /> {details.email.trim()} is verified.
                      </p>
                      <div className="field-row">
                        <FormField id={ids.level} label="Current education level" message={shown.education_level}>
                          <select
                            {...fieldAria(ids.level, shown.education_level)}
                            value={studies.education_level}
                            onChange={(e) =>
                              setStudies({ ...studies, education_level: e.target.value as EducationLevel | "" })
                            }
                            disabled={busy}
                          >
                            <option value="">Choose…</option>
                            {levels.map((l) => (
                              <option key={l} value={l}>
                                {EDUCATION_LEVEL_LABELS[l]}
                              </option>
                            ))}
                          </select>
                        </FormField>
                        <FormField id={ids.year} label="Current year of study" message={shown.study_year}>
                          <select
                            {...fieldAria(ids.year, shown.study_year)}
                            value={studies.study_year}
                            onChange={(e) => setStudies({ ...studies, study_year: e.target.value })}
                            disabled={busy}
                          >
                            <option value="">Choose…</option>
                            {years.map((y) => (
                              <option key={y} value={y}>
                                Year {y}
                              </option>
                            ))}
                          </select>
                        </FormField>
                      </div>
                      <FormField id={ids.inst} label="College or university" message={shown.institution_name}>
                        <input
                          {...fieldAria(ids.inst, shown.institution_name)}
                          maxLength={255}
                          value={studies.institution_name}
                          onChange={(e) => setStudies({ ...studies, institution_name: e.target.value })}
                          disabled={busy}
                        />
                      </FormField>
                      <FormField id={ids.spec} label="Specialization" message={shown.specialization}>
                        <input
                          {...fieldAria(ids.spec, shown.specialization)}
                          maxLength={150}
                          placeholder="e.g. Electronics and Communication"
                          value={studies.specialization}
                          onChange={(e) => setStudies({ ...studies, specialization: e.target.value })}
                          disabled={busy}
                        />
                      </FormField>
                      <FormField
                        id={ids.resume}
                        label="Resume"
                        hint={`PDF only, up to ${MAX_RESUME_MB} MB.`}
                        message={shown.resume}
                      >
                        <input
                          {...fieldAria(ids.resume, shown.resume, `PDF only, up to ${MAX_RESUME_MB} MB.`)}
                          type="file"
                          accept=".pdf,application/pdf"
                          onChange={(e) => setResume(e.target.files?.[0] ?? null)}
                          disabled={busy}
                        />
                      </FormField>
                      {resume && !resumeFileError(resume) && (
                        <p className="field-hint">
                          {resume.name} · {formatFileSize(resume.size)}
                        </p>
                      )}

                      <fieldset className="apply-fieldset">
                        <legend>Terms and commitments</legend>
                        <p style={{ whiteSpace: "pre-line" }}>{scholarship.terms}</p>
                        <label className="checkbox-row" htmlFor={ids.terms}>
                          <input
                            id={ids.terms}
                            type="checkbox"
                            checked={accepted}
                            onChange={(e) => setAccepted(e.target.checked)}
                            aria-invalid={shown.terms ? true : undefined}
                            disabled={busy}
                          />
                          I have read and accept these terms and commitments.
                        </label>
                        {shown.terms && (
                          <p className="field-message" role="alert">
                            {shown.terms}
                          </p>
                        )}
                      </fieldset>

                      {formError && <Alert>{formError}</Alert>}
                      <div className="apply-actions">
                        <button type="button" className="btn btn-ghost" onClick={() => setStep("details")} disabled={busy}>
                          <Icon name="arrow-left" size={16} /> Back
                        </button>
                        {/* Disabled until the terms are accepted; the server refuses
                            an application without acceptance as well. */}
                        <button type="submit" className="btn btn-primary" disabled={busy || !accepted}>
                          {submit.isPending ? (
                            <Spinner label={progress < 1 ? `Uploading… ${Math.round(progress * 100)}%` : "Submitting…"} />
                          ) : (
                            "Submit application"
                          )}
                        </button>
                      </div>
                    </form>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
