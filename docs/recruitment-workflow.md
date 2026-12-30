# Recruitment Workflow

**Implementation status:** The `Application` status model below (§ 2) is
implemented exactly as specified, in `backend/app/workflows/
application_workflow.py`, and is what actually gates every status change in
the app (recruiter-triggered and assessment-triggered alike — see
`app/services/assessment_public_service.py`). `AssessmentInvitation.status`
is a separate, simpler enum (`SENT/STARTED/SUBMITTED/EXPIRED/CANCELLED`)
with its transitions handled directly in `app/services/assessment_service.py`
and `assessment_public_service.py`, not by a dedicated
`invitation_workflow.py` module (that split wasn't warranted at this size —
see `app/models/assessment.py`'s docstring for the full list of
simplifications from the original assessment design). § 5 ("Candidate
portal flow") describes a self-service candidate account that does not
exist yet — see `docs/ai-screening.md`/`docs/assessment.md`/
`docs/campus-hiring.md` implementation-status notes for what candidates
actually get today (an anonymous public apply flow and token-based
assessment links, no login). The anonymous apply flow — email verification,
one-profile-per-person identity rules, submission-time AI screening and HR
override/matching — is § 6.

## 1. Why a workflow module, not scattered status checks

`Application.status` is a finite-state value with rules about which
transitions are legal and who/what can trigger them. Per `CLAUDE.md` § 2
("Workflow state != ad hoc strings"), these rules live in one place:

- `backend/app/workflows/application_workflow.py`

It defines an explicit transition table (`{current_status: {allowed_next
statuses}}`) and a single `transition(application, to_status, actor, reason)`
function that: validates the transition is legal, writes the new status,
and appends an `ApplicationStatusHistory` row — so no call site can move an
application into an invalid state or skip the history write.

Applications that belong to a recruitment program get extra gates on top of
the table (verified institution + eligibility review, passing selection
test, recorded interview outcomes, accepted offer), checked by
`app/workflows/program_workflow.py::check_application_transition` on every
status change — see `docs/programs.md` § 4.

## 2. Application status model

```
APPLIED
  → UNDER_REVIEW
  → REJECTED
  → AI_SCREENED_OUT          (system only — submission-time AI screening, § 6)

AI_SCREENED_OUT
  → UNDER_REVIEW             (HR override — reason required, audited)
  → REJECTED                 (HR confirms the screen-out)

UNDER_REVIEW
  → SCREENING
  → REJECTED

SCREENING
  → ASSESSMENT_INVITED       (if an assessment is required for this pipeline)
  → SHORTLISTED              (if no assessment required)
  → REJECTED

ASSESSMENT_INVITED
  → ASSESSMENT_STARTED
  → REJECTED                 (e.g. invitation expired without action — recruiter decision, not automatic)

ASSESSMENT_STARTED
  → ASSESSMENT_COMPLETED
  → REJECTED

ASSESSMENT_COMPLETED
  → SHORTLISTED
  → REJECTED

SHORTLISTED
  → INTERVIEW
  → REJECTED

INTERVIEW
  → SELECTED
  → REJECTED

SELECTED
  → HIRED

REJECTED, HIRED   (terminal)
```

Notes:

- `ASSESSMENT_STARTED`/`ASSESSMENT_COMPLETED` are driven by the assessment
  domain (see `docs/assessment.md`) calling into the workflow module when an
  invitation's `CandidateAttempt` starts/submits — the application workflow
  does not know about assessment internals, it only receives a
  transition request.
- Interview scheduling/feedback is out of scope for the initial phases
  (tracked as a future domain); `INTERVIEW` is a status the recruiter moves
  an application into/out of manually for now.
- `REJECTED`/`HIRED` are terminal — no code path transitions out of them. A
  mis-rejection is corrected by recruiter override (explicit, audited,
  permission-gated), not by "un-terminal-izing" a state silently.
- **`WITHDRAWN` was removed (ZPHIREX platform overhaul):** the platform no
  longer distinguishes a candidate-initiated withdrawal from a recruiter
  rejection — every prior `WITHDRAWN` application became `REJECTED`, and the
  value no longer exists in the enum (application code or database). `HIRED`
  was added as the new outcome after `SELECTED`, matching the product's
  "Selected → Hired" flow.
- **`AI_SCREENED_OUT` is advisory, never final, and system-only.** It is in
  `SYSTEM_ONLY_TARGETS`: only the automatic submission-time screening
  (`actor_user_id=None`) can set it — a person asking for it gets a 409. It
  is deliberately distinct from `REJECTED`. Moving out of it to anything but
  `REJECTED` is an *AI override* (`POST /recruiter/applications/{id}/ai-override`,
  or a normal status change): a reason is mandatory (422 `reason_required`
  otherwise) and an `AI_SCREENING_OVERRIDDEN` activity is recorded with it.
- **`ApplicationSource.HR_MATCH`** marks an application HR created by
  matching an existing candidate to another job (§ 6). It is a source, not a
  status: the new application starts at `APPLIED` like any other.

## 2a. Interviews

`application_interviews` (`app/models/interview.py`,
`app/services/interview_service.py`, migration `5e6f70819203`) records each
interview round of any application: stage, scheduled time, duration,
location/link, interviewer, status (SCHEDULED → COMPLETED / CANCELLED /
NO_SHOW), the interviewer's outcome (PASS / FAIL / ON_HOLD), an optional
1–5 rating and staff-only feedback.

- Only a SHORTLISTED or INTERVIEW application can have an interview
  scheduled; scheduling the first one moves SHORTLISTED → INTERVIEW through
  `change_status`, so every gate (including a program's passed-test gate)
  applies.
- One SCHEDULED interview per stage at a time (partial unique index).
- The outcome is recorded once (feedback required unless PASS) by the
  assigned interviewer or an `interview.manage` user; corrections are a new
  interview. Cancelling needs a reason.
- **An outcome is advisory input — it never changes the application
  status.** Selecting or rejecting stays an explicit status change.
- Feedback is returned only to `interview.manage` users and to the
  interviewer who wrote it; the activity log records the outcome, not the
  feedback text.
- API: `GET/POST /api/v1/recruiter/applications/{id}/interviews`,
  `POST …/{interview_id}/outcome`, `POST …/{interview_id}/close`.
- Times must carry a timezone (e.g. `…Z`); a naive time is refused (422).
- Assigning an interviewer (other than yourself) creates an in-app
  `INTERVIEW_ASSIGNED` notification for them, linking to the application —
  in the same transaction as the interview. No email is sent automatically.
- The candidate is invited with the existing Interview Invitation email
  template (manual composer).
- UI: the **Interviews** card on every application page (and inside a
  program participant's panel, with the program's stages), driven by the
  `viewer_permissions` returned with the list
  (`GET …/interviews` → `{items, viewer_permissions}`).

## 3. Candidate-visible projection

Candidates never see the raw internal status enum value or history reasons.
The candidate API maps internal status to a small, stable public vocabulary:

| Internal status | Candidate sees |
|---|---|
| APPLIED, UNDER_REVIEW | "Application Submitted" |
| SCREENING | "Under Review" |
| ASSESSMENT_INVITED, ASSESSMENT_STARTED | "Assessment Pending" |
| ASSESSMENT_COMPLETED | "Assessment Completed" |
| SHORTLISTED | "Shortlisted" |
| INTERVIEW | "Interview" |
| SELECTED | "Selected" |
| REJECTED | "Not Selected" |
| HIRED | "Hired" |

This mapping lives in the candidate-facing schema/serializer, not in the
workflow module itself — the workflow module's vocabulary is the operational
truth; the candidate projection is a presentation concern.

**Not implemented yet** — there is no candidate portal API (§ 5), so no
status is shown to candidates after they apply, and the table above has no
row for `AI_SCREENED_OUT` yet. After applying (§ 6) the candidate sees only a
neutral "Application Submitted" confirmation, identical whatever the AI
decided; the apply response carries no screening outcome at all. The only
place the screening result reaches the candidate is the welcome email, whose
variant depends on it. Neither the screen nor the email ever names the
internal status, the AI, its score or its reasoning.

## 4. Normal recruitment flow

```
Job created → requirements defined → sourcing/candidate application →
resume upload → resume parsing (Phase 5) → AI-assisted screening (Phase 6) →
recruiter review → assessment (optional) → interview → decision → reports
```

Sourcing is not a distinct backend entity in the initial phases — it is a
recruiter-portal view over candidates/applications filtered by `source` and
by "not yet applied" status, plus manual candidate add. If sourcing grows
dedicated needs (outreach sequences, external sourcing integrations), it
becomes its own domain at that point rather than being speculatively modeled
now.

## 5. Candidate portal flow

```
Browse public jobs → job details → Apply → register/login → complete profile →
upload resume → submit application → view status → (assessment if invited) →
interview → final decision
```

The "Apply" action from a public job detail page, if the visitor isn't
authenticated, routes through candidate register/login and returns to
complete the application — the Job the candidate was applying to is
preserved across that redirect (client-side state), not silently dropped.

## 6. Candidate intake (self-service application) — implemented

What a candidate actually does today, with no account: apply from the public
careers site, or from a campus drive link (`docs/campus-hiring.md` § 3).
Both entry points run the same code, `app/services/public_application_service.py`,
so the identity rules below are identical for both.

```
1 Your details (name, email, mobile) + early "already applied?" check →
2 Verify (email one-time code) → draft opened (identity checks run here) →
3 Professional background → 4 Education: JD-specific qualification +
  mandatory academic document, AI consistency check → 5 Resume →
6 Review & submit → identity check again (one profile per person) →
Candidate + Application + resume COMMITTED → AI screening against the job →
MATCH / AI unavailable: APPLIED; NOT_MATCH: AI_SCREENED_OUT (kept, HR can
override) → welcome email (both outcomes)
```

**Progressive flow, server-side draft.** The careers site and campus drive
links collect the application step by step
(`frontend/src/features/careers/JobApplicationForm.tsx`; backend
`app/services/application_draft_service.py`, routes
`app/api/v1/public/apply_flow.py`). Step 1 asks only for full name, email
and mobile number (with a country code). The code is sent as soon as they
are valid. Once it is verified, an `ApplicationDraft` is opened (or
resumed — one OPEN draft per organization, email and job). Every later step
is saved into it, and every draft request must carry the verification
token, so the draft is only reachable by whoever proved the email. A draft
is **not** an Application, so nothing incomplete is ever treated as
submitted. The final submission builds the Application from what the
server validated at each step. The browser sends only the resume and the
optional 10th marks card. Going back to edit is free. Changing the email
needs a new verification (and a new draft). Changing the qualification or
specialization resets the document check. A JD that changed since the Education
step is re-checked at submission (409 `education_recheck_required` if the
selection is no longer eligible); the selection is re-validated on every
submit, not only when the JD changed. Expired drafts are removed with their
document by `python -m app.cli purge-expired-drafts`
(`APPLICATION_DRAFT_TTL_DAYS`, default 14; schedule it). A recruitment
program keeps its one-request form (with its own education declaration),
shown in the same shorter steps without the Education step.

**Education — JD-specific qualifications.** Jobs have no structured
qualification fields, so the job's own description + eligibility criteria
are read by AI (`app/services/education/job_qualification_service.py`). The
AI maps them onto a fixed qualification vocabulary
(`app/services/education/catalog.py`: diploma, bachelor's, master's and
doctorate degrees, grouped into families). The result is cached in
`job_qualification_profiles` per JD version (a hash of the text), so the AI
runs once per JD edit, not once per candidate. Deterministic rules on top
of the AI's reading:

- the Education step only ever offers the platform's **offered list**
  (`catalog.OFFERED_KEYS`, currently **M.Tech** and **Ph.D.**): all of it
  when the JD doesn't restrict, otherwise only the JD's eligible
  qualifications within it. A JD whose eligible qualifications are all
  outside the list (e.g. "B.Tech only") offers nothing and the step says so.
  The full vocabulary is still used to read JDs and uploaded documents
  (so a B.Tech marks card is still recognized as one). The offered list is
  computed when read, never cached, and the server accepts only it;
  widening it (e.g. per-job recruiter configuration later) changes this
  set, not the vocabulary;

- nothing below the stated minimum level is offered;
- related higher qualifications of the same family are added (for an
  M.Tech requirement, the Ph.D. — the doctorate relates to every family)
  unless the JD restricts to exactly the listed degrees. That restriction
  is honoured only when the requirement the AI quoted actually says so
  ("only", "exclusively", "strictly", "not eligible", "need not apply",
  "no Ph.D.", …): a JD that merely names a degree or branch ("M.Tech in CSE
  required") keeps the Ph.D. eligible even if the AI flagged it as
  exact-only (`_states_exact_degrees`, rules version 4);
- a field of study the JD makes mandatory never narrows the choice (see
  the specialization category below): when the candidate's specialization
  (older records) or, without one, specialization category doesn't
  deterministically match one of the JD's fields, the submitted
  application is flagged for HR (`eligibility_review_required` +
  `QUALIFICATION_REVIEW_REQUIRED` activity), never refused.

**Education — specialization category (free text).** After the
qualification the candidate types a **specialization category** in a
plain text field ("Enter your specialization category") — there is no
dropdown or suggestion list of predefined categories. It is required and
accepts any value: the server trims it, rejects empty or whitespace-only values,
and caps it at **100** characters — the same limit in the form, the API
schema (`specializations.CATEGORY_MAX_LENGTH`) and the database column.
What the candidate typed is stored as typed (trimmed), never replaced by a
catalogue value.

The Education step **no longer has a Specialization field.** The
specialization is optional in the API: new applications store none (and so
no `branch`); a value an older draft or client sends is still trimmed and
capped at **150** characters (`SPECIALIZATION_MAX_LENGTH`), and an older
draft's value is carried through the form unchanged. Historical
applications keep their specialization and HR still sees it.

The catalogue in `app/services/education/specializations.py` (seven
categories, stable keys, display labels, still served by
`qualification-options`) is not offered to the candidate in the form; it
recognises a catalogue
specialization when matching a JD's field of study, and resolves **legacy
records**: drafts, applications and verification runs saved before
free-text entry hold catalogue keys (`CS_IT`, `AI_ML`, …), which are shown
as their labels; they are not rewritten. When there is a specialization
(older records) it is what the academic-document check compares the
document's branch against; without one the check has no branch to compare
and checks the qualification only (unchanged, as are M.Tech / Ph.D.
eligibility). For the JD field-of-study match below, the specialization is
used when present, otherwise the specialization category. The values are
stored per application (`applications.education_qualification_key`,
`education_specialization_category`, `education_specialization`) and on
each `EducationVerificationRun`, and HR sees them on the application's
Education card. Migration `3a4b5c6d7e8f` widened the two specialization
columns on both tables from 50 to 100 / 150 characters (metadata-only;
existing rows untouched; a downgrade truncates longer values to 50).

**Supporting document instruction.** The Education step shows, for every
qualification: "Upload your final-year (or consolidated) marks card,
provisional certificate or degree certificate for ME/MS/M.Tech/MSc/PhD.
PDF, PNG, JPG, up to 5 MB." The file rules it states are the ones enforced
(`validation.ts` and the server); the qualification's `document_hint` is
still used by the AI check's messages.

**Matching a JD's field of study** (`specializations.match_field_of_study`,
deterministic, never AI). The JD field is split into its alternatives ("/",
",", "or") and both sides are normalized (case, punctuation, "&" = "and",
"Engg." = "Engineering", "and"/"of"/"in" ignored, simple plurals,
"C.S.E." = "CSE"). An alternative matches when it equals the
specialization's label or one of its known equivalent names
(`EQUIVALENT_NAMES`: CSE/CS/Computer Science, IT, ECE/EnTC, EEE/EE, AI/ML,
VLSI, …), or one contains the other as whole words ("Computer Science"
matches "Computer Science and Engineering"; "B.Tech in CSE" matches CSE).
Deliberately not matched — flagged for HR instead: related-but-different
fields (Robotics vs Mechanical, Aeronautical vs Aerospace), ambiguous
abbreviations ("ME", "CE"), and fields made only of generic words
("Engineering", "Technology", "any related field").

**What HR sees** (application → Education card): the highest
qualification, specialization category and specialization ("—" for new
applications, which have none); the job's field of study as recorded at
submission ("required" when the JD made it mandatory) and whether it
matched; and, for a flagged application, each reason in plain language
("The job requires Mechanical Engineering, and the selected specialization
category (“Computer Science & Information Technology”) couldn't be matched
to it automatically."; older records name the specialization instead). Each reason is also a `QUALIFICATION_REVIEW_REQUIRED`
activity. Applications flagged before reasons were stored show a generic
notice.

The job is restricted only when the JD clearly *requires* a qualification
(not "preferred") with confidence ≥ 0.6. When restricted, the candidate is
shown the minimum qualification and the eligible options. An ambiguous JD,
a "preferred" one or an AI outage never invents a rule: the default list
is offered. When the requirements were *ambiguous* (a stated requirement
the AI couldn't resolve confidently, or the AI was unavailable), the
submitted application gets `eligibility_review_required = true` and a
`QUALIFICATION_REVIEW_REQUIRED` activity, so HR checks eligibility against
the JD. A JD that states no qualification, or only a preferred one, isn't
ambiguous and isn't flagged.

**Education — the academic document check.** A marks card or certificate
is mandatory (PDF/PNG/JPG, up to `MAX_ACADEMIC_DOCUMENT_SIZE_MB`, extension
*and* file signature checked). It is stored like resumes. The AI (Gemini
reads the file itself; Groq falls back for PDFs with a text layer) reports
what the document appears to show. `app/services/education/document_check.py`
decides the outcome from those structured fields only, so a document
can't talk its way into a match.

The check is **advisory: no outcome ever blocks the candidate.** Uploading
and storing the file is one operation; the AI check is a separate, optional
one, and its result never undoes a successful upload. A failed *upload*
(wrong type, too large, bad signature, storage error) is still refused and
nothing is reported as uploaded.

- **MATCH**: consistent with the selected qualification and the job. The
  document is marked **AI verified** and the candidate continues.
- **MISMATCH**: a confident, specific inconsistency (an M.Tech selected but
  a B.Tech record uploaded, a school record, a different branch, a
  non-academic file). The document is kept, sent to **manual
  verification**, and the candidate continues, seeing exactly: "Your
  document has been uploaded successfully. Our recruitment team will review
  it manually. You can continue with your application."
- **UNCLEAR**: illegible, low confidence, or the name on the document
  doesn't match. Kept, manual verification, the candidate continues.
- **FAILED**: the AI was unavailable, timed out, errored or answered
  invalidly (or the per-draft check limit was reached). Kept, manual
  verification, the candidate continues.

Drafts left blocked by the earlier (blocking) check are moved to manual
review when the candidate continues.

Every attempt is an `EducationVerificationRun` (history, never overwritten;
outcome and reason code recorded; at most `MAX_EDUCATION_CHECKS_PER_DRAFT`
per draft). The submitted application records
`education_verification_status`: `VERIFIED` or `MANUAL_REVIEW`. A
`MANUAL_REVIEW` application gets an `EDUCATION_MANUAL_REVIEW_REQUIRED`
activity. On the application page HR sees the academic document as **AI
verified**, **Manual verification required** (with a plain-language reason
built from the stored outcome and reason code — e.g. "AI identified a
possible document mismatch", "AI could not confidently classify the
document", "AI verification service was unavailable", "AI classification
failed" — never an error detail) or **Not uploaded**, with the filename,
size, upload time and the existing authorized View / Download. This needs
no schema change: the state is derived from
`education_verification_status` and the latest run. This is a consistency
check, never a claim that a document is genuine.

**1. Email verification (required).** The candidate asks for a 6-digit code
and then confirms it. Confirming it returns a short-lived verification token,
which every later step must send back. The browser never holds a
"verified" flag of its own. Everything is enforced server-side in
`app/services/email_verification_service.py`, and its state is stored in the
tenant-scoped `email_verifications` table. In the form, a valid code moves
the candidate straight on to the professional background step (there is no separate
"verified" screen); a wrong or expired code keeps them on the verification
step with the server's message:

- the code is stored only as an HMAC keyed with the server secret, and the
  token only as its SHA-256. Neither is ever stored in plain text;
- a code expires (`EMAIL_OTP_TTL_MINUTES`) and allows a limited number of
  wrong guesses (`EMAIL_OTP_MAX_ATTEMPTS`), after which a new code is needed;
- resending has a cooldown (`EMAIL_OTP_RESEND_COOLDOWN_SECONDS`), and each
  email address has an hourly send cap (`EMAIL_OTP_MAX_SENDS_PER_HOUR`);
- the token expires (`EMAIL_VERIFICATION_TOKEN_TTL_MINUTES`) and is bound to
  one organization and one email address. It is used up by a successful
  submission, and also by a submission blocked as a duplicate, so it can't
  be replayed to test other mobile numbers;
- per-IP budgets apply in front of all of this
  (`PUBLIC_OTP_REQUEST_LIMIT_PER_WINDOW`, `PUBLIC_OTP_VERIFY_LIMIT_PER_WINDOW`,
  `PUBLIC_APPLY_LIMIT_PER_WINDOW`, per 10-minute window, per instance).

**0. Early "already applied" check.** As soon as the candidate has typed a
plausible email or mobile number, and has paused typing (400 ms debounce),
the form calls `POST .../applicant-status` (`/campus-drive/{token}/applicant-status`
for a drive link). The body is `{email?, phone?, job_id?}`, and the response
is only `{"already_applied": true|false}`
(`public_application_service.has_already_applied`). It's `true` when the
profile that email or mobile number belongs to:

- has an earlier application and no reapply permission: still inside the
  reapply window, with no HR grant (§ 3a, unchanged), for **any** job;
- already applied for this very job (one application per job); or
- was removed.

In that case the form shows "You have already applied." next to a disabled
Continue, and the candidate never reaches the code, resume or submit steps.
The backend enforces the same rule on its own. A code request for a blocked
email gets 409 `already_applied` with the same message, and no code is sent.
Verification, the precheck and the submission keep all their own checks. A
caller who hasn't verified the email learns nothing beyond that yes/no:
there's no name, date, job or reason. A returning candidate who *may* apply
gets their stored profile only in the verify response, after the code
checks out. The form uses it to fill in fields left blank, and never
overwrites what they typed. The check shares the
`PUBLIC_OTP_VERIFY_LIMIT_PER_WINDOW` per-IP budget.

Once the code is confirmed, the caller has proven they own the address, so a
remaining conflict is told at that point (for example 409 `already_registered`)
rather than after filling in the form.

**2. The form.** All of these are mandatory: full name (letters, spaces,
dots, hyphens and apostrophes; no length limit), email, mobile number, date
of birth (at least 16 years old), place of birth, languages known (1–15),
candidate type, current and preferred location, the qualification (the
Education step: qualification, specialization category and specialization, institution, year
of completion and the academic document; for a program, a free-text
qualification), and a resume. Optional: LinkedIn and GitHub URLs (validated
when given), 10th marks (percentage) and a 10th marks card (PDF/PNG/JPG, up
to 5 MB) — the card is candidate profile data, stored through the resume
storage abstraction and referenced from `candidates.tenth_marks_card_*`.
If the email already blocks a new application, the early check's "You have
already applied." appears directly below the Email field; nothing about the
existing profile (mobile number included) is shown before the one-time
code is verified, and the verified prefill then fills the stored mobile
number and marks into any field left blank. The database enforces the identity
part: `ck_candidates_verified_identity_complete` means a candidate with
`email_verified_at` set always has a phone, date of birth, place of birth and
at least one language. Recruiter-created candidates don't go through
verification, so for them these fields stay optional.

**3. Identity: one profile per person, one self-service application.**
Within an organization, a person is identified by email and by mobile
number. Mobile numbers are normalized to E.164 with `phonenumbers`
(`app/core/phone.py`). A number typed without a country code is read in
`DEFAULT_PHONE_REGION`, so "98765 43210", "09876543210" and "+91 98765-43210"
all count as the same person. The unique index `uq_candidates_org_phone` on
`(organization_id, phone)` enforces this. If either detail matches an
existing candidate, the submission is refused with a message that doesn't
say which detail matched and points to the organization's careers contact.
Nothing is created, and a `DUPLICATE_APPLICATION_BLOCKED` activity is
recorded on the existing profile for HR. Further roles also come from HR
(step 6).

**3a. The reapply window.** A candidate who has applied before may
self-apply again once `CANDIDATE_REAPPLY_COOLDOWN_MONTHS` (default 3)
calendar months have passed since their previous *self-service*
application. The rule lives in `app/services/reapply_service.py`:

- it reuses the same Candidate profile — no duplicate is created, and every
  previous application and its screening history is preserved;
- only self-service applications count. A candidate HR created, imported or
  matched to a role has no self-apply history and is never locked out by it;
- every self-service application counts whatever its status
  (`AI_SCREENED_OUT` included) and even if archived: the window is about
  when the person last applied, not how it went;
- inside the window the submission is refused with 409 `reapply_locked`,
  carrying `last_applied_at` and `eligible_from`. The candidate is told
  plainly when they can apply again. This is only ever raised to someone who
  has just verified their own email address, so naming their dates is safe;
- a `DUPLICATE_APPLICATION_BLOCKED` activity is recorded for HR, and the
  email verification token is used up, so it can't be replayed.

**HR override ("Grant Reapply Permission").** On the Candidates page, HR
(`candidate.reapply.grant`: ORG_ADMIN, RECRUITER) finds the candidate by
name, email or mobile (`GET /api/v1/recruiter/candidates/reapply-search`) and,
after a confirmation, calls `POST /api/v1/recruiter/candidates/{id}/grant-reapply`
(also offered on the candidate detail page). Only a candidate still inside
the window can be granted (409 `reapply_not_restricted` otherwise). The grant
permanently clears the candidate's **self-service** applications (careers
site and campus drive link) so the same email and mobile start over:
verification, resume upload, AI screening and a new reapply window.

- Deleted, per self-service application: the application; through ON DELETE
  CASCADE its status history, AI screening runs, assessment invitations
  (answers, monitoring events, invitation notifications) and notes on it;
  its resume rows (their embeddings cascade); every stored resume file no
  remaining resume row still points at; and the candidate's derived resume
  profile if it was built from one of those resumes (recomputed on demand).
- Kept: the Candidate profile; HR-created and HR-matched applications and
  any resume file they share (a shared file's embeddings are moved onto the
  surviving row); calendar events and match results (their application link
  is set to NULL); reapply grants; and the entire Activity log, plus a new
  `CANDIDATE_REAPPLY_PERMISSION_GRANTED` entry naming who granted it.
- One transaction: every delete and the activity are committed together,
  and stored files are removed only after that commit succeeds, so a
  failure part-way changes nothing. A file that can't be removed afterwards
  is logged, not surfaced (the rows are gone and the candidate can apply).

Single-use `CandidateReapplyGrant` rows written by the earlier "Allow
Reapply" action are no longer issued, but any still open are honoured: the
next self-service application spends one (`used_at`,
`used_by_application_id`, `CANDIDATE_REAPPLY_GRANT_USED`). `GET
.../reapply-status` reports the window and any open grant.

**4. Commit first, then screen.** The candidate, application and resume are
committed *before* the AI call and before any email. A slow or failed model,
or a failed email, can never lose an application.

**5. Submission-time AI screening.** The resume is screened against the
job's description by the configured `LLMProvider` (`docs/ai-screening.md`).
The `ScreeningRun` records `decision` (`MATCH` / `NOT_MATCH`) and the
`matched_requirements` / `missing_requirements` lists.

- `MATCH`: the application stays `APPLIED` for recruiter review, and the
  candidate gets the standard welcome email.
- `NOT_MATCH`: the system moves it to `AI_SCREENED_OUT` (§ 2). It is kept
  and visible to HR, and the candidate gets the "not eligible for this
  particular position" version of the welcome email.
- Either way the portal shows the same "Application Submitted" confirmation;
  the decision is never shown on screen.
- AI unconfigured or failing: the application stays `APPLIED` and an
  `AI_SCREENING_FAILED` activity is recorded. A failure never screens anyone
  out; a person decides.

In every case the candidate gets a welcome email. The screened-out version
says the profile isn't eligible for this particular role and is retained for
others. Neither version mentions AI, a score or reasons. Both use the
organization's `careers_contact_email` as reply-to and contact address,
when one is set. A failed email is recorded as an activity and never undoes
the application.

**6. HR decisions.**

- *Override:* `POST /api/v1/recruiter/applications/{id}/ai-override`
  (`application.status.change`, reason required) moves an `AI_SCREENED_OUT`
  application to `UNDER_REVIEW`. HR can instead confirm it as `REJECTED`.
- *Match to another job:* `POST /api/v1/recruiter/candidates/{id}/job-matches`
  (`application.create`) creates a *new* `HR_MATCH` application for the same
  candidate. The candidate's latest resume is attached to it, and the job
  must be `OPEN`, `DRAFT` or `ON_HOLD`. The original application is left
  untouched, and matching the same job twice returns 409.
- *History:* `GET /api/v1/recruiter/candidates/{id}/history` (needs both
  `candidate.read` and `screening.read`) returns every application, flagging
  the original one, with its screening runs and an activity timeline.
- *Add a resume + applying role:* `POST /api/v1/recruiter/candidates/{id}/applications`
  (`application.create`, multipart: `job_id`, `resume`, `run_screening`)
  creates a `RECRUITER_ADDED` application and runs the same AI screening
  gate a self-service submission gets — MATCH stays `APPLIED` for review,
  NOT_MATCH becomes `AI_SCREENED_OUT`, an AI failure leaves it `APPLIED`.
  It composes the existing pieces (`application_service.create_application`,
  `resume_service.save_resume`, `public_application_service.screen_new_application`)
  rather than duplicating them. If the candidate already has a resume-less
  application for that role, the resume is filled in there instead of a
  second one being created. No candidate OTP is involved: HR is
  authenticated staff acting within their own organization, and because the
  application is not self-service it never touches the reapply window.

All of these endpoints are tenant-scoped. An id from another organization
returns 404, exactly like an id that doesn't exist.

**7. Careers contact.** `organizations.careers_contact_email` is the
recruitment team's public contact address. Only a SUPER_ADMIN sets it
(`PATCH /api/v1/admin/organizations/{id}`; `null` un-publishes it). It is
published through `GET /api/v1/public/organizations/{slug}`, and it is never
hardcoded.

### 6a. Internship applications (one page)

A job of type `INTERNSHIP` doesn't use the step-by-step flow above. Its page
shows one short form
(`frontend/src/features/careers/internships/InternshipApplicationForm.tsx`):
full name, email with the one-time code, mobile number, a PDF resume and
the marksheet of the applicant's highest relevant qualification (PDF, PNG or
JPG), all required and sent in one request to `POST .../jobs/{job_id}/internship-application`
(`app/services/internship_application_service.py`). There is no draft, and
no background or education details are asked for. The endpoint refuses (404) any job
that isn't an internship, so it can't be used to skip another role's
questions.

Everything after that is the shared submission
(`public_application_service.submit_application`): the same email
verification, identity, one-application-per-job and reapply rules, resume
checks and storage, AI screening, confirmation email and recruiter
pipeline. A returning candidate's name and mobile number are updated; the
rest of their profile is kept.

**One page, revealed in parts.** The form starts with the contact details
and the one-time code; the marksheet appears once the email is verified, the
resume once the marksheet is accepted, and the submit button once both files
are valid. Changing the verified email hides what follows until the new one is
verified; details and files are kept. This is presentation only: the
submission enforces everything again.

**Marksheet check.** When the file is chosen
(`POST .../internship-application/marksheet-check`, needing the verified email)
and again at submission, the AI identifies the *type* of document only
(`app/services/education/marksheet_check.py`); marks, qualification and
eligibility are never judged:

| AI's answer | Applicant | Recruiter sees |
|---|---|---|
| Marksheet | Accepted | "Identified as a marksheet" |
| Aadhaar, PAN, other ID, resume or unrelated, confidence ≥ 0.85 | Asked for a marksheet instead (`marksheet_unrelated_document`); their verification stays valid | — |
| Unrelated with less confidence, a certificate, or uncertain | Accepted | "Manual verification required", with the reason |
| AI unavailable, failing or slower than 40 s | Accepted, told nothing about it | "Manual verification required", with the reason |

An accepted file's result is remembered by its content for two hours in the
server process, so submitting the same file gets the same answer without
another AI call; if it is gone, the file is checked again. The check stores
nothing: at submission the file is stored as the application's `academic_documents` row and the
result as an `education_verification_runs` row, so the Education documents
card (View / Download), tenant isolation, deletion and storage diagnostics
are the existing ones. `applications.education_verification_status` stays
NULL: no qualification was checked.

A new profile has no date/place of birth or
languages, so its `email_verified_at` column stays NULL (`docs/database.md`);
recruiters still see the email as verified, from the recorded verification. A campus drive link keeps the full flow, whatever
its job's type.

## 7. Deleting candidates and applications — implemented

HR deletion is **permanent** (`app/services/candidate_deletion_service.py`).
It replaced an earlier soft-delete that only stamped `deleted_at` on the
candidate and left every application — with its resume, files, screening and
notes — in the pipeline.

| HR action | Result |
| --- | --- |
| Delete a candidate | The candidate and **all** of their applications, however many. |
| Delete an application that is the candidate's only (active) one | The application **and** the candidate. |
| Delete one of several applications | Only that application and data belonging to it alone. The candidate profile and other applications are kept. |

**Removed with an application:** the application; through ON DELETE CASCADE
its status history, AI screening runs, assessment invitations (answers,
results, monitoring events, invitation notifications), notes, academic
documents and education checks; explicitly its resume rows, interviews,
campus-affiliation verifications, AI match results computed for it, calendar
events linked to it (with their reminder notifications), the apply-flow draft
it was submitted from, and "interview assigned" notifications naming it.

**Removed with a candidate, additionally:** the candidate row and (CASCADE)
candidate-level notes, AI match results, resume embeddings and derived resume
profile; explicitly calendar events linked to the candidate, reapply grants,
unsubmitted apply-flow drafts under their email, email-verification state and
the 10th-marks-card file.

**Audit log (Activity).** Every entry is kept — action, actor, time, entity
ids, reason — because it is the organization's record of who did what. When
a candidate is deleted, their name, email and mobile number are redacted from
the text of: entries about them or any of their applications; entries about
calendar events / notes removed with them (the staff-typed title is replaced
by `[removed with a deleted candidate]`); entries about an application, event
or note removed earlier whose text names them; and any entry containing their
email or mobile (e.g. emails HR sent them). The `CANDIDATE_DELETED` entry
itself names no one. Deleting one of several applications leaves the audit
text alone — the person is still a candidate. Limitation: identifiers typed
by staff in some other form (a nickname, initials) can't be recognised.

**What else may still hold the person's details, and why it is kept:**

| Record | Personal data? | Why kept |
| --- | --- | --- |
| Campus-drive roster entry (`campus_drive_roster_entries`) | Email, name, roll number | The college's list for verifying a drive's applicants; it exists whether or not the student applied, and HR removes entries on the drive page. |
| Direct messages / announcements, Talk-to-Admin messages | Only if staff typed it | Staff-to-staff communication; free text can't be attributed reliably. |
| Program enrollment with agreement/financial records | Yes | Contractual and financial retention — the deletion is refused (below). |

**Refused — 409 `program_records_exist`.** An application enrolled in a
recruitment program cannot be deleted (nor its candidate) once the enrollment
has any of: a sent agreement, an uploaded agreement document, funding
proposals or decisions, training milestones, scholarship disbursements, fee
payments or internship records. The message names the program and the record
types, e.g. *This candidate can't be deleted. The candidate is enrolled in the
recruitment program "MTech/PhD Scholarship" (a sent agreement and fee
payments). These contractual and financial records must be kept, so nothing
was deleted.* `error.data.programs` lists `program_id`, `program_title`,
`application_id` and `record_types`. An enrollment with none of these records
is deleted with its application.

**Stored files** (resumes, academic documents, marks card) are removed only
after the database commit, and only when no remaining row references them —
an HR job match shares the original resume's file, so deleting one of the two
applications keeps the file (and moves the resume's embeddings onto the
surviving row). If removal fails, the deletion still succeeds and an ERROR log
`candidate_file_cleanup_failed` records `organization_id`, `candidate_id`,
`file_kind`, `storage_provider`, `storage_path` (opaque: `<org id>/<uuid>.ext`
or a GridFS id) and `error_type` — never a filename, name, email or the
exception text. Retry with
`python scripts/purge_legacy_soft_deleted.py retry-files --org-slug <slug> --file <provider>:<path> [--execute]`,
which removes a file only if nothing references it (dry run without
`--execute`).

**All or nothing:** one transaction; a failure part-way changes no row and
no file. The candidate row is locked so concurrent deletes of one
candidate's applications can't leave a candidate without applications.

### 7a. Rows archived by the earlier soft-delete

Candidates soft-deleted before this change still exist with `deleted_at` set,
and so do their applications; applications archived on their own likewise.
They are hidden from every list (the Applications list also excludes
applications of a soft-deleted candidate). Nothing removes them automatically.
`scripts/purge_legacy_soft_deleted.py` handles them per organization:

1. `dry-run` (default, read-only): every soft-deleted candidate with all their
   applications, and every archived application of an active candidate, by
   id; the related rows that would go; each stored file and whether another
   row shares it (kept if so); and any program records that block an item
   (that item is skipped). Ids only — no names, emails or filenames.
2. Take a PostgreSQL and a MongoDB/GridFS backup.
3. `execute --confirm-org <slug>`: purges each unblocked item with the same
   code as an HR deletion (actor: system), one transaction per item — a
   soft-deleted candidate with all their applications; an archived
   application on its own, never its (active) candidate.
4. Re-run `dry-run`: it should list only blocked items.

Such a person can only apply again if a Super Admin grants it on the
control center's Legacy Candidate Recovery page; they then get a new
profile and the archived one stays as it is (`control-center.md` § 2a).
