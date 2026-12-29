# Component & Module Inventory

A map of the codebase by area: what each module is for, what it talks to,
who may use it and where it is tested. Read [`developer-guide.md`](developer-guide.md)
first for how the layers fit together.

**Coverage.** Every backend API module, service, workflow, integration and
model is listed. On the frontend, every feature directory is listed with
its pages and main components; the modules added or changed for campus
institutions, the question bank, programs, grading and error handling are
described in more detail. Small presentational helpers (formatters,
icons, motion wrappers) are grouped rather than described one by one.
Paths are relative to `backend/` or `frontend/src/`.

---

## Backend

### API routers — `app/api/v1/`

Route handlers only authenticate, check the permission, parse input and
call a service. Base path `/api/v1/<audience>/…`.

| Module | Prefix | Permissions | Responsibility | Tests |
|---|---|---|---|---|
| `recruiter/auth.py` | `/recruiter/auth` | signed-in user | login, refresh (httpOnly cookie), logout, `me` | test_login, test_token_refresh, test_session_cookie |
| `recruiter/users.py` | `/users` | user.read/create/update | team accounts, roles, deactivate/delete | test_team_management, test_user_deletion |
| `recruiter/departments.py`, `employees.py` | `/departments`, `/employees` | department.*, employee.* | org chart and employee records | test_team_hierarchy, test_employee_ordering |
| `recruiter/jobs.py` | `/jobs` | job.* | job CRUD and status | test_jobs |
| `recruiter/candidates.py` | `/candidates` | candidate.*, application.create, screening.read | profiles (list rows carry resume-extracted `skills`; searched and paged in the database with `q`/`page`/`page_size`, plain list without paging params), history, HR job matches, resume+role intake, reapply grants | test_candidates, test_reapply_permission, test_candidate_list_skills, test_candidate_list_pagination |
| `recruiter/applications.py` | `/applications` | application.*, assessment.read | list/search/filter (incl. `campus_drive_id`, `institution_id`), detail, status changes, resume download, bulk resume export preview + download (`application.resume.export`), email; rows carry the submission details: location status, approximate city/state/country/coordinates (IP-derived) and `submission_system_info`, never an IP address | test_applications, test_application_search, test_resume_export_preview, test_resume_export_download, test_resume_export_permission_migration, test_application_submission_location |
| `recruiter/screening.py` | `/applications/{id}/screening` | screening.* | run/read AI screening | test_screening |
| `recruiter/assessments.py` | `/assessments` | assessment.read/manage/delete/grade | test CRUD, draft/publish, preview, invite/retest, file parse for the form, attempt review & manual grades | test_assessments, test_assessment_grading |
| `recruiter/question_bank.py` | `/question-bank` | question_bank.read/manage | categories, tags, questions, versions, candidate preview, status; **file import** (`/import/template`, `/import/preview`, `/import`) | test_question_bank, test_question_bank_import |
| `recruiter/campus_drives.py` | `/campus-drives` | campus_drive.* | drives, link regeneration, funnel, campus report, affiliation verifications, student roster | test_campus_drives, test_institutions_campus |
| `recruiter/institutions.py` | `/institutions` | campus_drive.read/manage | institution registry | test_institutions_campus |
| `recruiter/programs.py` | `/programs` | program.read/manage, program.finance.manage | programs, publication, report, enrollments and every enrollment action, agreement document | test_programs |
| `recruiter/reports.py` | `/reports` | application.read | live overview metrics | test_reports |
| `recruiter/notes.py` | `/notes`, `/applications/{id}/notes` | note.* | personal and application notes | test_notes, test_notes_workspace |
| `recruiter/calendar.py` | `/calendar` | calendar.* | events, attendees, reminders | test_calendar |
| `recruiter/notifications.py` | `/notifications` | signed-in, notification.send/announce | in-app notification inbox | test_in_app_notifications, test_notification_center |
| `recruiter/email_templates.py`, `general_email.py` | `/email-templates`, `/email` | application.email.send | manual email composer | test_email_templates, test_general_email |
| `recruiter/activities.py` | `/activities` | activity.read/delete | audit trail | test_activity_delete, test_activity_bulk_delete |
| `recruiter/admin_messages.py` | `/admin-messages` | signed-in | Talk to Admin | test_admin_messaging |
| `recruiter/internal_ai.py` | `/ai` | internal_ai.use | recruitment intelligence queries | test_internal_ai |
| `public/jobs.py`, `applications.py`, `candidate_intake.py` | `/organizations/{slug}/…` | none (rate-limited) | careers site, email code, applicant status, apply | test_public_applications, test_candidate_intake |
| `public/campus_drives.py` | `/campus-drive/{token}` | link token | drive page and apply | test_campus_drives, test_institutions_campus |
| `public/programs.py` | `/organizations/{slug}/programs`, `/programs/{id}` | none | program listing/detail, email code, precheck, apply | test_programs |
| `public/assessments.py` | `/assessment/{token}` | invitation token | start, monitoring, submit — no answer keys | test_assessments, test_assessment_grading |
| `public/ai.py` | `/ai` | none (rate-limited) | Sigvi public assistant | test_sigvi_chat |
| `admin/organizations.py` | `/admin/organizations` | SUPER_ADMIN | organization bootstrap, careers contact | test_organization_bootstrap |

### Services — `app/services/`

Business rules and transactions. Every function takes the caller's
organization (or an actor) and scopes queries to it.

| Module | Responsibility |
|---|---|
| `application_service` | application lifecycle; every status change goes through `application_workflow` **and** `program_workflow.check_application_transition` |
| `public_application_service` | careers-site apply: verified email + identity rules + application + resume + screening + welcome email |
| `public_campus_drive_service` | drive-by-token access and apply; drive and institution come from the token only |
| `public_program_service` | program detail and apply (eligibility, terms version, enrollment created atomically with the application) |
| `candidate_service`, `reapply_service`, `hr_candidate_intake_service` | one profile per person, reapply window/grants, HR resume+role intake |
| `email_verification_service` | one-time email codes (hashed), verification tokens |
| `candidate_document_service`, `resume_service` | 10th-marks card and resume storage via `ResumeStorage` |
| `screening_service`, `resume_chunking_service`, `matching/`, `internal_ai/` | AI screening runs, resume chunks/embeddings, matching engine, internal AI queries |
| `assessment_service` | tests (draft/publish, structure lock once invited), bank-version snapshots, invitations, retests, form import parsing |
| `assessment_public_service` | token access, answer capture, submission (ignores tampered ids) |
| `assessment_grading_service` | automatic grading, manual grading bounded to 0..marks, result finalization |
| `question_bank_service` | categories, tags, versioned items with private answer keys, search, snapshot source checks |
| `question_bank_import_service` | import preview (parse + rule check + category resolution + duplicate flags) and all-or-nothing import; CSV template |
| `campus_drive_service` | drives, institution resolution, funnel, campus report |
| `institution_service` | institution registry (normalized unique names) |
| `campus_affiliation_service` | verification records, email-domain/student-list auto-verify, HR review, roster |
| `program_service` | program configuration, publication checks, disclosure text, eligibility, enrollment actions, finance records, report |
| `report_service` | live overview metrics |
| `job_service`, `organization_service`, `user_service`, `department_service`, `employee_service`, `auth_service` | jobs, tenants, accounts/roles, team hierarchy, sign-in |
| `note_service`, `calendar_service`, `calendar_reminder_service` | notes, calendar, reminder polling |
| `notification_service`, `email_composer`, `in_app_notification_service` | email delivery through `EmailProvider`, manual composer, in-app inbox |
| `activity_service`, `admin_messaging_service` | audit trail, Talk to Admin |
| `sigvi_service`, `sigvi_prompts`, `sigvi_job_context` | public assistant |

### Workflows, integrations, core

| Module | Responsibility | Tests |
|---|---|---|
| `workflows/application_workflow.py` | application status transition table | test_applications |
| `workflows/program_workflow.py` | program, eligibility, scholarship, training, offer, agreement transitions; program gates on application status | test_programs |
| `integrations/documents/question_import.py` | rule-based PDF/DOCX/XLSX/CSV question parser with size, signature, row/page and archive limits | test_question_import |
| `integrations/email/` | `EmailProvider`: Resend (HTTPS) first, SMTP fallback (`FallbackEmailProvider`); never a fake success | test_email_resend, test_email_smtp, test_email_fallback, test_email_resend_workflows |
| `integrations/storage/` | `ResumeStorage`: local disk or MongoDB GridFS | test_resume_storage, test_resume_mongodb_provider |
| `integrations/ai/` | LLM/embedding/chat providers (Groq, Gemini, Anthropic, OpenAI, Ollama) behind interfaces | test_ai_provider_selection, test_groq_screening_fallback |
| `core/exceptions.py` | `AppError` family and the error envelope | (every API test) |
| `db/rls.py`, `api/deps.py` | tenant context / RLS bypass; auth and `require_permission` | test_tenant_isolation, test_security |

### Models — `app/models/`

Entities and relationships: [`database.md`](database.md) § 3–4. Files:
`organization`, `user`, `rbac`, `team_hierarchy` (departments, employees),
`candidate`, `candidate_reapply_grant`, `email_verification`, `job`,
`job_requirement`, `application`, `resume`, `resume_chunk`,
`candidate_resume_profile`, `match_result`, `screening`, `assessment`
(tests, questions, invitations, answers, results, answer keys),
`question_bank`, `campus_drive`, `institution` (institutions, affiliation
verifications, roster), `program` (programs, enrollments, disbursements,
fee payments), `note`, `calendar_event`, `notification`, `activity`,
`admin_message`.

---

## Frontend

### App shell and shared code

| Path | Responsibility | Tests |
|---|---|---|
| `app/routes.tsx` | route table; every page lazy-loaded | (page tests) |
| `app/AppShell.tsx`, `RecruiterLayout.tsx`, `AdminLayout.tsx`, `ProtectedRoute.tsx` | sidebar/topbar shell, nav items, role-gated trees | AppShell.test |
| `features/errors/ErrorPage` | the one error-page layout (illustrated status panel, heading, actions, reference id) in `public` / `shell` / `standalone` frames; noindex, heading focus | ErrorPages.test |
| `features/errors/ErrorPages` | `NotFoundPage`, `AccessDeniedPage`, `ServerErrorPage`, `ServiceUnavailablePage`, `NewVersionPage` | ErrorPages.test, ProtectedRoute.test |
| `features/errors/ErrorBoundary` | `AppErrorBoundary` (App) and `ShellErrorBoundary` (AppShell): 500 / new version / 503 fallbacks, reset on navigation, reload-loop guard (`shared/lib/errorPages.ts`) | ErrorPages.test |
| `lib/apiClient.ts` | the only `fetch` wrapper; turns failures into `ApiError` (friendly `message`, `kind`, `fieldIssues`, `serverMessage`, `requestId`); network failures → status 0 | apiClient.test |
| `lib/apiErrors.ts` | `friendlyMessage`, field/issue humanizers, `parseRetryAfter` / `retryWaitText` — the error policy ([`developer-guide.md`](developer-guide.md) § 5) | apiErrors.test |
| `lib/describeError.ts` | `describeError(error, fallback)` — the one way UI code words a caught error; `describeErrorWithWait` (adds the 429 wait, for toasts); `fieldErrorsFrom` / `otherIssuesMessage` (server field issues → a form's own fields) | describeError.test |
| `lib/queryClient.ts`, `lib/downloadBlob.ts` | TanStack Query defaults; save a downloaded blob | — |
| `features/auth/AuthContext.tsx` | in-memory access token, refresh, current user and roles | AuthContext.test |
| `features/theme/ThemeContext.tsx`, `ThemeToggle.tsx` | light/dark choice (`data-theme`, persisted) | (AppShell.test) |
| `styles/tokens.css` | design tokens for both themes, reduced motion | — |
| `index.css`, `styles/*.css` | component styles by area (shell, dashboard, filters, public, landing, sigvi…) | — |
| `shared/components/Alert` | inline message in four variants — `error` (red, `role="alert"`), `warning`, `info`, `success` (`role="status"`) — with icon, optional title, action / Retry | Alert.test |
| `shared/components/FormErrorSummary`, `FieldError` | the focusable list of a form's problems (two or more), linking to each field; the inline message under a staff-form control | FormErrorSummary.test, JobsPage.test |
| `shared/components/Modal`, `ConfirmDialog` | accessible dialog, confirmation | Modal.test, ConfirmDialog.test |
| `shared/components/ToastContext` | transient notifications: success/info/warning time out (5 s / 6 s / 8 s), errors stay until dismissed; duplicates merged; at most 3 shown; polite / assertive live regions | ToastContext.test |
| `shared/components/ConnectionBanner` | the one app-wide notice while offline / the API is unreachable, with Retry now (state from `lib/connectivity.ts`; mounted once in `App.tsx`) | ConnectionBanner.test, connectivity.test |
| `shared/components/PendingPlaceholder` | wraps every loading placeholder (skeleton or "Loading…" text): unchanged while the API is reachable; during an outage the first on screen becomes "‹What› can't load right now" with Retry (`ContentUnavailable`), the rest render nothing; `quiet` steps aside. Used by the composite skeletons, `RouteFallback` and `QueryState` | PendingPlaceholder.test, ScholarshipPage.test |
| `shared/components/Pagination`, `EmptyState`, `Skeleton`, `Spinner`, `BarList`, `PipelineTrack`, `BackLink`, `Avatar`, `Icon` | lists, loading/empty states, small visuals | Pagination.test, EmptyState.test, PipelineTrack.test, BackLink.test |
| `shared/components/Skeleton` (`SkeletonRegion`, `SkeletonQuestions`, `SkeletonDetailBlocks`, plus table/card/list/stat shapes) | content-shaped loading placeholders; `SkeletonRegion` gives a section one labelled polite status, the outage state, and an optional 250 ms CSS appearance delay (`delayed`) against flicker | SkeletonRegion.test |
| `shared/components/StillWorking` + `shared/hooks/useStillWorking` | quiet "Still working…" note after ~8 s (`STILL_WORKING_AFTER_MS`), one polite announcement, no estimate; used for session restore, AI workspace and resume export only | StillWorking.test, ResumeExportModal.test |
| `app/SessionSkeleton` | shell-shaped skeleton (sidebar honouring the collapsed preference, top bar, page cards) shown by `ProtectedRoute` while the session restores; outage state in the page area | ProtectedRoute.test |
| `shared/components/NetworkBackdrop`, `Reveal`, `PageTransition`, `AnimatedNumber`, `Magnetic` | decorative/motion helpers (public pages; honour reduced motion) | NetworkBackdrop.test, Reveal.test, AnimatedNumber.test |
| `shared/components/ActionsMenu` | row/page actions menu button (optional item icons and dividers; `buttonClassName` for a labelled toolbar button) | ActionsMenu.test |
| `shared/hooks/*` | debounced value, media query, in-view, reduced motion, client-side pagination (`useClientPagination`), `useRetryAfter` (429 wait: disable + countdown), `useFormErrorFocus` (focus after a failed submit) | useDebouncedValue.test, useClientPagination.test, useRetryAfter.test, FormErrorSummary.test |
| `shared/lib/fieldAria.ts` | `aria-invalid` / `aria-describedby` for a control with an inline message (public `FormField` and staff `FieldError` alike) | FormErrorSummary.test |

Each feature directory has an `api.ts` with its endpoint functions, and
the page uses TanStack Query keys of the form `["recruiter", "<area>", …]`.

### Recruiter features — `features/recruiter/`

| Directory | Pages / main components | API | UI gating (server enforces) | Tests |
|---|---|---|---|---|
| `overview/` | `OverviewPage` — key figures, pipeline by stage, recent activity | reports, applications | — | OverviewPage.test, greeting.test |
| `jobs/` | `JobsPage` | `/jobs` | job.* | JobsPage.test |
| `candidates/` | `CandidatesPage` (one compact row: name, email + phone, title + company, location, experience, up to 3 resume skills + "+N", source; server-side search and pages of 10 with the shared `Pagination`, `?q=&page=` in the URL, search resets to page 1), `CandidateDetailPage`, `CandidateJourney`, `AddResumeAndRoleModal`, `GrantReapplyModal`, `ReapplyPermissionPanel` | `/candidates` | candidate.* | CandidatesPage.test, candidates api.test, CandidateDetailPage.test, ReapplyPermissionPanel.test |
| `applications/` | `ApplicationsPage` (server-side search/filter/sort/page in the URL; filters include **campus drive** and **institution**; Applied = date + weekday + time in the viewer's timezone, no GMT offset shown; "Submitted from" = approximate "City, State" (only when a place was recorded) with "OS · browser · device" beneath; no placeholders, so the cell is empty when neither is known), `ApplicationDetailPage` (with `SubmissionDetailsCard`: Location and System groups, each shown only with known values; no card when neither), `IpGeolocationAttribution` (DB-IP licence link), `applicationDisplay.ts`, `ApplicationListControls`, `applicationFilters.ts`, `EmailComposerModal`; bulk resume download: row checkboxes (kept across pages, "select all matching", cleared when filters change), the "Download resumes" menu (selected / Today / Yesterday / Last 7 / Last 30 days / custom range / all matching), `ResumeExportModal` (preview + confirm), `resumeExport.ts` | `/applications` | application.*, application.resume.export | ApplicationsPage.test, ApplicationsPage.export.test, ResumeExportModal.test, resumeExport.test, ApplicationListControls.test, applicationFilters.test, ApplicationDetailPage.test, EmailComposerModal.test, applicationDisplay.test, SubmissionDetailsCard.test |
| `assessments/` | `AssessmentsPage`, `AssessmentDetailPage`, `AssessmentForm` (test builder: written + bank questions, order, marks, file import, preview), `QuestionEditor` (per-type editor incl. answer keys), `BankQuestionPicker` (filter and add published bank questions), `AttemptReviewPage` (answers, keys, manual grading 0..marks) | `/assessments`, `/question-bank` | assessment.manage, assessment.grade (ORG_ADMIN, RECRUITER, HIRING_MANAGER) | AssessmentDetailPage.test, AttemptReviewPage.test |
| `questionBank/` | `QuestionBankPage` — search, filters (subject/topic, type, difficulty, status, tag), pagination, create/edit with versions, candidate preview, publish/archive, subjects & topics; `QuestionImportDialog` — choose file / download template → review (per-row problems, duplicates unticked, new categories) → import as draft or published | `/question-bank` | question_bank.manage (ORG_ADMIN, RECRUITER) | QuestionBankPage.test, QuestionImportDialog.test |
| `campusDrives/` | `CampusDrivesPage` (drives + campus report by institution), `CampusDriveDetailPage` (funnel, candidates, link), `AffiliationVerificationPanel` (verify/reject, student list) | `/campus-drives`, `/institutions` | campus_drive.manage | CampusDriveDetailPage.test |
| `institutions/` | `InstitutionsPage` — registry, register/edit/deactivate | `/institutions` | campus_drive.manage (ORG_ADMIN, RECRUITER) | InstitutionsPage.test |
| `programs/` | `ProgramsPage`, `ProgramDetailPage` (configuration, publication problems, report, participants), `ProgramForm`, `EnrollmentPanel` (eligibility, test invite, interview, scholarship eligibility/decision, disbursements, fees, training, offer, agreement, bond) | `/programs` | program.manage (ORG_ADMIN, RECRUITER); finance actions program.finance.manage (ORG_ADMIN) | ProgramDetailPage.test, EnrollmentPanel.test |
| `reports/` | `ReportsPage` | `/reports` | application.read | — |
| `screening/` | `api.ts` (used by application detail) | `/applications/{id}/screening` | screening.* | (ApplicationDetailPage.test) |
| `ai/` | `AiWorkspacePage`, `MatchResultCard`, `PickerModal` | `/ai` | internal_ai.use | AiWorkspacePage.test, MatchResultCard.test |
| `notes/`, `calendar/`, `notifications/`, `email/`, `activities/`, `adminMessages/` | notes workspace; calendar with attendees; inbox + toaster; general email; audit trail; Talk to Admin | respective endpoints | respective permissions | NotesPage.test, CalendarPage.test, NotificationsPage.test, EmailPage.test, ActivitiesPage.test |
| `team/`, `users/` | org chart and departments; accounts and roles | `/departments`, `/employees`, `/users` | user.*, department.*, employee.* | DepartmentsHierarchy.test, UsersPage.test |

### Public and candidate features

| Path | Responsibility | Tests |
|---|---|---|
| `features/public/` | `PublicHomePage` (ZPHIREX homepage for Zodiac Patent: hero: headline and subtitle over the five opportunity cards (Open Roles, Scholarships and Internships first; 2 + 2 + 1, the last spanning both columns) beside the annotated FIG. 1 photograph → careers-page views and the scholarship page; Ways to join; scholarship spotlight; About Zodiac Patent; footer), `HomeGraphics` (wordmark, opportunity glyphs, `HomePhotoImage`, `FigureOneCallouts`), `homeContent.ts` (opportunity, hero, spotlight and company copy, photographs, official logo paths for dark and light backgrounds), `careersOrg.ts` (`careersViewPath`, `opportunityPath`), `PublicHeader` | PublicHomePage.test |
| `features/careers/CareersPage`, `JobDetailPage`, `JobText`, `careersView.ts`, `jobDescription.ts` | organization careers site: navy hero, All / Open Roles / Internships tabs, published roles and programs as cards; `?view=campus\|programs` (links, no tab); job details: navy hero with facts (pay only here), structured description, back link to Internships for an internship, starts at the top (or at the form for `#apply`) | CareersPage.test, JobDetailPage.test, jobDescription.test |
| `features/careers/internships/` | `InternshipsView` (`InternshipsHero`: heading and facts computed from the published internships: open count, paid count, duration, work mode (a compact summary on phones, so the toolbar clears the Zodi launcher); `InternshipsListing`: search, Work mode / Duration / Pay filters offered only when they can narrow the list (two or more distinct values), internship cards with location, duration, work mode, openings and paid/unpaid when published (the stipend is on the job page only), View details / Apply now into the existing job page and application form, client-side pager, empty and no-match states, How to apply), `InternshipApplicationForm` (an internship's application on its job page: contact details, inline email code and PDF resume on one page, instead of `JobApplicationForm`), `internshipListing.ts` (filtering, summary facts, `INTERNSHIP_COPY`); styles in `styles/internships.css` | InternshipsView.test, InternshipApplicationForm.test |
| `features/careers/JobApplicationForm` | the progressive apply flow (details → verify → background → education → resume → review), early "already applied" check; server-side draft for jobs and drives, one-request form for programs | JobApplicationForm.test |
| `features/careers/apply/*` | the flow's parts: `ApplyStepper` (non-clickable, mobile caption), `EducationStep` (JD-specific qualifications, academic document upload + AI check outcomes), `PhoneInput` (country code), `FormField` (with `shared/lib/fieldAria`), `validation`, `systemInfo.ts` (browser/device details sent with job, campus-drive and program applications, without any prompt — security.md § 6b) | JobApplicationForm.test, systemInfo.test |
| `features/recruiter/applications/EducationReviewCard` | the academic document + AI checks of a self-service application (manual-review flag) | EducationReviewCard.test |
| `features/careers/CampusDriveApplyPage` | drive page from its link token | CampusDriveApplyPage.test |
| `features/careers/ProgramApplyPage` | program disclosures (amounts only when finalized), education declaration, terms acceptance | ProgramApplyPage.test |
| `features/careers/AssessmentTakingPage`, `MonitoringConsentScreen`, `useProctoring` | taking a test by token; monitoring consent | AssessmentTakingPage.test |
| `features/sigvi/` | public AI assistant (lazy-loaded widget) | SigviLayer.test, SigviWidget.test |
| `features/admin/organizations/` | platform admin: organizations | — |
| `features/candidate/` | placeholder for the future candidate portal (not implemented) | — |
