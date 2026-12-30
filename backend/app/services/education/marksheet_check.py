"""The internship form's marksheet: what kind of document was uploaded
(docs/recruitment-workflow.md § 6a).

The AI names the document's *type* only. Marks, qualification and
eligibility are never judged. A file is refused only when it is confidently
something else (an Aadhaar or PAN card, a resume, ...); anything uncertain,
and any AI failure, is accepted and left for HR.
"""

import asyncio
import hashlib
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass

from app.core.exceptions import UnprocessableError
from app.core.logging import get_logger
from app.integrations.ai import (
    AIProviderError,
    AIProviderNotConfiguredError,
    get_education_ai_provider,
)
from app.integrations.ai.education import DocumentTypeAnalysis
from app.integrations.ai.extraction import extract_resume_text
from app.models.application_draft import EducationVerificationOutcome
from app.services.candidate_document_service import MarksCardUpload

logger = get_logger(__name__)

#: Refusing a file needs more certainty than anything else here: a real
#: marksheet must not be turned away on a doubtful reading.
MIN_REJECT_CONFIDENCE = 0.85
#: Below this, "it is a marksheet" isn't relied on and HR is asked to look.
MIN_IDENTIFY_CONFIDENCE = 0.6
#: The whole check, provider fallback included. After it the application
#: continues without a result.
CHECK_TIMEOUT_SECONDS = 40.0

#: How long, and for how many files, an accepted file's result is kept for
#: the submission that follows it (`check_marksheet_once`).
RESULT_TTL_SECONDS = 2 * 60 * 60
MAX_KEPT_RESULTS = 1000

MARKSHEET_IDENTIFIED = "marksheet_identified"

_UNRELATED_LABELS = {
    "AADHAAR_CARD": "an Aadhaar card",
    "PAN_CARD": "a PAN card",
    "OTHER_ID": "an identity document",
    "RESUME": "a resume",
    "OTHER_UNRELATED": "a different kind of document",
}


@dataclass(frozen=True)
class MarksheetCheck:
    """The recorded result for an accepted file."""

    outcome: EducationVerificationOutcome
    reason_code: str
    analysis: DocumentTypeAnalysis | None = None
    provider: str | None = None
    model: str | None = None
    error: str | None = None


def evaluate(analysis: DocumentTypeAnalysis) -> tuple[EducationVerificationOutcome, str]:
    """Raises only for a confidently unrelated document."""
    unrelated = _UNRELATED_LABELS.get(analysis.document_type)
    if unrelated is not None:
        if analysis.confidence >= MIN_REJECT_CONFIDENCE:
            raise UnprocessableError(
                f"This file looks like {unrelated}, not a marksheet. Please upload the "
                "marksheet for your highest relevant qualification.",
                code="marksheet_unrelated_document",
            )
        return EducationVerificationOutcome.UNCLEAR, "possibly_unrelated"
    if analysis.document_type == "ACADEMIC_CERTIFICATE":
        return EducationVerificationOutcome.UNCLEAR, "certificate_not_marksheet"
    if (
        analysis.document_type == "MARKSHEET"
        and analysis.confidence >= MIN_IDENTIFY_CONFIDENCE
    ):
        return EducationVerificationOutcome.MATCH, MARKSHEET_IDENTIFIED
    return EducationVerificationOutcome.UNCLEAR, "document_type_uncertain"


def _text_layer(upload: MarksCardUpload) -> str | None:
    if upload.content_type != "application/pdf":
        return None
    try:
        return extract_resume_text(content=upload.content, filename="document.pdf")
    except AIProviderError:
        return None


async def check_marksheet(upload: MarksCardUpload) -> MarksheetCheck:
    failed = EducationVerificationOutcome.FAILED
    provider = get_education_ai_provider()
    try:
        async with asyncio.timeout(CHECK_TIMEOUT_SECONDS):
            analysis = await provider.identify_document_type(
                content=upload.content,
                content_type=upload.content_type,
                extracted_text=_text_layer(upload),
            )
    except AIProviderNotConfiguredError as exc:
        return MarksheetCheck(failed, "ai_not_configured", error=str(exc)[:500])
    except Exception as exc:
        # Whatever went wrong is the check's failure, never the applicant's.
        logger.warning(
            "Marksheet type check failed",
            extra={"extra_fields": {"error_type": type(exc).__name__}},
        )
        return MarksheetCheck(
            failed,
            "ai_failed",
            provider=provider.name,
            model=provider.model,
            error=f"{type(exc).__name__}: {exc}"[:500],
        )
    outcome, reason_code = evaluate(analysis)
    return MarksheetCheck(
        outcome, reason_code, analysis=analysis, provider=provider.name, model=provider.model
    )


_accepted: OrderedDict[tuple[uuid.UUID, str], tuple[float, MarksheetCheck]] = OrderedDict()


async def check_marksheet_once(
    organization_id: uuid.UUID, upload: MarksCardUpload
) -> MarksheetCheck:
    """`check_marksheet`, remembering an accepted file by its content. The
    form checks the file when it is chosen and sends it again with the
    application: the same bytes then get the same answer, without another
    AI call. Kept in this process only, and never by anything the browser
    claims: when it isn't there (a restart, another worker), the file is
    simply checked again."""
    key = (organization_id, hashlib.sha256(upload.content).hexdigest())
    kept = _accepted.get(key)
    if kept is not None and time.monotonic() - kept[0] < RESULT_TTL_SECONDS:
        return kept[1]
    check = await check_marksheet(upload)
    _accepted[key] = (time.monotonic(), check)
    _accepted.move_to_end(key)
    while len(_accepted) > MAX_KEPT_RESULTS:
        _accepted.popitem(last=False)
    return check


def forget_results() -> None:
    _accepted.clear()
