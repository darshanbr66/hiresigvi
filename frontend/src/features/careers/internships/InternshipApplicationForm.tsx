import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../../lib/apiClient";
import { describeError, fieldErrorsFrom, otherIssuesMessage } from "../../../lib/describeError";
import { Alert } from "../../../shared/components/Alert";
import { FormErrorSummary, type FormIssue } from "../../../shared/components/FormErrorSummary";
import { Icon } from "../../../shared/components/Icon";
import { Spinner } from "../../../shared/components/Spinner";
import { useFormErrorFocus } from "../../../shared/hooks/useFormErrorFocus";
import { labelWithWait, useRetryAfter } from "../../../shared/hooks/useRetryAfter";
import { fieldAria } from "../../../shared/lib/fieldAria";
import type { PublicApplicationResult } from "../../../types/careers";
import { AlreadyRegistered, ApplicationOutcome, ReapplyRestricted } from "../ApplicationOutcome";
import { applyForInternship, checkApplicantStatus, requestEmailCode, verifyEmailCode } from "../api";
import { FormField } from "../apply/formFields";
import { PhoneInput } from "../apply/PhoneInput";
import { collectSystemInfo } from "../apply/systemInfo";
import {
  MAX_RESUME_MB,
  emailError,
  formatFileSize,
  fullNameError,
  phoneError,
  resumeFileError,
  splitPhone,
} from "../apply/validation";

type Field = "full_name" | "email" | "phone" | "code" | "resume";

/** In form order, with the labels the error summary uses. */
const FIELD_LABELS: [Field, string][] = [
  ["full_name", "Full name"],
  ["email", "Email address"],
  ["phone", "Mobile number"],
  ["code", "Email verification"],
  ["resume", "Resume"],
];

const SERVER_FIELDS: Readonly<Record<string, Field>> = {
  full_name: "full_name",
  email: "email",
  phone: "phone",
  code: "code",
  resume: "resume",
};

const RESUME_HINT = `PDF only, up to ${MAX_RESUME_MB} MB.`;
const ALREADY_APPLIED_MESSAGE = "You have already applied.";

/** "+91 098765 43210" -> "+919876543210": what the server is sent. */
function normalizedPhone(value: string): string {
  const { code, number } = splitPhone(value);
  return `${code}${number.replace(/\D/g, "").replace(/^0+/, "")}`;
}

/**
 * Applying for an internship: contact details, the email's one-time code
 * and a resume, on one page and in one request. Internships don't use the
 * regular role's step-by-step JobApplicationForm; only its building blocks
 * (fields, checks, email verification, outcome screens) are shared. The
 * server checks everything again.
 */
export function InternshipApplicationForm({ slug, jobId }: { slug: string; jobId: string }) {
  const [values, setValues] = useState({ full_name: "", email: "", phone: "" });
  const [code, setCode] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [deliveryConfirmed, setDeliveryConfirmed] = useState(true);
  const [resendIn, setResendIn] = useState(0);
  const [verification, setVerification] = useState<{ email: string; token: string } | null>(null);
  const [resume, setResume] = useState<File | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<PublicApplicationResult | null>(null);
  const [refusal, setRefusal] = useState<{ message: string; eligibleFrom?: string | null; locked: boolean } | null>(null);

  const { summaryRef, focusProblems } = useFormErrorFocus();
  // A 429 with Retry-After: the actions stay disabled for the wait.
  const retryWait = useRetryAfter();
  const shownFormError = [formError, retryWait.notice].filter(Boolean).join(" ") || null;

  const ids: Record<Field, string> = {
    full_name: useId(),
    email: useId(),
    phone: useId(),
    code: useId(),
    resume: useId(),
  };

  const normalizedEmail = values.email.trim().toLowerCase();
  // Editing the address after verifying it asks for a new code.
  const verified = verification !== null && verification.email === normalizedEmail;
  const codeSent = !verified && codeSentTo !== null && codeSentTo === normalizedEmail;

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  // The confirmation is much shorter than the form it replaces: bring it
  // into view rather than leaving the page scrolled past it.
  const outcomeRef = useRef<HTMLDivElement>(null);
  const finished = result !== null || refusal !== null;
  useEffect(() => {
    if (finished) outcomeRef.current?.scrollIntoView?.({ block: "center" });
  }, [finished]);

  function set(field: "full_name" | "email" | "phone", value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined, ...(field === "email" ? { code: undefined } : {}) }));
  }

  function showErrors(next: Partial<Record<Field, string>>) {
    setErrors(next);
    focusProblems(FIELD_LABELS.flatMap(([field]) => (next[field] ? [ids[field]] : [])));
  }

  function resetVerification() {
    setVerification(null);
    setCodeSentTo(null);
    setCode("");
  }

  function handleError(err: unknown, fallback: string) {
    if (err instanceof ApiError) {
      switch (err.code) {
        case "already_applied":
        case "already_applied_to_job":
          resetVerification();
          showErrors({ email: err.message });
          return;
        case "already_registered":
          setRefusal({ message: err.message, locked: false });
          return;
        case "reapply_locked":
          setRefusal({
            message: err.message,
            eligibleFrom: typeof err.data?.eligible_from === "string" ? err.data.eligible_from : null,
            locked: true,
          });
          return;
        case "phone_already_registered":
          // The server spent the verification on this attempt.
          resetVerification();
          showErrors({ phone: err.message });
          return;
        case "email_not_verified":
          resetVerification();
          showErrors({ code: "Your email verification has expired. Please verify your email again." });
          return;
        case "otp_incorrect":
        case "otp_expired":
        case "otp_invalid":
        case "otp_locked":
          showErrors({ code: err.message });
          return;
        case "file_too_large":
        case "invalid_file_type":
        case "invalid_file":
          setResume(null);
          showErrors({ resume: err.message });
          return;
      }
    }
    retryWait.noteError(err);
    const { fieldErrors, others } = fieldErrorsFrom(err, SERVER_FIELDS);
    if (Object.keys(fieldErrors).length > 0) {
      showErrors(fieldErrors);
      setFormError(otherIssuesMessage(others));
      return;
    }
    setFormError(describeError(err, fallback));
  }

  const sendCode = useMutation({
    mutationFn: async (email: string) => {
      // Say so now if this mobile number has already applied, rather than
      // after the candidate has verified and uploaded.
      if (phoneError(values.phone) === null) {
        const status = await checkApplicantStatus(slug, { phone: normalizedPhone(values.phone), job_id: jobId });
        if (status.already_applied) return null;
      }
      return requestEmailCode(slug, email, jobId);
    },
    onSuccess: (data, email) => {
      if (data === null) {
        showErrors({ phone: ALREADY_APPLIED_MESSAGE });
        return;
      }
      setCodeSentTo(email);
      setDeliveryConfirmed(data.delivery_confirmed !== false);
      setResendIn(data.resend_available_in_seconds);
      setCode("");
    },
    onError: (err, email) => {
      if (err instanceof ApiError && err.code === "otp_resend_throttled") {
        // A code went to this address moments ago and is still valid.
        setCodeSentTo(email);
        setDeliveryConfirmed(true);
        if (err.retryAfterSeconds !== null) setResendIn(err.retryAfterSeconds);
        return;
      }
      handleError(err, "We couldn't send the code. Please try again.");
    },
  });

  const verify = useMutation({
    mutationFn: (email: string) => verifyEmailCode(slug, email, code, jobId),
    onSuccess: (data, email) => {
      setVerification({ email, token: data.verification_token });
      setCode("");
      setErrors((current) => ({ ...current, email: undefined, code: undefined }));
      // A returning candidate's own details fill what they left blank.
      const stored = data.existing_profile;
      if (stored) {
        setValues((current) => ({
          ...current,
          full_name: current.full_name.trim() ? current.full_name : (stored.full_name ?? ""),
          phone: splitPhone(current.phone).number.trim() ? current.phone : (stored.phone ?? ""),
        }));
      }
    },
    onError: (err) => handleError(err, "We couldn't verify the code."),
  });

  const submit = useMutation({
    mutationFn: async (input: { token: string; resume: File }) => {
      setProgress(0);
      return applyForInternship(
        slug,
        jobId,
        {
          full_name: values.full_name.trim(),
          phone: normalizedPhone(values.phone),
          email: normalizedEmail,
          email_verification_token: input.token,
        },
        input.resume,
        setProgress,
        await collectSystemInfo(),
      );
    },
    onSuccess: setResult,
    onError: (err) => handleError(err, "Unable to submit your application. Please try again."),
  });

  const busy = sendCode.isPending || verify.isPending || submit.isPending;

  function handleSendCode() {
    if (busy) return;
    setFormError(null);
    const problem = emailError(values.email);
    if (problem) {
      showErrors({ email: problem });
      return;
    }
    setErrors((current) => ({ ...current, email: undefined, code: undefined }));
    sendCode.mutate(normalizedEmail);
  }

  function handleVerify() {
    if (busy || retryWait.waiting) return;
    setFormError(null);
    if (code.length !== 6) {
      showErrors({ code: "Enter the 6-digit code from the email." });
      return;
    }
    verify.mutate(normalizedEmail);
  }

  function selectResume(file: File | null) {
    const problem = file ? resumeFileError(file) : null;
    setErrors((current) => ({ ...current, resume: problem ?? undefined }));
    setResume(file && !problem ? file : null);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || retryWait.waiting) return;
    setFormError(null);
    const next: Partial<Record<Field, string>> = {};
    const nameProblem = fullNameError(values.full_name);
    const emailProblem = emailError(values.email);
    const phoneProblem = phoneError(values.phone);
    if (nameProblem) next.full_name = nameProblem;
    if (emailProblem) next.email = emailProblem;
    if (phoneProblem) next.phone = phoneProblem;
    if (!emailProblem && !verified) next.code = "Verify your email address before submitting.";
    if (!resume) next.resume = errors.resume ?? "Please attach your resume as a PDF.";
    if (Object.keys(next).length > 0 || !resume || !verification) {
      showErrors(next);
      return;
    }
    setErrors({});
    submit.mutate({ token: verification.token, resume });
  }

  if (result || refusal) {
    return (
      <div ref={outcomeRef}>
        {result ? (
          <ApplicationOutcome result={result} careersHref={`/org/${slug}?view=internships`} />
        ) : refusal?.locked ? (
          <ReapplyRestricted message={refusal.message} eligibleFrom={refusal.eligibleFrom} />
        ) : (
          <AlreadyRegistered message={refusal?.message ?? ""} />
        )}
      </div>
    );
  }

  const issues: FormIssue[] = FIELD_LABELS.flatMap(([field, label]) => {
    const message = errors[field];
    return message ? [{ fieldId: ids[field], label, message }] : [];
  });

  return (
    <section className="card apply-card" aria-labelledby="apply-title">
      <h2 id="apply-title">Apply for this internship</h2>
      <p className="muted apply-intro">
        Fields marked <span className="required-mark">*</span> are required.
      </p>
      <form className="apply-step-body" onSubmit={handleSubmit} noValidate>
        <FormErrorSummary ref={summaryRef} issues={issues} />

        <FormField id={ids.full_name} label="Full name" message={errors.full_name}>
          <input
            {...fieldAria(ids.full_name, errors.full_name)}
            required
            autoComplete="name"
            value={values.full_name}
            onChange={(e) => set("full_name", e.target.value)}
            disabled={submit.isPending}
          />
        </FormField>
        <FormField id={ids.email} label="Email address" message={errors.email}>
          <input
            {...fieldAria(ids.email, errors.email)}
            type="email"
            required
            maxLength={320}
            autoComplete="email"
            value={values.email}
            onChange={(e) => set("email", e.target.value)}
            disabled={busy}
          />
        </FormField>
        <FormField id={ids.phone} label="Mobile number" message={errors.phone}>
          <PhoneInput
            id={ids.phone}
            value={values.phone}
            onChange={(next) => set("phone", next)}
            invalid={Boolean(errors.phone)}
            describedBy={errors.phone ? `${ids.phone}-message` : undefined}
            disabled={submit.isPending}
          />
        </FormField>

        {verified ? (
          <p className="verify-status verify-status-ok" role="status">
            <Icon name="check" size={15} /> Email verified: {verification.email}
          </p>
        ) : codeSent ? (
          <>
            <p role="status">
              {deliveryConfirmed ? (
                <>
                  We sent a 6-digit code to <strong>{codeSentTo}</strong>. Check your spam folder if it doesn't arrive.
                </>
              ) : (
                <>
                  We couldn't confirm that your code was sent to <strong>{codeSentTo}</strong>. If it doesn't arrive,
                  request a new one.
                </>
              )}
            </p>
            <FormField id={ids.code} label="Verification code" message={errors.code}>
              <input
                {...fieldAria(ids.code, errors.code)}
                className="verify-code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, ""));
                  setErrors((current) => ({ ...current, code: undefined }));
                }}
                onKeyDown={(e) => {
                  // Enter here verifies the code; it must not submit the application.
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  handleVerify();
                }}
                disabled={busy}
              />
            </FormField>
            <div className="apply-actions apply-actions-start">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleVerify}
                disabled={busy || code.length !== 6 || retryWait.waiting}
              >
                {verify.isPending ? <Spinner label="Verifying…" /> : "Verify email"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleSendCode}
                disabled={busy || resendIn > 0 || retryWait.waiting}
              >
                {sendCode.isPending ? (
                  <Spinner label="Sending…" />
                ) : resendIn > 0 ? (
                  `Resend code in ${resendIn}s`
                ) : (
                  "Resend code"
                )}
              </button>
            </div>
          </>
        ) : (
          <div className="field">
            <button
              {...fieldAria(ids.code, errors.code, "We'll email you a 6-digit code.")}
              type="button"
              className="btn btn-ghost"
              onClick={handleSendCode}
              disabled={busy || retryWait.waiting}
            >
              {sendCode.isPending ? <Spinner label="Sending…" /> : "Send verification code"}
            </button>
            {errors.code && (
              <p id={`${ids.code}-message`} className="field-message" role="alert">
                {errors.code}
              </p>
            )}
            <span id={`${ids.code}-hint`} className="field-hint">
              We'll email you a 6-digit code.
            </span>
          </div>
        )}

        <FormField id={ids.resume} label="Resume" hint={RESUME_HINT} message={errors.resume}>
          {resume ? (
            <div className="file-selected">
              <Icon name="notes" size={14} />
              <span className="file-selected-name" title={resume.name}>
                {resume.name}
              </span>
              <span className="file-selected-size">{formatFileSize(resume.size)}</span>
              <button
                type="button"
                className="chip-remove"
                onClick={() => selectResume(null)}
                aria-label={`Remove ${resume.name}`}
                disabled={submit.isPending}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          ) : (
            <input
              {...fieldAria(ids.resume, errors.resume, RESUME_HINT)}
              type="file"
              required
              accept=".pdf,application/pdf"
              onChange={(e) => selectResume(e.target.files?.[0] ?? null)}
            />
          )}
        </FormField>

        {submit.isPending && (
          <div className="apply-processing" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>
              {progress < 1
                ? `Uploading your resume… ${Math.round(progress * 100)}%`
                : "Submitting your application. This can take up to a minute — please keep this page open."}
            </span>
          </div>
        )}
        {shownFormError && <Alert>{shownFormError}</Alert>}
        <div className="apply-actions apply-actions-end">
          <button type="submit" className="btn btn-primary" disabled={busy || retryWait.waiting}>
            {submit.isPending ? (
              <Spinner label="Submitting…" />
            ) : (
              labelWithWait("Submit application", retryWait.remaining)
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
