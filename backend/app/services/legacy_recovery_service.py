"""Legacy candidate recovery (Super Admin control center).

Profiles archived by the earlier soft-delete (`candidates.deleted_at` set)
still hold their applications and history. A platform administrator can let
such a person apply again without reviving the archived profile:

- the archived profile joins a lifecycle (`ensure_legacy_identity`): its
  applications and its deletion are counted once, permission PENDING;
- a grant/revoke goes through the same lifecycle permission machinery as
  any deleted person (events + platform audit);
- with a grant, the person verifies the same email through the normal apply
  flow and gets a *new* live profile, linked to the same lifecycle. The
  archived profile is never changed — `deleted_at` stays, its data stays,
  until the normal deletion policy (scripts/purge_legacy_soft_deleted.py) is
  explicitly applied. Live profiles stay unique per email and mobile
  (`uq_candidates_org_email` / `uq_candidates_org_phone`, live rows only).

Every function runs under the selected organization's tenant context.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.lifecycle import CandidateLifecycleIdentity, ReapplyPermission
from app.models.user import User
from app.services import candidate_lifecycle_service
from app.services.candidate_lifecycle_service import PermissionChange, email_fingerprint

#: Recovery eligibility of one archived profile.
ELIGIBLE = "eligible"
RECOVERED = "recovered"  # the person already returned: a live profile is linked
LIVE_PROFILE_EXISTS = "live_profile_exists"  # another live profile holds the email


@dataclass(frozen=True)
class LegacyCandidate:
    candidate_id: uuid.UUID
    full_name: str
    deleted_at: datetime
    application_count: int
    identity: CandidateLifecycleIdentity | None
    reapply_permission: str
    eligibility: str


async def _archived(
    db: AsyncSession, organization_id: uuid.UUID, candidate_id: uuid.UUID
) -> Candidate:
    candidate: Candidate | None = await db.scalar(
        select(Candidate).where(
            Candidate.organization_id == organization_id,
            Candidate.id == candidate_id,
            Candidate.deleted_at.is_not(None),
        )
    )
    if candidate is None:
        raise NotFoundError("Legacy candidate not found.")
    return candidate


async def _live_email_owner(
    db: AsyncSession, organization_id: uuid.UUID, email: str
) -> uuid.UUID | None:
    owner: uuid.UUID | None = await db.scalar(
        select(Candidate.id).where(
            Candidate.organization_id == organization_id,
            func.lower(Candidate.email) == email.lower(),
            Candidate.deleted_at.is_(None),
        )
    )
    return owner


def _eligibility(identity: CandidateLifecycleIdentity | None, live_owner: uuid.UUID | None) -> str:
    if identity is not None and identity.current_candidate_id is not None:
        return RECOVERED
    if live_owner is not None:
        return LIVE_PROFILE_EXISTS
    return ELIGIBLE


async def list_legacy_candidates(
    db: AsyncSession, organization_id: uuid.UUID
) -> list[LegacyCandidate]:
    """Read-only: creates nothing. A profile with no lifecycle yet shows the
    permission it would start with (PENDING — refused until granted)."""
    application_count = (
        select(func.count(Application.id))
        .where(
            Application.organization_id == organization_id,
            Application.candidate_id == Candidate.id,
        )
        .scalar_subquery()
    )
    rows = (
        await db.execute(
            select(Candidate, application_count)
            .where(Candidate.organization_id == organization_id, Candidate.deleted_at.is_not(None))
            .order_by(Candidate.deleted_at.desc(), Candidate.id)
        )
    ).all()
    if not rows:
        return []
    candidates = [candidate for candidate, _ in rows]
    ids = [c.id for c in candidates]
    fingerprints = {email_fingerprint(c.email): c.id for c in candidates}
    identities = list(
        await db.scalars(
            select(CandidateLifecycleIdentity).where(
                CandidateLifecycleIdentity.organization_id == organization_id,
                (CandidateLifecycleIdentity.legacy_candidate_id.in_(ids))
                | (CandidateLifecycleIdentity.current_candidate_id.in_(ids))
                | (CandidateLifecycleIdentity.email_fingerprint.in_(list(fingerprints))),
            )
        )
    )
    by_candidate: dict[uuid.UUID, CandidateLifecycleIdentity] = {}
    wanted = set(ids)
    for identity in identities:
        keys = (
            identity.legacy_candidate_id,
            fingerprints.get(identity.email_fingerprint),
            identity.current_candidate_id,
        )
        for key in keys:
            if key is not None and key in wanted:
                by_candidate.setdefault(key, identity)
    live_owners = {
        email.lower(): owner
        for owner, email in await db.execute(
            select(Candidate.id, Candidate.email).where(
                Candidate.organization_id == organization_id,
                Candidate.deleted_at.is_(None),
                func.lower(Candidate.email).in_([c.email.lower() for c in candidates]),
            )
        )
    }
    result = []
    for candidate, count in rows:
        found = by_candidate.get(candidate.id)
        live_owner = live_owners.get(candidate.email.lower())
        if found is not None and found.current_candidate_id == candidate.id:
            # A lifecycle an earlier backfill linked to the archived profile
            # as if it were live is not a recovery: shown as not yet decided.
            permission = ReapplyPermission.PENDING.value
            eligibility = ELIGIBLE if live_owner is None else LIVE_PROFILE_EXISTS
        else:
            permission = (
                found.reapply_permission if found is not None else ReapplyPermission.PENDING.value
            )
            eligibility = _eligibility(found, live_owner)
        assert candidate.deleted_at is not None
        result.append(
            LegacyCandidate(
                candidate_id=candidate.id,
                full_name=candidate.full_name,
                deleted_at=candidate.deleted_at,
                application_count=int(count),
                identity=found,
                reapply_permission=str(permission),
                eligibility=eligibility,
            )
        )
    return result


async def grant(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate_id: uuid.UUID,
    actor: User,
    client_ip: str | None,
) -> PermissionChange:
    """Lets the person behind an archived profile apply again (once). The
    caller commits."""
    candidate = await _archived(db, organization_id, candidate_id)
    identity = await candidate_lifecycle_service.ensure_legacy_identity(
        db, organization_id=organization_id, candidate=candidate
    )
    if identity.current_candidate_id is not None:
        raise ConflictError(
            "This person has already applied again: their new profile is live.",
            code="already_recovered",
        )
    if await _live_email_owner(db, organization_id, candidate.email) is not None:
        raise ConflictError(
            "A live candidate profile already uses this email address.",
            code="live_profile_exists",
        )
    return await candidate_lifecycle_service.grant_permission(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        actor=actor,
        client_ip=client_ip,
    )


async def revoke(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate_id: uuid.UUID,
    actor: User,
    client_ip: str | None,
) -> PermissionChange:
    """Withdraws an unspent grant: the person is refused again. The caller
    commits."""
    await _archived(db, organization_id, candidate_id)
    identity = await candidate_lifecycle_service.legacy_identity_for(
        db, organization_id=organization_id, candidate_id=candidate_id
    )
    if identity is None:
        raise ConflictError(
            "There is no reapply permission to revoke for this candidate.",
            code="nothing_to_revoke",
        )
    return await candidate_lifecycle_service.revoke_permission(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        actor=actor,
        client_ip=client_ip,
    )
