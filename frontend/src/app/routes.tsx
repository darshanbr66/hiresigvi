import { lazy, Suspense, type ComponentType } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { LoginPage } from "../features/auth/LoginPage";
import { NotFoundPage } from "../features/errors/ErrorPages";
import {
  LEGACY_SCHOLARSHIP_SEGMENT,
  SCHOLARSHIP_SEGMENT,
  scholarshipPath,
} from "../features/careers/scholarshipContent";
import { LEGACY_ORG_SLUGS } from "../features/public/careersOrg";
import { PublicHomePage } from "../features/public/PublicHomePage";
import { SigviLayer } from "../features/sigvi/SigviLayer";
import { AppReady, HoldBrandLoading } from "../shared/components/BrandLoading";
import { RouteFallback } from "../shared/components/RouteFallback";
import { ProtectedRoute } from "./ProtectedRoute";

/**
 * Route-level code splitting. The public home page (the first thing most
 * visitors see) and the sign-in page ship in the main bundle; every other
 * screen is its own chunk, fetched when its route is first visited. A
 * candidate opening the landing page therefore never downloads the recruiter
 * app, and the recruiter shell/pages load in parallel with sign-in.
 */
function page<T extends Record<string, ComponentType>>(
  load: () => Promise<T>,
  name: keyof T & string,
) {
  return lazy(async () => ({ default: (await load())[name] }));
}

const CandidatePlaceholderPage = page(() => import("../features/candidate/CandidatePlaceholderPage"), "CandidatePlaceholderPage");
const AssessmentTakingPage = page(() => import("../features/careers/AssessmentTakingPage"), "AssessmentTakingPage");
const CampusDriveApplyPage = page(() => import("../features/careers/CampusDriveApplyPage"), "CampusDriveApplyPage");
const ProgramApplyPage = page(() => import("../features/careers/ProgramApplyPage"), "ProgramApplyPage");
const CareersPage = page(() => import("../features/careers/CareersPage"), "CareersPage");
const JobDetailPage = page(() => import("../features/careers/JobDetailPage"), "JobDetailPage");
const ScholarshipPage = page(() => import("../features/careers/ScholarshipPage"), "ScholarshipPage");
const ScholarshipApplyPage = page(() => import("../features/scholarships/public/ScholarshipApplyPage"), "ScholarshipApplyPage");
const ScholarshipStatusPage = page(() => import("../features/scholarships/public/ScholarshipStatusPage"), "ScholarshipStatusPage");
const ScholarshipFindApplicationPage = page(
  () => import("../features/scholarships/public/ScholarshipStatusPage"),
  "ScholarshipFindApplicationPage",
);
const ScholarshipsPage = page(() => import("../features/scholarships/recruiter/ScholarshipsPage"), "ScholarshipsPage");
const ScholarshipEditorPage = page(
  () => import("../features/scholarships/recruiter/ScholarshipEditorPage"),
  "ScholarshipEditorPage",
);
const ScholarshipDetailPage = page(
  () => import("../features/scholarships/recruiter/ScholarshipDetailPage"),
  "ScholarshipDetailPage",
);
const ScholarshipApplicationPage = page(
  () => import("../features/scholarships/recruiter/ScholarshipApplicationPage"),
  "ScholarshipApplicationPage",
);
const ScholarshipApplicationRedirect = page(
  () => import("../features/scholarships/recruiter/ScholarshipApplicationPage"),
  "ScholarshipApplicationRedirect",
);
const OrganizationsPage = page(() => import("../features/admin/organizations/OrganizationsPage"), "OrganizationsPage");
const AdminAccountPage = page(() => import("../features/admin/account/AccountPage"), "AccountPage");
const ControlOverviewPage = page(() => import("../features/admin/controlCenter/OverviewPage"), "OverviewPage");
const LifecyclePage = page(() => import("../features/admin/controlCenter/LifecyclePage"), "LifecyclePage");
const ReapplyPermissionsPage = page(() => import("../features/admin/controlCenter/ReapplyPermissionsPage"), "ReapplyPermissionsPage");
const LegacyRecoveryPage = page(() => import("../features/admin/controlCenter/LegacyRecoveryPage"), "LegacyRecoveryPage");
const AdminUsersPage = page(() => import("../features/admin/controlCenter/UsersPage"), "UsersPage");
const PlatformSettingsPage = page(() => import("../features/admin/controlCenter/SettingsPage"), "SettingsPage");
const AuditPage = page(() => import("../features/admin/controlCenter/AuditPage"), "AuditPage");
const DatabasePage = page(() => import("../features/admin/controlCenter/SystemPages"), "DatabasePage");
const StoragePage = page(() => import("../features/admin/controlCenter/SystemPages"), "StoragePage");
const BackupsPage = page(() => import("../features/admin/controlCenter/SystemPages"), "BackupsPage");
const BackgroundJobsPage = page(() => import("../features/admin/controlCenter/SystemPages"), "JobsPage");
const EmailAdminPage = page(() => import("../features/admin/controlCenter/SystemPages"), "EmailAdminPage");
const ActivitiesPage = page(() => import("../features/recruiter/activities/ActivitiesPage"), "ActivitiesPage");
const AiWorkspacePage = page(() => import("../features/recruiter/ai/AiWorkspacePage"), "AiWorkspacePage");
const ApplicationDetailPage = page(() => import("../features/recruiter/applications/ApplicationDetailPage"), "ApplicationDetailPage");
const ApplicationsPage = page(() => import("../features/recruiter/applications/ApplicationsPage"), "ApplicationsPage");
const AssessmentDetailPage = page(() => import("../features/recruiter/assessments/AssessmentDetailPage"), "AssessmentDetailPage");
const AssessmentsPage = page(() => import("../features/recruiter/assessments/AssessmentsPage"), "AssessmentsPage");
const AttemptReviewPage = page(() => import("../features/recruiter/assessments/AttemptReviewPage"), "AttemptReviewPage");
const InstitutionsPage = page(() => import("../features/recruiter/institutions/InstitutionsPage"), "InstitutionsPage");
const ProgramDetailPage = page(() => import("../features/recruiter/programs/ProgramDetailPage"), "ProgramDetailPage");
const ProgramsPage = page(() => import("../features/recruiter/programs/ProgramsPage"), "ProgramsPage");
const ProgramSettingsPage = page(
  () => import("../features/recruiter/programs/ProgramSettingsPage"),
  "ProgramSettingsPage",
);
const QuestionBankPage = page(() => import("../features/recruiter/questionBank/QuestionBankPage"), "QuestionBankPage");
const CalendarPage = page(() => import("../features/recruiter/calendar/CalendarPage"), "CalendarPage");
const TalkToAdminPage = page(() => import("../features/recruiter/adminMessages/TalkToAdminPage"), "TalkToAdminPage");
const CampusDriveDetailPage = page(() => import("../features/recruiter/campusDrives/CampusDriveDetailPage"), "CampusDriveDetailPage");
const CampusDrivesPage = page(() => import("../features/recruiter/campusDrives/CampusDrivesPage"), "CampusDrivesPage");
const CandidateDetailPage = page(() => import("../features/recruiter/candidates/CandidateDetailPage"), "CandidateDetailPage");
const CandidatesPage = page(() => import("../features/recruiter/candidates/CandidatesPage"), "CandidatesPage");
const EmailPage = page(() => import("../features/recruiter/email/EmailPage"), "EmailPage");
const JobsPage = page(() => import("../features/recruiter/jobs/JobsPage"), "JobsPage");
const NotesPage = page(() => import("../features/recruiter/notes/NotesPage"), "NotesPage");
const NotificationsPage = page(() => import("../features/recruiter/notifications/NotificationsPage"), "NotificationsPage");
const OverviewPage = page(() => import("../features/recruiter/overview/OverviewPage"), "OverviewPage");
const ReportsPage = page(() => import("../features/recruiter/reports/ReportsPage"), "ReportsPage");
const UsersPage = page(() => import("../features/recruiter/users/UsersPage"), "UsersPage");
const AdminLayout = page(() => import("./AdminLayout"), "AdminLayout");
const RecruiterLayout = page(() => import("./RecruiterLayout"), "RecruiterLayout");

/** `/org/<old-slug>/...` -> the same page under the organization's current
 * slug (careersOrg.ts::LEGACY_ORG_SLUGS), keeping the rest of the path, the
 * query string and the hash. A `replace`, so Back doesn't bounce. `page`
 * names a fixed sub-page (the scholarship page) when it isn't a role. */
export function LegacyOrgRedirect({ to, page: subPage }: { to: string; page?: string }) {
  const { jobId } = useParams<{ jobId?: string }>();
  const { search, hash } = useLocation();
  const path = jobId ? `/org/${to}/jobs/${jobId}` : subPage ? `/org/${to}/${subPage}` : `/org/${to}`;
  return <Navigate to={`${path}${search}${hash}`} replace />;
}

/** `/org/<slug>/scolorship/...` (the segment's original misspelling) -> the
 * same page under `/org/<slug>/scholarship/...`, keeping the rest of the
 * path, the query string and the hash. A `replace`, so Back doesn't bounce. */
export function LegacyScholarshipRedirect() {
  const { slug = "", "*": rest = "" } = useParams<{ slug: string; "*": string }>();
  const { search, hash } = useLocation();
  const tail = rest ? `/${rest}` : "";
  return <Navigate to={`${scholarshipPath(slug)}${tail}${search}${hash}`} replace />;
}

/** Full-page pending state for public routes (the app shell has its own).
 * On a cold start the startup screen covers it until the code arrives. */
function PublicFallback() {
  return (
    <div className="public-shell">
      <HoldBrandLoading />
      <RouteFallback />
    </div>
  );
}

/**
 * Three route trees, kept structurally separate per docs/architecture.md
 * § 6: public (anonymous), candidate (candidate JWT, from Phase 4), and
 * recruiter (staff JWT, from Phase 2). Each grows independently as its
 * phase is built — none of these subtrees should import from another.
 *
 * `/admin` is its own protected tree (SUPER_ADMIN only), mirroring the
 * backend's `/api/v1/admin/*` split from `/api/v1/recruiter/*`.
 */
export function AppRoutes() {
  return (
    <Suspense fallback={<PublicFallback />}>
      <Routes>
        {/* The Zodi assistant (the `sigvi` feature) appears on these three pages only — never on
            the assessment / campus-drive pages, nor in the staff app. */}
        {Object.entries(LEGACY_ORG_SLUGS).flatMap(([from, to]) => [
          <Route key={from} path={`/org/${from}`} element={<LegacyOrgRedirect to={to} />} />,
          <Route key={`${from}-job`} path={`/org/${from}/jobs/:jobId`} element={<LegacyOrgRedirect to={to} />} />,
          <Route
            key={`${from}-scholarship`}
            path={`/org/${from}/${SCHOLARSHIP_SEGMENT}`}
            element={<LegacyOrgRedirect to={to} page={SCHOLARSHIP_SEGMENT} />}
          />,
        ])}
        <Route element={<SigviLayer />}>
          <Route path="/" element={<PublicHomePage />} />
          <Route path="/org/:slug" element={<CareersPage />} />
          <Route path="/org/:slug/jobs/:jobId" element={<JobDetailPage />} />
        </Route>
        {/* The scholarship pages (scholarshipContent.ts). The old misspelled
            segment redirects here, so links already shared or emailed still work. */}
        <Route path={`/org/:slug/${LEGACY_SCHOLARSHIP_SEGMENT}/*`} element={<LegacyScholarshipRedirect />} />
        <Route path={`/org/:slug/${SCHOLARSHIP_SEGMENT}`} element={<ScholarshipPage />} />
        <Route path={`/org/:slug/${SCHOLARSHIP_SEGMENT}/apply/:scholarshipId`} element={<ScholarshipApplyPage />} />
        <Route path={`/org/:slug/${SCHOLARSHIP_SEGMENT}/applications`} element={<ScholarshipFindApplicationPage />} />
        <Route path={`/org/:slug/${SCHOLARSHIP_SEGMENT}/applications/:token`} element={<ScholarshipStatusPage />} />
        <Route path="/assessment/:token" element={<AssessmentTakingPage />} />
        <Route path="/campus-drive/:token" element={<CampusDriveApplyPage />} />
        <Route path="/programs/:programId" element={<ProgramApplyPage />} />
        <Route path="/candidate/*" element={<CandidatePlaceholderPage />} />

        <Route path="/recruiter/login" element={<LoginPage />} />
        <Route
          path="/recruiter"
          element={
            <ProtectedRoute>
              <RecruiterLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<OverviewPage />} />
          <Route path="ai" element={<AiWorkspacePage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="notes" element={<NotesPage />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="candidates" element={<CandidatesPage />} />
          <Route path="candidates/:candidateId" element={<CandidateDetailPage />} />
          <Route path="applications" element={<ApplicationsPage />} />
          <Route path="applications/:applicationId" element={<ApplicationDetailPage />} />
          <Route path="assessments" element={<AssessmentsPage />} />
          <Route path="assessments/attempts/:invitationId" element={<AttemptReviewPage />} />
          <Route path="assessments/:assessmentId" element={<AssessmentDetailPage />} />
          <Route path="question-bank" element={<QuestionBankPage />} />
          <Route path="programs" element={<ProgramsPage />} />
          <Route path="programs/settings" element={<ProgramSettingsPage />} />
          <Route path="programs/:programId" element={<ProgramDetailPage />} />
          <Route path="scholarships" element={<ScholarshipsPage />} />
          <Route path="scholarships/new" element={<ScholarshipEditorPage />} />
          <Route path="scholarships/applications/:applicationId" element={<ScholarshipApplicationRedirect />} />
          <Route path="scholarships/:scholarshipId" element={<ScholarshipDetailPage />} />
          <Route path="scholarships/:scholarshipId/edit" element={<ScholarshipEditorPage />} />
          <Route
            path="scholarships/:scholarshipId/applications/:applicationId"
            element={<ScholarshipApplicationPage />}
          />
          <Route path="institutions" element={<InstitutionsPage />} />
          <Route path="campus-drives" element={<CampusDrivesPage />} />
          <Route path="campus-drives/:driveId" element={<CampusDriveDetailPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="activities" element={<ActivitiesPage />} />
          <Route path="email" element={<EmailPage />} />
          <Route path="talk-to-admin" element={<TalkToAdminPage />} />
          {/* Unknown recruiter address: a 404 inside the shell. */}
          <Route path="*" element={<NotFoundPage area="recruiter" />} />
        </Route>

        <Route
          path="/admin"
          element={
            <ProtectedRoute requireSuperAdmin>
              <AdminLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<ControlOverviewPage />} />
          <Route path="organizations" element={<OrganizationsPage />} />
          <Route path="lifecycle" element={<LifecyclePage />} />
          <Route path="reapply-permissions" element={<ReapplyPermissionsPage />} />
          <Route path="legacy-recovery" element={<LegacyRecoveryPage />} />
          <Route path="users" element={<AdminUsersPage />} />
          <Route path="settings" element={<PlatformSettingsPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="database" element={<DatabasePage />} />
          <Route path="storage" element={<StoragePage />} />
          <Route path="backups" element={<BackupsPage />} />
          <Route path="jobs" element={<BackgroundJobsPage />} />
          <Route path="email" element={<EmailAdminPage />} />
          <Route path="account" element={<AdminAccountPage />} />
          {/* Unknown control-center address: a 404 inside the shell. */}
          <Route path="*" element={<NotFoundPage area="admin" />} />
        </Route>

        {/* Any other address: the public 404 (not a redirect home, which
            hid broken links). Sign-in and role redirects happen above, in
            ProtectedRoute, before a shell's own 404 is reached. */}
        <Route path="*" element={<NotFoundPage area="public" />} />
      </Routes>
      {/* lets the startup screen go once real route content has committed */}
      <AppReady />
    </Suspense>
  );
}
