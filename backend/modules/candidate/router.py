"""FastAPI router exposing candidate submissions for the Hiring Manager UI."""
import asyncio
import base64
import logging
import os
import uuid
from datetime import datetime, timezone
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Request
from fastapi.responses import FileResponse, Response

from modules.candidate.domain.models import CandidateSubmission, Candidate, ScreeningCache
from modules.identity.domain.models import User, Tenant
from modules.identity.router import get_current_user
from modules.notifications.services.notification_service import notify_candidate_shortlisted, notify_candidate_status
from modules.requisition.domain.models import CompanyProfile, Requisition
from modules.shared.db import get_session

logger = logging.getLogger("candidate_router")

router = APIRouter(prefix="/candidates", tags=["Candidates"])


def _make_workorder_id(session, requisition_id: str | None = None) -> str:
    """Generate a work order ID prefixed with company initials (e.g. BEAR-a1b2c3d4 or SDC-a1b2c3d4)."""
    initials = "CND"
    if requisition_id:
        try:
            req = session.get(Requisition, requisition_id)
            if req and req.company_profile_id:
                company = session.get(CompanyProfile, req.company_profile_id)
                if company and company.name:
                    initials = company.name[:4].upper()
        except Exception:
            pass
    return f"{initials}-{str(uuid.uuid4())[:8]}"

_make_candidate_id = _make_workorder_id

RESUME_UPLOAD_DIRS = [
    os.path.join(os.path.dirname(__file__), "..", "candidate_screening_agent", "uploads"),
    os.path.join(os.path.dirname(__file__), "..", "..", "uploads"),
    "uploads",
]


def _resume_disposition(filename: str) -> str:
    safe_name = os.path.basename(filename.replace("\\", "/")) or "resume.pdf"
    ascii_name = safe_name.encode("ascii", "ignore").decode("ascii").replace('"', "") or "resume.pdf"
    return f"inline; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(safe_name)}"


def _tenant_requisition_ids(session, tenant_id: str, user_id: str | None = None, user_role: str | None = None) -> set[str]:
    """IDs of all requisitions belonging to a tenant.
    
    When user_role is 'Hiring Manager', strictly scopes to requisitions created by that user.
    """
    if not tenant_id or (user_role == "Hiring Manager" and not user_id):
        return set()
    if user_role == "Hiring Manager":
        user_rows = session.query(Requisition).filter(Requisition.tenant_id == tenant_id, Requisition.created_by == user_id).all()
        return {r.id for r in user_rows}
    rows = session.query(Requisition).filter(Requisition.tenant_id == tenant_id).all()
    return {r.id for r in rows}


def _candidate_dict(session, row: CandidateSubmission) -> dict:
    req = None
    company = None
    if row.requisition_id:
        req = session.get(Requisition, row.requisition_id)
    if req and getattr(req, "company_profile_id", None):
        company = session.get(CompanyProfile, req.company_profile_id)
    
    comp_name = None
    if company and getattr(company, "name", None):
        comp_name = company.name
    elif req and getattr(req, "tenant_id", None):
        tenant_obj = session.get(Tenant, req.tenant_id)
        if tenant_obj and getattr(tenant_obj, "name", None):
            comp_name = tenant_obj.name
    if not comp_name and req:
        comp_name = getattr(req, "company_name", None) or getattr(req, "client_name", None)
    if not comp_name:
        comp_name = ""

    req_title = (getattr(req, "title", None) if req else None) or ""
    hm_name = (req.structured_role or {}).get("hiring_manager") if req else ""
    details = row.details or {}
    wo_id = getattr(row, "workorder_id", None) or row.id
    return {
        "id": row.id,
        "submission_id": row.id,
        "candidate_id": wo_id,
        "workorder_id": wo_id,
        "requisition_id": row.requisition_id,
        "requisition_ref": f"REQ-{str(row.requisition_id)[:6].upper()}" if row.requisition_id else None,
        "requisition_title": req_title,
        "company_name": comp_name,
        "hiring_manager_name": hm_name or "",
        "candidate_name": row.candidate_name,
        "candidate_email": row.candidate_email,
        "location": details.get("location") or getattr(row, "location", None),
        "availability": details.get("availability") or getattr(row, "availability", None),
        "experience_years": details.get("experience_years") or details.get("total_experience_years"),
        "candidate_phone": details.get("candidate_phone") or getattr(row, "candidate_phone", "") or "",
        "vendor_name": row.vendor_name,
        "filename": row.filename,
        "resume_text": row.resume_text,
        "jd_text": getattr(row, "jd_text", None) or (req.generated_jd_markdown if req else None),
        "match_score": float(row.match_score) if row.match_score is not None else None,
        "recommendation": row.recommendation,
        "status": row.status,
        "summary": row.summary,
        "matched_skills": row.matched_skills or [],
        "missing_skills": row.missing_skills or [],
        "breakdown": details.get("breakdown") or {},
        "github_evidence": details.get("github_evidence"),
        "github_url": details.get("github_url"),
        "linkedin_url": details.get("linkedin_url"),
        "projects": details.get("projects") or [],
        "experience": details.get("experience") or [],
        "education": details.get("education") or [],
        "certifications": details.get("certifications") or [],
        "skills": details.get("skills") or row.matched_skills or [],
        "hiring_manager_notes": row.hiring_manager_notes,
        "created_at": row.created_at.isoformat() if hasattr(row.created_at, 'isoformat') else str(row.created_at or ''),
    }


def _submission_access_filter(current_user):
    if current_user.role == 'Super Admin':
        return {}
    if not current_user.tenant_id:
        return {'id': {'$in': []}}
    if current_user.role in ('Recruiter', 'Vendor'):
        return {'tenant_id': current_user.tenant_id}
    if current_user.role not in ('Hiring Manager', 'Admin', 'HR', 'Director', 'Finance', 'Finance Team', 'Procurement'):
        return {'id': {'$in': []}}
    with get_session() as session:
        req_ids = list(_tenant_requisition_ids(session, current_user.tenant_id, current_user.id, current_user.role))
    return {'requisition_id': {'$in': req_ids}}


def _fetch_candidate_submissions_mongo(query_filter: dict, current_user: User, include_details: bool = False) -> list[dict]:
    """Query candidate submissions directly from MongoDB with caching and permissions."""
    from modules.shared.db import db
    query_filter = {'$and': [query_filter, _submission_access_filter(current_user)]}

    # Exclude heavy text and PDF fields for fast API responses unless detailed view requested
    projection = {"resume_pdf": 0}
    if not include_details:
        projection["resume_text"] = 0

    cursor = db["candidate_submissions"].find(query_filter, projection).sort([("match_score", -1), ("created_at", -1)])

    all_docs = list(cursor)
    # Pre-cache requisitions and companies
    req_ids = list({doc.get("requisition_id") for doc in all_docs if doc.get("requisition_id")})
    req_cache = {}
    if req_ids:
        for rd in db["requisitions"].find({"id": {"$in": req_ids}}, {"id": 1, "title": 1, "company_profile_id": 1, "company_id": 1, "company_name": 1, "client_name": 1, "structured_role": 1, "generated_jd_markdown": 1}):
            req_cache[rd.get("id")] = rd

    comp_ids = list({r.get("company_profile_id") or r.get("company_id") for r in req_cache.values() if r.get("company_profile_id") or r.get("company_id")})
    comp_cache = {}
    if comp_ids:
        for cd in db["company_profiles"].find({"id": {"$in": comp_ids}}, {"id": 1, "name": 1}):
            comp_cache[cd.get("id")] = cd.get("name")

    # Pre-cache work orders for agreement status
    all_c_ids = [doc.get("id") for doc in all_docs if doc.get("id")]
    wo_cache = {}
    if all_c_ids:
        try:
            for wod in db["work_orders"].find({
                "$or": [
                    {"workorder_id": {"$in": all_c_ids}},
                    {"candidate_id": {"$in": all_c_ids}},
                    {"id": {"$in": all_c_ids}}
                ]
            }, {"workorder_id": 1, "candidate_id": 1, "id": 1, "status": 1, "agreement_status": 1, "approved_by": 1}):
                for k in ["workorder_id", "candidate_id", "id"]:
                    if wod.get(k):
                        wo_cache[wod.get(k)] = wod
        except Exception:
            pass

    # Pre-cache interview rounds from both SQLite and MongoDB to enrich candidate cards with live AI scores and recordings
    round_cache = {}
    try:
        from modules.interview.domain.models import InterviewRound
        with get_session() as s_sess:
            all_rounds = s_sess.query(InterviewRound).filter(InterviewRound.requisition_id.in_(req_ids)).all()
            for rd in all_rounds:
                if rd.candidate_submission_id:
                    round_cache[(rd.candidate_submission_id, rd.requisition_id)] = rd
                if rd.candidate_email:
                    round_cache[(rd.candidate_email.strip().lower(), rd.requisition_id)] = rd
                if rd.candidate_name and rd.requisition_id:
                    round_cache[f"{rd.candidate_name.strip().lower()}::{rd.requisition_id}"] = rd
    except Exception:
        pass

    try:
        for m_rd in db["interview_rounds"].find({"requisition_id": {"$in": list(req_ids)}}):
            m_sub_id = m_rd.get("candidate_submission_id")
            m_email = (m_rd.get("candidate_email") or "").strip().lower()
            m_cname = (m_rd.get("candidate_name") or "").strip().lower()
            m_req_id = m_rd.get("requisition_id")
            if m_sub_id and (m_sub_id, m_req_id) not in round_cache:
                round_cache[(m_sub_id, m_req_id)] = m_rd
            if m_email and (m_email, m_rd.get("requisition_id")) not in round_cache:
                round_cache[(m_email, m_rd.get("requisition_id"))] = m_rd
            if m_cname and m_req_id and f"{m_cname}::{m_req_id}" not in round_cache:
                round_cache[f"{m_cname}::{m_req_id}"] = m_rd
    except Exception:
        pass

    results = []
    for doc in all_docs:
        req_id = doc.get("requisition_id")
        req_doc = req_cache.get(req_id, {})
        req_title = req_doc.get("title") or ""
        comp_id = req_doc.get("company_profile_id") or req_doc.get("company_id")
        comp_name = comp_cache.get(comp_id) or req_doc.get("company_name") or req_doc.get("client_name") or ""
        
        details = doc.get("details") or {}
        created_val = doc.get("created_at")
        hm_name = (req_doc.get("structured_role") or {}).get("hiring_manager") or ""
        doc_id = doc.get("id")
        wo_match = wo_cache.get(doc_id) or {}
        agr_status = wo_match.get("agreement_status") or wo_match.get("status") or "Draft"
        if agr_status == "ACTIVE":
            agr_status = "Draft"

        # Resolve matching interview round
        cand_email_key = (doc.get("candidate_email") or "").strip().lower()
        cand_name_key = (doc.get("candidate_name") or "").strip().lower()
        linked_cand_id = doc.get("candidate_id")

        matched_round = (
            round_cache.get((doc_id, req_id))
            or (round_cache.get((linked_cand_id, req_id)) if linked_cand_id else None)
            or (round_cache.get((cand_email_key, req_id)) if cand_email_key else None)
            or (round_cache.get(f"{cand_name_key}::{req_id}") if cand_name_key and req_id else None)
        )

        int_score = doc.get("interview_score")
        int_result = doc.get("interview_result")
        int_summary = doc.get("interview_summary")
        int_round_id = doc.get("round_id")
        int_recording_url = doc.get("recording_url")
        int_status = doc.get("round_status") or doc.get("interview_status")

        if matched_round:
            m_id = matched_round.get("id") if isinstance(matched_round, dict) else matched_round.id
            if not int_round_id:
                int_round_id = m_id
            if int_score is None:
                ca = (matched_round.get("communication_analysis") if isinstance(matched_round, dict) else matched_round.communication_analysis) or {}
                sc = ca.get("overall_score")
                if sc is not None and str(sc).isdigit():
                    int_score = int(sc)
            if not int_result:
                ev = (matched_round.get("evaluation") if isinstance(matched_round, dict) else matched_round.evaluation) or {}
                int_result = ev.get("result")
            if not int_summary:
                ev = (matched_round.get("evaluation") if isinstance(matched_round, dict) else matched_round.evaluation) or {}
                ca = (matched_round.get("communication_analysis") if isinstance(matched_round, dict) else matched_round.communication_analysis) or {}
                int_summary = ca.get("summary") or ev.get("notes") or ""
            if not int_recording_url:
                rec_url = matched_round.get("recording_url") if isinstance(matched_round, dict) else matched_round.recording_url
                int_recording_url = rec_url or (f"/api/interviews/rounds/{m_id}/recording" if m_id else None)
            if not int_status:
                int_status = matched_round.get("status") if isinstance(matched_round, dict) else matched_round.status

        results.append({
            "id": doc_id,
            "submission_id": doc_id,
            "manual_shortlist": doc.get('manual_shortlist') is True,
            "manual_shortlist_reason": doc.get('manual_shortlist_reason') or '',
            "workorder_id": wo_match.get("workorder_id") or doc_id,
            "agreement_status": agr_status,
            "agreement_approved_by": wo_match.get("approved_by") or "",
            "requisition_id": req_id,
            "requisition_ref": f"REQ-{str(req_id)[:6].upper()}" if req_id else None,
            "requisition_title": req_title,
            "company_name": comp_name,
            "hiring_manager_name": hm_name,
            "candidate_name": doc.get("candidate_name"),
            "candidate_email": doc.get("candidate_email"),
            "location": doc.get("location") or details.get("location"),
            "availability": doc.get("availability") or details.get("availability"),
            "experience_years": doc.get("experience_years") or details.get("experience_years") or details.get("total_experience_years"),
            "candidate_phone": details.get("candidate_phone") or doc.get("candidate_phone") or "",
            "vendor_name": doc.get("vendor_name") or "bridgeon",
            "filename": doc.get("filename"),
            "resume_text": doc.get("resume_text", ""),
            "jd_text": doc.get("jd_text") or req_doc.get("generated_jd_markdown") or "",
            "match_score": float(doc.get("match_score")) if doc.get("match_score") is not None else None,
            "recommendation": doc.get("recommendation"),
            "status": doc.get("status"),
            "summary": doc.get("summary"),
            "matched_skills": doc.get("matched_skills") or [],
            "missing_skills": doc.get("missing_skills") or [],
            "breakdown": details.get("breakdown") or {},
            "github_evidence": details.get("github_evidence"),
            "github_url": details.get("github_url"),
            "linkedin_url": details.get("linkedin_url"),
            "projects": details.get("projects") or [],
            "experience": details.get("experience") or [],
            "education": details.get("education") or [],
            "certifications": details.get("certifications") or [],
            "skills": details.get("skills") or doc.get("matched_skills") or [],
            "hiring_manager_notes": doc.get("hiring_manager_notes"),
            "interview_score": int_score,
            "interview_result": int_result,
            "interview_summary": int_summary,
            "round_id": int_round_id,
            "round_status": int_status,
            "recording_url": int_recording_url,
            "meeting_link": doc.get("meeting_link") or (f"/interview/room/{int_round_id}" if int_round_id else None),
            "created_at": created_val.isoformat() if hasattr(created_val, "isoformat") else str(created_val or ""),
        })
    # Deduplicate results by submission id and by (candidate identity, requisition_id)
    # Merge interview details if one duplicate carries interview findings
    deduped_results = []
    seen_ids = set()
    seen_indices = {}

    for item in results:
        sub_id = item.get("id") or item.get("submission_id")
        if sub_id and sub_id in seen_ids:
            continue

        c_email = (item.get("candidate_email") or "").strip().lower()
        c_name = (item.get("candidate_name") or "").strip().lower()
        r_id = str(item.get("requisition_id") or "")

        cand_key = c_email if c_email else c_name
        composite_key = f"{cand_key}::{r_id}" if cand_key else None
        name_key = f"{c_name}::{r_id}" if c_name else None

        matched_existing_key = None
        if composite_key and composite_key in seen_indices:
            matched_existing_key = composite_key
        elif name_key and name_key in seen_indices:
            matched_existing_key = name_key

        if matched_existing_key:
            existing_idx = seen_indices[matched_existing_key]
            existing = deduped_results[existing_idx]
            # Merge interview fields onto existing record if existing lacks them
            for field in ("interview_score", "interview_result", "interview_summary", "round_id", "round_status", "recording_url", "meeting_link"):
                if not existing.get(field) and item.get(field):
                    existing[field] = item[field]
            if existing.get("match_score") is None or (item.get("match_score") and item["match_score"] > existing["match_score"]):
                existing["match_score"] = item["match_score"]
            continue

        if sub_id:
            seen_ids.add(sub_id)
        if composite_key:
            seen_indices[composite_key] = len(deduped_results)
        if name_key:
            seen_indices[name_key] = len(deduped_results)

        deduped_results.append(item)

    return deduped_results


@router.delete("/submissions/{candidate_id}")
@router.delete("/{candidate_id}")
def delete_candidate_submission(
    candidate_id: str,
    current_user: User = Depends(get_current_user),
) -> dict:
    """Delete a candidate submission from candidate_submissions and candidates collections."""
    from modules.shared.db import db
    from bson import ObjectId

    q = {"$or": [
        {"id": candidate_id},
        {"submission_id": candidate_id},
        {"candidate_id": candidate_id},
    ]}
    try:
        q["$or"].append({"_id": ObjectId(candidate_id)})
    except Exception:
        pass

    res_sub = db["candidate_submissions"].delete_many({'$and': [q, _submission_access_filter(current_user)]})
    # Company staff may delete an application, never the vendor's shared profile.
    bank_scope = {} if current_user.role == 'Super Admin' else {'tenant_id': current_user.tenant_id, 'id': {'$in': []}}
    if current_user.role in ('Recruiter', 'Vendor') and current_user.tenant_id:
        bank_scope = {'tenant_id': current_user.tenant_id}
    res_cand = db["candidates"].delete_many({'$and': [q, bank_scope]})
    deleted_total = (res_sub.deleted_count or 0) + (res_cand.deleted_count or 0)

    if deleted_total == 0:
        raise HTTPException(status_code=404, detail="Candidate submission not found")

    return {
        "status": "success",
        "message": f"Candidate submission {candidate_id} deleted successfully.",
        "deleted_count": deleted_total,
    }


@router.get("")
def list_candidates(
    status: str | None = None,
    requisition_id: str | None = None,
    include_details: bool = False,
    refresh: bool = False,
    current_user: User = Depends(get_current_user),
) -> list[dict]:
    """List candidate submissions, optionally filtered by status and/or requisition."""
    from modules.shared.cache import cache as _cache
    cache_key = f"cands_list:{current_user.id}:{current_user.role}:{status or 'all'}:{requisition_id or 'all'}:{include_details}"
    cached = _cache.get(cache_key)
    if cached is not None and not refresh:
        return cached

    query_filter = {}
    if status:
        if status == "Accepted":
            query_filter["status"] = {"$in": ["Accepted", "Offer Extended", "Offer Accepted", "Hired"]}
        elif status == "Shortlisted":
            query_filter["status"] = {"$in": ["Shortlisted", "Accepted", "Offer Extended", "Offer Accepted", "Under Review", "Hired"]}
        else:
            query_filter["status"] = status
    if requisition_id:
        query_filter["requisition_id"] = requisition_id
    res = _fetch_candidate_submissions_mongo(query_filter, current_user, include_details=include_details)
    _cache.set(cache_key, res, ttl=20)
    return res


@router.get("/shortlisted")
def list_shortlisted(current_user: User = Depends(get_current_user)) -> list[dict]:
    """Shortcut for the shortlisted candidates queue (strictly verified: must have completed AI screening interview)."""
    from modules.shared.cache import cache as _cache
    cache_key = f"shortlisted_list:{current_user.id}:{current_user.role}"
    cached = _cache.get(cache_key)
    if cached is not None:
        return cached

    from modules.shared.db import db, get_session
    from modules.interview.domain.models import InterviewRound

    candidates = _fetch_candidate_submissions_mongo(
        {'$or': [{"status": {"$in": ["Shortlisted", "Accepted", "Offer Extended", "Offer Accepted", "Under Review", "Hired"]}}, {'manual_shortlist': True, 'status': {'$in': ['Screened', 'Shortlisted']}}]},
        current_user
    )

    # Collect all completed interview round emails and IDs from SQLite and MongoDB
    req_ids = list({c.get("requisition_id") for c in candidates if c.get("requisition_id")})
    completed_emails = set()
    completed_ids = set()
    try:
        with get_session() as session:
            sql_rounds = session.query(InterviewRound).filter(InterviewRound.status == "Completed", InterviewRound.requisition_id.in_(req_ids)).all()
            for r in sql_rounds:
                if r.candidate_email:
                    completed_emails.add((r.candidate_email.strip().lower(), r.requisition_id))
                if r.candidate_submission_id:
                    completed_ids.add((r.candidate_submission_id, r.requisition_id))
    except Exception:
        pass

    try:
        mongo_rounds = list(db["interview_rounds"].find({"status": "Completed", "requisition_id": {"$in": req_ids}}, {"candidate_email": 1, "candidate_submission_id": 1, "requisition_id": 1}))
        for mr in mongo_rounds:
            if mr.get("candidate_email"):
                completed_emails.add((mr["candidate_email"].strip().lower(), mr.get("requisition_id")))
            if mr.get("candidate_submission_id"):
                completed_ids.add((mr["candidate_submission_id"], mr.get("requisition_id")))
    except Exception:
        pass

    verified = []
    stale_to_demote = []
    for c in candidates:
        st = c.get("status")
        # Post-shortlist pipeline stages are preserved
        if st in ("Accepted", "Offer Extended", "Offer Accepted", "Hired", "Under Review"):
            verified.append(c)
            continue

        c_email = (c.get("candidate_email") or "").strip().lower()
        c_id = c.get("id") or c.get("submission_id")
        has_completed_interview = (
            (c_id and (c_id, c.get("requisition_id")) in completed_ids)
            or (c_email and (c_email, c.get("requisition_id")) in completed_emails)
            or (c.get("interview_score") is not None)
            or (c.get("round_status") == "Completed")
        )

        if has_completed_interview or c.get('manual_shortlist') is True:
            verified.append(c)
        else:
            # Candidate was marked Shortlisted without an interview -> auto-correct to Screened
            stale_to_demote.append((c_id, c_email, c.get("requisition_id")))

    if stale_to_demote:
        try:
            for s_id, s_email, s_req in stale_to_demote:
                or_clause = []
                if s_id:
                    or_clause.append({"id": s_id})
                    or_clause.append({"submission_id": s_id})
                if s_email:
                    if s_req:
                        or_clause.append({"candidate_email": s_email, "requisition_id": s_req})
                    else:
                        or_clause.append({"candidate_email": s_email})
                if or_clause:
                    db["candidate_submissions"].update_many(
                        {"$or": or_clause, "status": "Shortlisted"},
                        {"$set": {"status": "Screened", "shortlisted_at": None}}
                    )
        except Exception as demote_err:
            logger.warning(f"Error auto-demoting un-interviewed candidates: {demote_err}")

    _cache.set(cache_key, verified, ttl=20)
    return verified


@router.get("/bank")
def list_bank_candidates(current_user: User = Depends(get_current_user)) -> list[dict]:
    """Fetch all candidates stored in the candidates collection for this tenant/vendor."""
    from modules.shared.db import db
    query_filter = {}
    if current_user.role != "Super Admin":
        if not current_user.tenant_id:
            return []
        if current_user.role == "Hiring Manager":
            with get_session() as session:
                req_ids = list(_tenant_requisition_ids(session, current_user.tenant_id, current_user.id, current_user.role))
            linked_ids = [s['candidate_id'] for s in db['candidate_submissions'].find(
                {'requisition_id': {'$in': req_ids}}, {'candidate_id': 1}) if s.get('candidate_id')]
            query_filter = {'id': {'$in': linked_ids}}
        else:
            query_filter = {"tenant_id": current_user.tenant_id}
    
    projection = {"resume_pdf": 0, "extracted_text": 0}
    cursor = db["candidates"].find(query_filter, projection).sort("created_at", -1)
    results = []
    for c in cursor:
        created_val = c.get("created_at")
        results.append({
            "id": c.get("id") or str(c.get("_id")),
            "candidate_name": c.get("candidate_name") or "",
            "candidate_title": c.get("candidate_title") or "",
            "candidate_email": c.get("candidate_email") or "",
            "candidate_phone": c.get("candidate_phone") or "",
            "vendor_company_name": c.get("vendor_company_name") or "",
            "skills": c.get("skills") or [],
            "filename": c.get("filename") or "",
            "summary": c.get("summary") or "",
            "created_at": created_val.isoformat() if hasattr(created_val, "isoformat") else (str(created_val) if created_val else None),
            "details": c.get("details") or {},
        })
    return results


def resume_mime(data, filename):
    from .document_scan import document_type
    return {
        'doc': 'application/msword',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }.get(document_type(data, filename), 'application/pdf')


def resume_text_preview(data, filename, row):
    from .document_scan import scan_document
    pages = (row.get('resume_scan') or {}).get('pages') or []
    if not pages and data:
        try:
            pages = scan_document(data, filename, use_ocr=False)['pages']
        except Exception:
            pass
    if not any(page['text'].strip() for page in pages):
        text = row.get('extracted_text') or row.get('resume_text')
        if text:
            pages = [{'page': None, 'text': text}]
    if not any(page['text'].strip() for page in pages):
        raise HTTPException(422, 'Readable text is unavailable for this resume.')
    from fastapi.responses import JSONResponse
    return JSONResponse({'pages': pages}, headers={'Cache-Control': 'private, no-store'})


@router.get("/bank/{candidate_id}/resume-pdf")
@router.get('/manager/{candidate_id}/resume')
def get_manager_candidate_resume(candidate_id: str, current_user: User = Depends(get_current_user), view: str = ""):
    """Original resume only, authorized through the manager's own requisition application."""
    from modules.shared.db import db
    if current_user.role not in ('Hiring Manager', 'Admin', 'HR', 'Director') or not current_user.tenant_id:
        raise HTTPException(status_code=403, detail='Hiring manager access required')
    doc = db['candidate_submissions'].find_one({'$and': [
        _submission_access_filter(current_user),
        {'$or': [{'id': candidate_id}, {'submission_id': candidate_id}]}
    ]})
    if not doc:
        raise HTTPException(status_code=404, detail='Candidate application not found in your requisitions')
    if not doc.get('resume_pdf') and not doc.get('resume_text') and not doc.get('extracted_text') and doc.get('candidate_id'):
        linked = db['candidates'].find_one({'id': doc['candidate_id'], '$or': [{'tenant_id': current_user.tenant_id}, {'tenant_id': {'$exists': False}}, {'tenant_id': None}]})
        if linked and str(linked.get('candidate_email') or '').lower() == str(doc.get('candidate_email') or '').lower():
            doc = linked
    headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'}
    if doc.get('resume_pdf'):
        try:
            contents = base64.b64decode(doc['resume_pdf'], validate=True)
        except Exception:
            raise HTTPException(status_code=422, detail='The stored resume file is unreadable')
        filename = doc.get('filename') or 'resume.pdf'
        media_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' if filename.lower().endswith('.docx') else 'application/pdf'
        return Response(contents, media_type=media_type, headers={**headers, 'Content-Disposition': _resume_disposition(filename)})
    text = doc.get('resume_text') or doc.get('extracted_text')
    if text:
        return Response(text, media_type='text/plain', headers=headers)
    raise HTTPException(status_code=404, detail='No resume has been uploaded for this candidate')


@router.get("/bank/{candidate_id}/resume")
@router.get("/{candidate_id}/resume-pdf")
@router.get("/{candidate_id}/resume")
def get_candidate_resume(candidate_id: str, current_user: User = Depends(get_current_user), view: str = ""):
    """Serve the resume PDF for a candidate directly from MongoDB (candidate_submissions or candidates bank)."""
    from fastapi.responses import Response
    from modules.shared.db import db
    from bson import ObjectId
    if current_user.role in ('Hiring Manager', 'Admin', 'HR', 'Director'):
        return get_manager_candidate_resume(candidate_id, current_user, view)

    bank_scope = {} if current_user.role == 'Super Admin' else {'tenant_id': current_user.tenant_id, 'id': {'$in': []}}
    if current_user.role in ('Recruiter', 'Vendor') and current_user.tenant_id:
        bank_scope = {'tenant_id': current_user.tenant_id}
    doc = None
    # 1. Look in candidate_submissions by string ID
    doc = db["candidate_submissions"].find_one({"$and": [{"id": candidate_id}, _submission_access_filter(current_user)]})
    if not doc:
        try:
            doc = db["candidate_submissions"].find_one({"$and": [{"_id": ObjectId(candidate_id)}, _submission_access_filter(current_user)]})
        except Exception:
            pass

    # 2. Look in candidates (Candidate Bank)
    if not doc or not doc.get("resume_pdf"):
        bank_doc = db["candidates"].find_one({"$and": [{"id": candidate_id}, bank_scope]})
        if not bank_doc:
            try:
                bank_doc = db["candidates"].find_one({"$and": [{"_id": ObjectId(candidate_id)}, bank_scope]})
            except Exception:
                pass
        if bank_doc:
            if bank_doc.get("resume_pdf") or not doc:
                doc = bank_doc

    # 3. If still not found by ID, look up by candidate name or email if matched in submission
    if doc and not doc.get("resume_pdf"):
        cand_email = doc.get("candidate_email")
        cand_name = doc.get("candidate_name")
        match_q = []
        if cand_email:
            match_q.append({"candidate_email": cand_email})
        if cand_name:
            match_q.append({"candidate_name": cand_name})
        if match_q:
            alt_doc = db["candidates"].find_one({"$and": [{"$or": match_q, "resume_pdf": {"$exists": True, "$ne": None}}, bank_scope]})
            if not alt_doc:
                alt_doc = db["candidate_submissions"].find_one({"$and": [{"$or": match_q, "resume_pdf": {"$exists": True, "$ne": None}}, _submission_access_filter(current_user)]})
            if alt_doc and alt_doc.get("resume_pdf"):
                doc = alt_doc

    if doc and doc.get("resume_pdf"):
        try:
            resume_bytes = base64.b64decode(doc["resume_pdf"])
            filename = doc.get("filename") or f"{doc.get('candidate_name', 'resume')}.pdf"
            media_type = resume_mime(resume_bytes, filename)
            if view == 'text':
                return resume_text_preview(resume_bytes, filename, doc)
            return Response(
                content=resume_bytes,
                media_type=media_type,
                headers={
                    "Content-Disposition": _resume_disposition(filename),
                }
            )
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error decoding resume_pdf from DB for {candidate_id}: {e}")

    # 4. Disk fallback (for local development)
    if doc and doc.get("filename"):
        fname = doc.get("filename")
        for directory in RESUME_UPLOAD_DIRS:
            if not directory:
                continue
            path = os.path.join(directory, fname)
            if os.path.exists(path):
                if view == 'text':
                    with open(path, 'rb') as original:
                        return resume_text_preview(original.read(), fname, doc)
                return FileResponse(
                    path,
                    media_type=resume_mime(b"", fname),
                    filename=fname,
                )

    if view == "text":
        return resume_text_preview(None, "", doc or {})

    # 5. Dynamic PDF generation fallback from profile data
    if doc:
        try:
            import pymupdf
            pdf_doc = pymupdf.open()
            page = pdf_doc.new_page(width=595, height=842)

            name = (doc.get("candidate_name") or "Candidate Resume").strip().upper()
            title = (doc.get("candidate_title") or "").strip()
            email = (doc.get("candidate_email") or "").strip()
            phone = (doc.get("candidate_phone") or (doc.get("details") or {}).get("candidate_phone") or "").strip()
            vendor = (doc.get("vendor_company_name") or doc.get("vendor_name") or "").strip()
            skills = doc.get("skills") or doc.get("matched_skills") or []
            summary = (doc.get("summary") or "").strip()
            details = doc.get("details") or {}
            experience = details.get("experience") or []
            education = details.get("education") or []
            projects = details.get("projects") or []

            # Header
            page.insert_text((50, 60), name, fontsize=18, fontname="helv", color=(0.06, 0.09, 0.16))
            y = 80
            if title:
                page.insert_text((50, y), title, fontsize=11, fontname="helv", color=(0.25, 0.35, 0.5))
                y += 18

            contact_parts = []
            if email:
                contact_parts.append(email)
            if phone:
                contact_parts.append(phone)
            if vendor and vendor.lower() != "direct applicant":
                contact_parts.append(f"Represented by: {vendor}")
            elif vendor:
                contact_parts.append("Direct Portal Applicant")

            if contact_parts:
                page.insert_text((50, y), "  •  ".join(contact_parts), fontsize=9, fontname="helv", color=(0.4, 0.45, 0.5))
                y += 14

            page.draw_line((50, y), (545, y), color=(0.82, 0.85, 0.9), width=1)
            y += 24

            # Summary
            if summary:
                page.insert_text((50, y), "PROFESSIONAL SUMMARY", fontsize=10, fontname="helv", color=(0.1, 0.15, 0.25))
                y += 14
                summary_rect = pymupdf.Rect(50, y, 545, y + 60)
                page.insert_textbox(summary_rect, summary, fontsize=9.5, fontname="helv", color=(0.25, 0.3, 0.35))
                y += 65

            # Skills
            if skills:
                page.insert_text((50, y), "CORE TECHNICAL COMPETENCIES", fontsize=10, fontname="helv", color=(0.1, 0.15, 0.25))
                y += 14
                skills_str = ", ".join(skills if isinstance(skills, list) else [str(skills)])
                skills_rect = pymupdf.Rect(50, y, 545, y + 45)
                page.insert_textbox(skills_rect, skills_str, fontsize=9.5, fontname="helv", color=(0.25, 0.3, 0.35))
                y += 50

            # Experience
            if experience:
                page.insert_text((50, y), "WORK EXPERIENCE & BACKGROUND", fontsize=10, fontname="helv", color=(0.1, 0.15, 0.25))
                y += 14
                exp_text = "\n".join([f"• {e}" if isinstance(e, str) else f"• {e.get('role', '')} at {e.get('company', '')}" for e in experience[:5]])
                exp_rect = pymupdf.Rect(50, y, 545, y + 100)
                page.insert_textbox(exp_rect, exp_text, fontsize=9, fontname="helv", color=(0.25, 0.3, 0.35))
                y += 110

            # Education & Projects
            if education or projects:
                page.insert_text((50, y), "EDUCATION & PROJECTS", fontsize=10, fontname="helv", color=(0.1, 0.15, 0.25))
                y += 14
                items = []
                for ed in education[:3]:
                    items.append(f"• Education: {ed if isinstance(ed, str) else str(ed)}")
                for pr in projects[:3]:
                    items.append(f"• Project: {pr if isinstance(pr, str) else str(pr)}")
                extra_text = "\n".join(items)
                extra_rect = pymupdf.Rect(50, y, 545, y + 80)
                page.insert_textbox(extra_rect, extra_text, fontsize=9, fontname="helv", color=(0.25, 0.3, 0.35))

            # Footer
            page.draw_line((50, 800), (545, 800), color=(0.88, 0.9, 0.93), width=0.8)
            page.insert_text((50, 814), "TermJobs Verified Candidate Profile", fontsize=8, fontname="helv", color=(0.55, 0.6, 0.65))

            gen_bytes = pdf_doc.tobytes()
            safe_name = (doc.get("candidate_name") or "candidate").replace(" ", "_")
            return Response(
                content=gen_bytes,
                media_type="application/pdf",
                headers={
                    "Content-Disposition": _resume_disposition(f"{safe_name}_Resume.pdf"),
                    "Content-Type": "application/pdf",
                }
            )
        except Exception as g_err:
            logger.error(f"Fallback resume generation failed for {candidate_id}: {g_err}")

    raise HTTPException(status_code=404, detail="Resume PDF not found for this candidate")


@router.get("/{candidate_id}")
def get_candidate(candidate_id: str, current_user: User = Depends(get_current_user)) -> dict:
    with get_session() as session:
        row = session.get(CandidateSubmission, candidate_id)
        if row is None:
            raise HTTPException(status_code=404, detail="candidate not found")
        if current_user.role != "Super Admin":
            tenant_reqs = _tenant_requisition_ids(session, current_user.tenant_id, user_id=current_user.id, user_role=current_user.role)
            if row.requisition_id not in tenant_reqs:
                raise HTTPException(
                    status_code=403,
                    detail="You do not have access to this candidate",
                )
        return _candidate_dict(session, row)


@router.post("/{submission_id}/notes")
def add_candidate_note(submission_id: str, body: dict, current_user: User = Depends(get_current_user)):
    if current_user.role not in ('Hiring Manager', 'Admin', 'HR', 'Super Admin'):
        raise HTTPException(status_code=403, detail='Hiring staff access required')
    get_candidate(submission_id, current_user=current_user)
    text = str(body.get('text') or '').strip()
    if not text or len(text) > 5000:
        raise HTTPException(status_code=400, detail='A note between 1 and 5000 characters is required')
    with get_session() as session:
        row = session.get(CandidateSubmission, submission_id)
        entry = f"{datetime.now(timezone.utc).isoformat()} · {current_user.name or current_user.email}: {text}"
        row.hiring_manager_notes = '\n'.join(filter(None, [row.hiring_manager_notes, entry]))
        session.commit()
        from modules.shared.cache import cache
        cache.clear()
        return {'notes': row.hiring_manager_notes}


@router.patch("/{submission_id}/status")
def update_submission_status(
    submission_id: str,
    body: dict,
    current_user: User = Depends(get_current_user)
) -> dict:
    """Update candidate submission status (e.g. Shortlisted, Rejected)."""
    from modules.shared.db import db as access_db
    if not access_db['candidate_submissions'].find_one({'$and': [{'id': submission_id}, _submission_access_filter(current_user)]}):
        raise HTTPException(status_code=403, detail='Candidate access denied')
    new_status = body.get("status")
    if not new_status:
        raise HTTPException(status_code=400, detail="status field is required")
    with get_session() as session:
        sub = session.get(CandidateSubmission, submission_id)
        if not sub:
            raise HTTPException(status_code=404, detail="Candidate submission not found")

        if new_status in ("Shortlisted", "Accepted", "Under Review"):
            from modules.requisition.domain.models import Requisition
            from modules.shared.db import db as mongo_db
            req_obj = session.get(Requisition, sub.requisition_id)
            if req_obj:
                s_role = req_obj.structured_role or {}
                prefill = dict((req_obj.intake_meta or {}).get("prefill") or {})
                limit = (
                    req_obj.vendor_candidate_limit
                    or s_role.get("vendor_candidate_limit")
                    or prefill.get("vendor_candidate_limit")
                    or prefill.get("candidate_limit")
                    or s_role.get("headcount")
                    or 1
                )
                v_name = getattr(sub, "vendor_name", None) or ""
                if v_name:
                    existing_count = mongo_db["candidate_submissions"].count_documents({
                        "requisition_id": sub.requisition_id,
                        "vendor_name": v_name,
                        "status": {"$in": ["Shortlisted", "Accepted", "Under Review"]},
                        "id": {"$ne": sub.id}
                    })
                    if existing_count >= limit:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Maximum candidate submission limit of {limit} reached for vendor '{v_name}' on this requisition."
                        )

        sub.status = new_status
        sub.updated_at = datetime.now(timezone.utc)
        session.add(sub)
        session.commit()

    # Sync status change to MongoDB candidate_submissions
    try:
        from modules.shared.db import db
        db["candidate_submissions"].update_one(
            {"id": submission_id},
            {"$set": {"status": new_status, "updated_at": datetime.now(timezone.utc).isoformat()}}
        )
    except Exception as mongo_err:
        print(f"Failed to sync status update to MongoDB: {mongo_err}")

    # Notify the opposite party: company actions reach the vendor recruiters,
    # recruiter shortlist actions reach the company side.
    try:
        vendor_tenant_id = getattr(sub, "tenant_id", None) or ""
        is_company_actor = current_user.role in ("Admin", "HR", "Hiring Manager", "Director")
        if is_company_actor:
            notify_candidate_status(
                requisition_id=sub.requisition_id,
                candidate_name=sub.candidate_name,
                new_status=new_status,
                vendor_tenant_id=vendor_tenant_id,
                match_score=sub.match_score,
            )
        elif new_status == "Shortlisted":
            notify_candidate_shortlisted(
                requisition_id=sub.requisition_id,
                candidate_name=sub.candidate_name,
                vendor_name=getattr(current_user, "tenant_name", None) or getattr(current_user, "name", None) or sub.vendor_name or "Vendor A",
                match_score=sub.match_score,
            )

        # Notify Super Admin whenever a candidate is selected/accepted by Hiring Manager
        if new_status in ("Accepted", "Selected", "Hired", "Selected by HR (Onboarding)"):
            from modules.notifications.services.notification_service import notify_candidate_selected_by_hm
            comp_name = getattr(current_user, "tenant_name", None) or ""
            notify_candidate_selected_by_hm(
                requisition_id=sub.requisition_id,
                candidate_name=sub.candidate_name,
                company_name=comp_name,
                hiring_manager_name=current_user.name,
                hiring_manager_email=current_user.email,
                candidate_email=sub.candidate_email,
                candidate_id=getattr(sub, "candidate_id", None) or getattr(sub, "workorder_id", None) or sub.id,
                submission_id=sub.id,
                match_score=sub.match_score,
                notes=body.get("notes") or body.get("remark") or "",
            )
    except Exception as notify_exc:  # noqa: BLE001
        print(f"Notification error on status change: {notify_exc}")

    try:
        from modules.shared.cache import cache as _cache
        _cache.clear()
    except Exception:
        pass

    return {
        "status": "success",
        "message": f"Candidate status updated to {new_status}",
        "submission_id": submission_id,
        "new_status": new_status
    }


@router.post("/bank/upload")
async def upload_bank_candidates(
    files: list[UploadFile] | None = File(None),
    name: str | None = Form(None),
    email: str | None = Form(None),
    phone: str | None = Form(None),
    vendor_company_name: str | None = Form(None),
    candidate_title: str | None = Form(None),
    current_user: User = Depends(get_current_user)
) -> dict:
    """Add candidates to candidate bank via AI multi-resume parsing (Groq LLM) or manual form entry."""
    import tempfile
    import asyncio
    from modules.resume_screener.pipeline.extractor import extract_text as _extract_text_new
    from modules.candidate.extractor import extract_candidate_profile
    
    vendor_company = vendor_company_name or getattr(current_user, "tenant_name", None) or "bridgeon"
    saved_candidates = []
    
    # Filter valid files if provided
    valid_files = [f for f in (files or []) if f and f.filename]
    
    with get_session() as session:
        if valid_files:
            with tempfile.TemporaryDirectory() as temp_dir_str:
                sem = asyncio.Semaphore(5)  # Process up to 5 resumes concurrently
                
                async def process_file(file: UploadFile):
                    async with sem:
                        file_path = os.path.join(temp_dir_str, file.filename)
                        content = await file.read()
                        with open(file_path, "wb") as buffer:
                            buffer.write(content)
                        
                        pdf_base64_data = base64.b64encode(content).decode("utf-8")
                        file_type = "docx" if file.filename.lower().endswith(".docx") else "pdf"
                        
                        try:
                            extracted_text = _extract_text_new(file_path, file_type)
                        except Exception as ex:
                            print(f"Text extraction failed for {file.filename}: {ex}")
                            extracted_text = ""
                            
                        # If single upload and manual candidate details are already provided,
                        # use fast regex fallback extraction for skills and summary to eliminate lag.
                        # Otherwise (e.g. bulk AI upload), use extract_candidate_profile with fast Groq model.
                        is_manual_entry = bool(len(valid_files) == 1 and (name or email))
                        if is_manual_entry:
                            from modules.candidate.extractor import _build_fallback_profile
                            fb_prof = _build_fallback_profile(extracted_text, file.filename)
                            profile = {
                                "candidate_name": (name.strip() if name else None) or fb_prof.get("candidate_name") or "Candidate",
                                "candidate_email": (email.strip() if email else None) or fb_prof.get("candidate_email"),
                                "candidate_phone": (phone.strip() if phone else None) or fb_prof.get("candidate_phone"),
                                "candidate_title": (candidate_title.strip() if candidate_title else None) or fb_prof.get("candidate_title") or "Software Engineer",
                                "skills": fb_prof.get("skills") or [],
                                "summary": fb_prof.get("summary") or f"{name or 'Candidate'} - {candidate_title or 'Software Engineer'}",
                                "experience_years": fb_prof.get("experience_years"),
                            }
                        else:
                            profile = await extract_candidate_profile(extracted_text, file.filename)
                        
                        # Apply manual overrides if explicitly provided (for single upload)
                        final_name = (name if len(valid_files) == 1 and name else None) or profile.get("candidate_name") or "Candidate"
                        final_email = (email if len(valid_files) == 1 and email else None) or profile.get("candidate_email")
                        final_phone = (phone if len(valid_files) == 1 and phone else None) or profile.get("candidate_phone")
                        final_title = (candidate_title if len(valid_files) == 1 and candidate_title else None) or profile.get("candidate_title") or "Software Engineer"
                        final_vendor = vendor_company
                        
                        return {
                            "filename": file.filename,
                            "name": final_name,
                            "email": final_email,
                            "phone": final_phone,
                            "title": final_title,
                            "vendor": final_vendor,
                            "skills": profile.get("skills") or [],
                            "summary": profile.get("summary") or "",
                            "extracted_text": extracted_text,
                            "resume_pdf": pdf_base64_data,
                            "details": {"experience_years": profile.get("experience_years")}
                        }
                
                extracted_results = await asyncio.gather(*[process_file(f) for f in valid_files], return_exceptions=True)
                
                for item in extracted_results:
                    if isinstance(item, Exception):
                        print(f"Error processing candidate file: {item}")
                        continue
                    
                    final_name = item["name"]
                    final_email = item["email"]
                    final_phone = item["phone"]
                    final_title = item["title"]
                    final_vendor = item["vendor"]
                    
                    # Upsert candidate in database
                    existing = None
                    if final_email:
                        existing = session.query(Candidate).filter(
                            Candidate.tenant_id == current_user.tenant_id,
                            Candidate.candidate_email == final_email
                        ).first()
                    if not existing and item["filename"]:
                        existing = session.query(Candidate).filter(
                            Candidate.tenant_id == current_user.tenant_id,
                            Candidate.filename == item["filename"]
                        ).first()
                        
                    if existing:
                        existing.candidate_name = final_name
                        existing.candidate_title = final_title
                        existing.candidate_email = final_email
                        existing.candidate_phone = final_phone
                        existing.skills = item["skills"]
                        existing.summary = item["summary"]
                        existing.vendor_company_name = final_vendor
                        existing.extracted_text = item["extracted_text"]
                        if existing.resume_pdf != item["resume_pdf"]:
                            existing.resume_scan = {}
                        existing.resume_pdf = item["resume_pdf"]
                        existing.details = item["details"]
                        existing.updated_at = datetime.now(timezone.utc)
                        session.add(existing)
                        saved_candidates.append(existing)
                    else:
                        new_candidate = Candidate(
                            candidate_name=final_name,
                            candidate_title=final_title,
                            candidate_email=final_email,
                            candidate_phone=final_phone,
                            vendor_company_name=final_vendor,
                            skills=item["skills"],
                            filename=item["filename"],
                            summary=item["summary"],
                            extracted_text=item["extracted_text"],
                            resume_pdf=item["resume_pdf"],
                            tenant_id=current_user.tenant_id,
                            details=item["details"]
                        )
                        session.add(new_candidate)
                        saved_candidates.append(new_candidate)
            
            # Persist all uploaded candidates to MongoDB
            session.commit()
        else:
            # Manual candidate entry without file upload
            final_name = name or "Candidate"
            final_email = email
            final_phone = phone
            final_title = candidate_title or "Software Engineer"
            final_vendor = vendor_company
            
            existing = None
            if final_email:
                existing = session.query(Candidate).filter(
                    Candidate.tenant_id == current_user.tenant_id,
                    Candidate.candidate_email == final_email
                ).first()
            
            if existing:
                existing.candidate_name = final_name
                existing.candidate_title = final_title
                existing.candidate_phone = final_phone
                existing.vendor_company_name = final_vendor
                existing.updated_at = datetime.now(timezone.utc)
                session.add(existing)
                saved_candidates.append(existing)
            else:
                new_candidate = Candidate(
                    candidate_name=final_name,
                    candidate_title=final_title,
                    candidate_email=final_email,
                    candidate_phone=final_phone,
                    vendor_company_name=final_vendor,
                    skills=[],
                    filename=None,
                    summary="Manually registered candidate profile.",
                    extracted_text="",
                    resume_pdf=None,
                    tenant_id=current_user.tenant_id,
                    details={}
                )
                session.add(new_candidate)
                saved_candidates.append(new_candidate)
            
            # Persist manual candidate to MongoDB
            session.commit()

    return {
        "status": "success",
        "message": f"Successfully processed {len(saved_candidates)} candidate(s) to the Candidate Bank.",
        "count": len(saved_candidates),
        "candidates": [c.id for c in saved_candidates]
    }


@router.delete("/bank/{candidate_id}")
def delete_bank_candidate(candidate_id: str, current_user: User = Depends(get_current_user)) -> dict:
    """Delete candidate from Candidates Bank collection."""
    with get_session() as session:
        cand = session.get(Candidate, candidate_id)
        if not cand:
            raise HTTPException(status_code=404, detail="Candidate not found")
        if current_user.role != "Super Admin" and cand.tenant_id != current_user.tenant_id:
            raise HTTPException(status_code=403, detail="You do not have access to this candidate")
        session.delete(cand)
        session.commit()
    return {"status": "success", "message": "Candidate deleted from bank"}


@router.get("/bank/screened-summary")
def get_screened_summary(
    current_user: User = Depends(get_current_user)
) -> dict:
    """Return a map of all requisitions screened by the current recruiter (from both active cache & submissions)."""
    with get_session() as session:
        now = datetime.now(timezone.utc)
        summary_map = {}

        # 1. From temporary active screening cache
        active_caches = (
            session.query(ScreeningCache)
            .filter(ScreeningCache.recruiter_id == current_user.id)
            .order_by(ScreeningCache.created_at.desc())
            .all()
        )
        for cache_doc in active_caches:
            exp = cache_doc.expires_at
            is_active = (exp > now) if (exp and exp.tzinfo) else (exp > datetime.utcnow()) if exp else False
            if is_active and cache_doc.requisition_id and cache_doc.results:
                req_id = cache_doc.requisition_id
                if req_id not in summary_map:
                    summary_map[req_id] = {
                        "screened_count": len(cache_doc.results),
                        "has_cache": True,
                        "latest_screened_at": cache_doc.created_at.isoformat() if cache_doc.created_at else None
                    }

        # 2. From candidate submissions (permanent shortlisted)
        submissions = (
            session.query(CandidateSubmission)
            .all()
        )
        for sub in submissions:
            if sub.requisition_id:
                if sub.requisition_id not in summary_map:
                    summary_map[sub.requisition_id] = {
                        "screened_count": 1,
                        "has_cache": False,
                        "latest_screened_at": sub.created_at.isoformat() if sub.created_at else None
                    }

        # 3. From Mongo submissions
        from modules.shared.db import db
        for doc in db["candidate_submissions"].find({}, {"requisition_id": 1, "created_at": 1}):
            rid = doc.get("requisition_id")
            if rid and rid not in summary_map:
                summary_map[rid] = {
                    "screened_count": 1,
                    "has_cache": False,
                    "latest_screened_at": str(doc.get("created_at") or "")
                }

        return {
            "status": "success",
            "screened_requisitions": summary_map
        }


def _enrich_screened_with_live_status(session, requisition_id: str, candidates: list[dict]) -> list[dict]:
    """Enrich screened candidate cards with live submission status (Shortlisted, Accepted, Rejected) from database."""
    if not requisition_id or not candidates:
        return candidates
    subs = session.query(CandidateSubmission).filter(
        CandidateSubmission.requisition_id == requisition_id
    ).all()
    sub_map_email = {}
    sub_map_name = {}
    sub_map_sub_id = {}
    for s in subs:
        if s.candidate_email:
            sub_map_email[s.candidate_email.strip().lower()] = s
        if s.candidate_name:
            sub_map_name[s.candidate_name.strip().lower()] = s
        if s.id:
            sub_map_sub_id[str(s.id).strip().lower()] = s

    enriched = []
    for c in candidates:
        cand_dict = dict(c)
        email = (cand_dict.get("candidate_email") or cand_dict.get("email") or "").strip().lower()
        name = (cand_dict.get("candidate_name") or cand_dict.get("name") or "").strip().lower()
        cid = str(cand_dict.get("candidate_id") or cand_dict.get("id") or cand_dict.get("submission_id") or "").strip().lower()

        sub = sub_map_email.get(email) or sub_map_name.get(name) or sub_map_sub_id.get(cid)
        if sub:
            cand_dict["status"] = sub.status
            cand_dict["id"] = sub.id
            cand_dict["submission_id"] = sub.id
            if sub.vendor_name:
                cand_dict["vendor_name"] = sub.vendor_name
        enriched.append(cand_dict)
    return enriched


@router.get("/bank/screening-cache/{requisition_id}")
def get_screening_cache(
    requisition_id: str,
    current_user: User = Depends(get_current_user)
) -> dict:
    """Retrieve temporary active screening cache for the current recruiter and requisition on page load."""
    with get_session() as session:
        now = datetime.now(timezone.utc)
        active_caches = (
            session.query(ScreeningCache)
            .filter(
                ScreeningCache.recruiter_id == current_user.id,
                ScreeningCache.requisition_id == requisition_id,
            )
            .order_by(ScreeningCache.created_at.desc())
            .all()
        )
        for cache_doc in active_caches:
            exp = cache_doc.expires_at
            is_active = (exp > now) if (exp and exp.tzinfo) else (exp > datetime.utcnow()) if exp else False
            if is_active and cache_doc.results:
                print(f"[SCREENING CACHE] Page load HIT requisition_id={requisition_id} candidate_count={len(cache_doc.results)}")
                enriched_results = _enrich_screened_with_live_status(session, requisition_id, cache_doc.results)
                return {
                    "status": "success",
                    "has_cache": True,
                    "source": "cache",
                    "cache_hit": True,
                    "screened_candidates": enriched_results
                }
        return {
            "status": "success",
            "has_cache": False,
            "source": "cache",
            "cache_hit": False,
            "screened_candidates": []
        }




@router.post("/bank/auto-screen")
async def auto_screen_candidates(
    body: dict,
    current_user: User = Depends(get_current_user),
) -> dict:
    """Resolve eligible Candidate Bank candidates for a requisition and return their IDs.

    Eligibility:
    - 'all': returns all candidate bank candidates for this tenant.
    - 'exclude_accepted': excludes candidates who are Accepted/Hired for another requisition.
    - 'exclude_shortlisted': also excludes candidates shortlisted/under review for this req.
    """
    from modules.shared.db import db as mongo_db

    requisition_id = body.get("requisition_id")
    filter_mode = body.get("filter_mode", "all")

    if not requisition_id:
        raise HTTPException(status_code=400, detail="requisition_id is required")

    bank_query: dict = {}
    if current_user.role != "Super Admin" and current_user.tenant_id:
        bank_query["tenant_id"] = current_user.tenant_id

    bank_cursor = mongo_db["candidates"].find(
        bank_query, {"id": 1, "candidate_email": 1, "candidate_name": 1, "_id": 0}
    )
    bank_candidates = list(bank_cursor)

    if not bank_candidates:
        return {
            "status": "success",
            "eligible_candidate_ids": [],
            "eligible_count": 0,
            "excluded_count": 0,
            "message": "No candidates found in Candidate Bank.",
        }

    # Fetch accepted/hired submissions across other requisitions
    ACCEPTED_STATUSES = ["Accepted", "Hired", "Selected by HR (Onboarding)"]
    accepted_cursor = mongo_db["candidate_submissions"].find(
        {"status": {"$in": ACCEPTED_STATUSES}},
        {"candidate_email": 1, "candidate_name": 1, "requisition_id": 1, "_id": 0},
    )
    accepted_emails = set()
    accepted_names = set()
    for sub in accepted_cursor:
        if sub.get("requisition_id") == requisition_id:
            continue
        em = (sub.get("candidate_email") or "").strip().lower()
        nm = (sub.get("candidate_name") or "").strip().lower()
        if em:
            accepted_emails.add(em)
        if nm:
            accepted_names.add(nm)

    shortlisted_emails = set()
    shortlisted_names = set()
    if filter_mode == "exclude_shortlisted":
        sl_cursor = mongo_db["candidate_submissions"].find(
            {
                "requisition_id": requisition_id,
                "status": {"$in": ["Shortlisted", "Under Review", "Accepted", "Hired"]},
            },
            {"candidate_email": 1, "candidate_name": 1, "_id": 0},
        )
        for sub in sl_cursor:
            em = (sub.get("candidate_email") or "").strip().lower()
            nm = (sub.get("candidate_name") or "").strip().lower()
            if em:
                shortlisted_emails.add(em)
            if nm:
                shortlisted_names.add(nm)

    eligible_ids = []
    excluded_count = 0
    for cand in bank_candidates:
        cand_email = (cand.get("candidate_email") or "").strip().lower()
        cand_name = (cand.get("candidate_name") or "").strip().lower()
        cand_id = cand.get("id")
        if not cand_id:
            continue

        # Exclude accepted candidates if requested
        if filter_mode in ("exclude_accepted", "exclude_shortlisted"):
            if (cand_email and cand_email in accepted_emails) or (cand_name and cand_name in accepted_names):
                excluded_count += 1
                continue

        if filter_mode == "exclude_shortlisted":
            if (cand_email and cand_email in shortlisted_emails) or (cand_name and cand_name in shortlisted_names):
                excluded_count += 1
                continue

        eligible_ids.append(cand_id)

    return {
        "status": "success",
        "eligible_candidate_ids": eligible_ids,
        "eligible_count": len(eligible_ids),
        "excluded_count": excluded_count,
        "total_bank_candidates": len(bank_candidates),
        "message": f"{len(eligible_ids)} eligible candidate(s) found ({excluded_count} excluded).",
    }


@router.post("/bank/match-bulk")
async def match_bulk_candidates(
    body: dict,
    current_user: User = Depends(get_current_user)
) -> dict:
    """Bulk match existing bank candidates against a requisition using AI screening with server-side MongoDB TTL caching."""
    import hashlib
    from datetime import timedelta
    candidate_ids = body.get("candidate_ids")
    requisition_id = body.get("requisition_id")
    if not candidate_ids or not requisition_id:
        raise HTTPException(status_code=400, detail="candidate_ids and requisition_id are required")
        
    sorted_ids = sorted(candidate_ids)
    cache_key_raw = f"{current_user.id}:{requisition_id}:{','.join(sorted_ids)}"
    exact_cache_key = hashlib.sha256(cache_key_raw.encode()).hexdigest()
    now = datetime.now(timezone.utc)

    with get_session() as session:
        from modules.requisition.domain.models import Requisition
        req = session.get(Requisition, requisition_id)
        if not req:
            raise HTTPException(status_code=404, detail="Requisition not found")

        # 1. Exact Cache Key Match Check
        exact_cache = session.query(ScreeningCache).filter(
            ScreeningCache.cache_key == exact_cache_key
        ).first()

        exp = exact_cache.expires_at if exact_cache else None
        is_active = (exp > now) if (exp and exp.tzinfo) else (exp > datetime.utcnow()) if exp else False
        if is_active and exact_cache.results:
            print(f"[SCREENING CACHE] HIT requisition_id={requisition_id} candidate_count={len(exact_cache.results)}")
            enriched_results = _enrich_screened_with_live_status(session, requisition_id, exact_cache.results)
            return {
                "status": "success",
                "source": "cache",
                "cache_hit": True,
                "screened_candidates": enriched_results
            }

        # 2. Check Candidate-Level Partial Cache Hits
        active_caches = session.query(ScreeningCache).filter(
            ScreeningCache.recruiter_id == current_user.id,
            ScreeningCache.requisition_id == requisition_id,
        ).all()

        cached_candidate_map = {}
        for cdoc in active_caches:
            exp = cdoc.expires_at
            is_active = (exp > now) if (exp and exp.tzinfo) else (exp > datetime.utcnow()) if exp else False
            if is_active and cdoc.results:
                for res in cdoc.results:
                    cid = res.get("candidate_id") or (res.get("id") or "").replace("temp_", "")
                    if cid and cid not in cached_candidate_map:
                        cached_candidate_map[cid] = res

        reused_results = []
        missing_candidate_ids = []
        for cid in candidate_ids:
            if cid in cached_candidate_map:
                reused_results.append(cached_candidate_map[cid])
            else:
                missing_candidate_ids.append(cid)

        if not missing_candidate_ids and reused_results:
            print(f"[SCREENING CACHE] HIT (Candidate-level) requisition_id={requisition_id} candidate_count={len(reused_results)}")
            expires_at = now + timedelta(hours=24)
            cache_entry = ScreeningCache(
                cache_key=exact_cache_key,
                recruiter_id=current_user.id,
                tenant_id=current_user.tenant_id,
                requisition_id=requisition_id,
                candidate_ids=candidate_ids,
                results=reused_results,
                created_at=now,
                expires_at=expires_at,
            )
            session.add(cache_entry)
            session.commit()
            return {
                "status": "success",
                "source": "cache",
                "cache_hit": True,
                "screened_candidates": reused_results
            }

        if reused_results:
            print(f"[SCREENING CACHE] MISS (Partial) requisition_id={requisition_id} new_candidates={len(missing_candidate_ids)} cached_candidates={len(reused_results)}")
        else:
            print(f"[SCREENING CACHE] MISS requisition_id={requisition_id} candidate_count={len(missing_candidate_ids)}")

        print(f"[SCREENING] Running AI screening for {len(missing_candidate_ids)} candidates")

        jd_text = req.generated_jd_markdown or ""
        if not jd_text and req.structured_role:
            from modules.candidate_screening_agent.services.db_service import _vendor_role_text
            jd_text = _vendor_role_text(req.structured_role)
            
        from modules.resume_screener.pipeline.jd_parser import parse_jd as _parse_jd_new, generate_embedding as _gen_emb_new
        from modules.resume_screener.pipeline.scorer import compute_score as _compute_score_new, classify_candidate as _classify_new
        from modules.resume_screener.pipeline.structurer import structure_resume as _structure_resume_compat
        from modules.resume_screener.pipeline.github_agent import verify_github as _verify_github_new
        from modules.resume_screener.models.schemas import GitHubEvidence
        
        # Parse JD once for all candidates
        try:
            _jd_parsed = await _parse_jd_new(jd_text)
            _jd_emb = _gen_emb_new(_jd_parsed.embedding_text or jd_text[:500])
        except Exception as e:
            print(f"Error parsing JD for bulk screening: {e}")
            _jd_parsed = None
            _jd_emb = None

        # Fetch candidate entities
        candidates = []
        for candidate_id in missing_candidate_ids:
            cand = session.get(Candidate, candidate_id)
            if cand:
                candidates.append(cand)

        async def screen_single_candidate(cand):
            try:
                import re
                cand_text = cand.extracted_text or cand.summary or f"{cand.candidate_name} {cand.candidate_title} {' '.join(cand.skills or [])}"
                _struct = await _structure_resume_compat(cand_text)
                
                # Extract GitHub and LinkedIn URLs
                gh_url = getattr(_struct, 'github_url', None)
                if not gh_url or 'github.com' not in gh_url.lower():
                    gh_match = re.search(r'(https?://(?:www\.)?github\.com/[a-zA-Z0-9_\-]+|github\.com/[a-zA-Z0-9_\-]+)', cand_text, re.IGNORECASE)
                    if gh_match:
                        gh_url = gh_match.group(0)
                if gh_url and not gh_url.startswith('http'):
                    gh_url = 'https://' + gh_url

                li_url = getattr(_struct, 'linkedin_url', None)
                if not li_url or 'linkedin.com' not in li_url.lower():
                    li_match = re.search(r'(https?://(?:www\.)?linkedin\.com/in/[a-zA-Z0-9_\-]+|linkedin\.com/in/[a-zA-Z0-9_\-]+)', cand_text, re.IGNORECASE)
                    if li_match:
                        li_url = li_match.group(0)
                if li_url and not li_url.startswith('http'):
                    li_url = 'https://' + li_url

                # Extract Phone
                c_phone = cand.candidate_phone or ""
                if not c_phone:
                    ph_match = re.search(r'(\+?\d{1,3}[-.\s]?\(?\d{2,4}\)?[-.\s]?\d{3,5}[-.\s]?\d{3,5})', cand_text)
                    if ph_match and len(ph_match.group(0).strip()) >= 10:
                        c_phone = ph_match.group(0).strip()

                # Verify GitHub live
                gh_evidence = None
                if gh_url:
                    try:
                        gh_evidence = await asyncio.wait_for(_verify_github_new(gh_url), timeout=8.0)
                    except Exception:
                        gh_evidence = GitHubEvidence(verified=False, profile_url=gh_url, username=gh_url.split('/')[-1])

                if _jd_parsed and _jd_emb:
                    _score, _bd, _matched, _missing = _compute_score_new(_struct, _jd_parsed, _jd_emb, gh_evidence)
                    rec = _classify_new(_score).value
                else:
                    _score = 75.0
                    rec = "Strong Match"
                    _matched = cand.skills or []
                    _missing = []

                c_name = cand.candidate_name or getattr(_struct, 'name', '') or "Candidate"
                c_email = cand.candidate_email or getattr(_struct, 'email', '') or ""
                v_name = cand.vendor_company_name or getattr(current_user, 'tenant_name', None) or getattr(current_user, 'name', 'Agency') or "Vendor Agency"

                bd_dict = {}
                if _bd:
                    if hasattr(_bd, "model_dump"):
                        bd_dict = _bd.model_dump()
                    elif hasattr(_bd, "dict"):
                        bd_dict = _bd.dict()
                    elif isinstance(_bd, dict):
                        bd_dict = _bd

                gh_dict = None
                if gh_evidence:
                    gh_dict = gh_evidence.model_dump() if hasattr(gh_evidence, "model_dump") else gh_evidence.dict() if hasattr(gh_evidence, "dict") else {}
                    if not gh_dict.get("profile_url") and gh_url:
                        gh_dict["profile_url"] = gh_url
                elif gh_url:
                    gh_dict = {"verified": False, "profile_url": gh_url, "username": gh_url.split('/')[-1], "top_repos": [], "verified_skills": []}

                # Extract projects, experience, education, certifications
                proj_items = [p.model_dump() if hasattr(p, "model_dump") else p.dict() if hasattr(p, "dict") else p for p in (_struct.projects or [])]
                exp_items = [e.model_dump() if hasattr(e, "model_dump") else e.dict() if hasattr(e, "dict") else e for e in (_struct.experience or [])]
                edu_items = [ed.model_dump() if hasattr(ed, "model_dump") else ed.dict() if hasattr(ed, "dict") else ed for ed in (_struct.education or [])]
                certs_items = _struct.certifications or []

                # If projects or experience are empty from structurer, synthesize from GitHub
                if not proj_items and gh_dict and gh_dict.get("top_repos"):
                    for r in gh_dict["top_repos"][:4]:
                        proj_items.append({
                            "name": r.get("name"),
                            "description": r.get("description") or f"Public GitHub repository by {c_name}",
                            "technologies": r.get("languages") or [],
                            "outcome": f"Available on GitHub: {r.get('url')}"
                        })

                return {
                    "id": f"temp_{cand.id}",
                    "candidate_id": cand.id,
                    "candidate_name": c_name,
                    "candidate_title": cand.candidate_title or getattr(_struct, 'role_title', '') or "",
                    "candidate_email": c_email,
                    "candidate_phone": c_phone,
                    "vendor_name": v_name,
                    "filename": cand.filename or f"{c_name}.pdf",
                    "match_score": round(_score, 2),
                    "recommendation": rec,
                    "matched_skills": _matched or [],
                    "missing_skills": _missing or [],
                    "breakdown": bd_dict,
                    "github_evidence": gh_dict,
                    "github_url": gh_url,
                    "linkedin_url": li_url,
                    "projects": proj_items,
                    "experience": exp_items,
                    "education": edu_items,
                    "certifications": certs_items,
                    "skills": cand.skills or getattr(_struct, 'skills', []) or [],
                    "summary": cand.summary or f"{c_name} scored {round(_score)}% match for this role.",
                    "extracted_text": cand.extracted_text or "",
                    "status": "Screened",
                    "requisition_id": requisition_id
                }
            except Exception as e:
                print(f"Error screening candidate {cand.id}: {e}")
                return None

        # Parallel processing of missing candidates with Groq + GitHub
        results = await asyncio.gather(*(screen_single_candidate(c) for c in candidates))
        newly_screened = [r for r in results if r is not None]
        all_screened = reused_results + newly_screened
        all_screened = sorted(all_screened, key=lambda x: x.get("match_score") or 0, reverse=True)

        # Save to screening_cache (never store resume_pdf in cache)
        expires_at = now + timedelta(hours=24)
        new_cache_entry = ScreeningCache(
            cache_key=exact_cache_key,
            recruiter_id=current_user.id,
            tenant_id=current_user.tenant_id,
            requisition_id=requisition_id,
            candidate_ids=candidate_ids,
            results=all_screened,
            created_at=now,
            expires_at=expires_at,
        )
        session.add(new_cache_entry)
        session.commit()

        print(f"[SCREENING CACHE] Saved {len(all_screened)} screening results expires_at={expires_at.isoformat()}")

        enriched_screened = _enrich_screened_with_live_status(session, requisition_id, all_screened)
        return {
            "status": "success",
            "source": "ai" if not reused_results else "hybrid",
            "cache_hit": False,
            "screened_candidates": enriched_screened
        }



@router.get("/shortlist-quota/{requisition_id}")
def get_shortlist_quota(
    requisition_id: str,
    current_user: User = Depends(get_current_user)
) -> dict:
    """Return the candidate shortlist quota and current count for this vendor/requisition."""
    from modules.requisition.domain.models import Requisition

    limit = 1
    with get_session() as session:
        req_obj = session.get(Requisition, requisition_id)
        if req_obj:
            s_role = req_obj.structured_role or {}
            limit = req_obj.vendor_candidate_limit or s_role.get("vendor_candidate_limit") or s_role.get("headcount") or 1

        all_subs = session.query(CandidateSubmission).filter(
            CandidateSubmission.requisition_id == requisition_id,
            CandidateSubmission.status.in_(["Shortlisted", "Accepted", "Under Review"])
        ).all()
        if current_user.tenant_id and current_user.role != "Super Admin":
            all_subs = [s for s in all_subs if s.tenant_id == current_user.tenant_id or (not s.tenant_id)]

        count = len(all_subs)
        return {
            "status": "success",
            "limit": limit,
            "used": count,
            "remaining": max(0, limit - count),
            "is_limit_reached": count >= limit
        }


@router.post("/{submission_id}/email-ai-interview")
def email_ai_interview(submission_id: str, body: dict, current_user: User = Depends(get_current_user), request: Request = None):
    if current_user.role != 'Super Admin':
        raise HTTPException(403, 'Super Admin access required.')
    from modules.candidate.admin_interview_service import email_application_interview
    origin = request.headers.get('origin') if request else None
    return email_application_interview(submission_id, body.get('requisition_id'), current_user.id, origin=origin)


@router.post("/{submission_id}/direct-shortlist")
def direct_shortlist_candidate(submission_id: str, body: dict, current_user: User = Depends(get_current_user)):
    """Explicit Super Admin override to send one existing application to its manager."""
    if current_user.role != 'Super Admin':
        raise HTTPException(403, 'Super Admin access required.')
    from modules.shared.db import db, _utcnow
    from modules.shared.cache import cache
    query = {'id': submission_id, 'requisition_id': body.get('requisition_id')}
    submission = db.candidate_submissions.find_one(query)
    if not submission or not body.get('requisition_id'):
        raise HTTPException(404, 'Candidate application not found for this requisition.')
    status = submission.get('status')
    # Delivery history survives later workflow changes and requisition closure.
    if submission.get('sent_to_hiring_manager_at') or submission.get('manual_shortlist') or status in ('Shortlisted', 'Accepted', 'Under Review', 'Offer Extended', 'Offer Accepted', 'Hired'):
        return {'id': submission_id, 'status': status, 'sent_to_hiring_manager': True, 'message': 'Candidate already sent to the hiring manager.'}
    req = db.requisitions.find_one({'id': submission['requisition_id']})
    if not req or req.get('is_deleted') or req.get('status') in ('Closed', 'Cancelled', 'Rejected', 'Draft'):
        raise HTTPException(409, 'This requisition is not available for shortlisting.')
    if status in ('Rejected', 'Withdrawn'):
        raise HTTPException(409, 'Rejected or withdrawn applications cannot be sent directly.')
    now = _utcnow()
    result = db.candidate_submissions.update_one({**query, 'status': status}, {'$set': {
        'status': 'Shortlisted', 'manual_shortlist': True,
        'manual_shortlist_reason': 'Directly shortlisted by Super Admin',
        'manual_shortlisted_by': current_user.id, 'shortlisted_at': now, 'updated_at': now,
        'sent_to_hiring_manager_at': now,
    }})
    if not result.matched_count:
        raise HTTPException(409, 'Application changed. Refresh and try again.')
    cache.clear()
    notify_candidate_shortlisted(
        requisition_id=submission['requisition_id'],
        candidate_name=submission.get('candidate_name') or 'Candidate',
        vendor_name='Super Admin', match_score=submission.get('match_score'),
    )
    return {'id': submission_id, 'status': 'Shortlisted', 'sent_to_hiring_manager': True, 'message': 'Candidate sent to the hiring manager shortlist.'}


@router.post("/shortlist")
def shortlist_candidate(
    body: dict,
    current_user: User = Depends(get_current_user)
) -> dict:
    """Save/persist candidate submission to candidate_submissions collection in MongoDB and SQL, checking for existing records first to prevent duplicates."""
    import re as _re
    requisition_id = body.get("requisition_id")
    candidate_name = body.get("candidate_name")
    candidate_email = body.get("candidate_email")
    vendor_name = body.get("vendor_name")
    match_score = body.get("match_score")
    recommendation = body.get("recommendation")
    summary = body.get("summary")
    filename = body.get("filename")
    cand_id = body.get("candidate_id") or body.get("submission_id") or body.get("id")

    if not requisition_id or not candidate_name:
        raise HTTPException(status_code=400, detail="requisition_id and candidate_name are required")

    from modules.requisition.domain.models import Requisition

    limit = 1
    with get_session() as session:
        req_obj = session.get(Requisition, requisition_id)
        if req_obj:
            s_role = req_obj.structured_role or {}
            limit = req_obj.vendor_candidate_limit or s_role.get("vendor_candidate_limit") or s_role.get("headcount") or 1

        all_subs = session.query(CandidateSubmission).filter(
            CandidateSubmission.requisition_id == requisition_id
        ).all()

        cand_email_clean = (candidate_email or "").strip().lower()
        cand_name_clean = (candidate_name or "").strip().lower()

        existing_sub = None
        if cand_id:
            existing_sub = next((s for s in all_subs if s.id == cand_id), None)
        if not existing_sub and cand_email_clean:
            existing_sub = next(
                (s for s in all_subs if s.candidate_email and s.candidate_email.strip().lower() == cand_email_clean),
                None
            )
        if not existing_sub and cand_name_clean:
            existing_sub = next(
                (s for s in all_subs if s.candidate_name and (cand_name_clean in s.candidate_name.strip().lower() or s.candidate_name.strip().lower() in cand_name_clean)),
                None
            )
        if not existing_sub and filename:
            existing_sub = next((s for s in all_subs if s.filename and s.filename == filename), None)

        active_subs = [s for s in all_subs if s.status in ("Shortlisted", "Accepted", "Under Review", "Hired")]
        if current_user.tenant_id and current_user.role != "Super Admin":
            active_subs = [s for s in active_subs if s.tenant_id == current_user.tenant_id or (not s.tenant_id)]

        is_already_shortlisted = existing_sub is not None and existing_sub.status in ("Shortlisted", "Accepted", "Under Review", "Hired")

        if not is_already_shortlisted and len(active_subs) >= limit:
            raise HTTPException(
                status_code=400,
                detail=f"Maximum candidate shortlist limit of {limit} reached for this requisition. You cannot shortlist more candidates."
            )

        # Lookup resume PDF in Candidates bank or disk if not provided in request
        resume_pdf_data = body.get("resume_pdf") or body.get("pdf_base64")
        if not resume_pdf_data:
            cand_lookup = None
            if body.get("candidate_id"):
                cand_lookup = session.get(Candidate, body.get("candidate_id"))
            if not cand_lookup and (candidate_email or filename or candidate_name):
                all_cands = session.query(Candidate).filter(
                    Candidate.tenant_id == current_user.tenant_id
                ).all()
                cand_lookup = next(
                    (c for c in all_cands if 
                     (c.candidate_email and c.candidate_email.lower() == cand_email_clean) or 
                     (c.filename and c.filename == filename) or
                     (c.candidate_name and c.candidate_name.lower() == cand_name_clean)
                    ),
                    None
                )
            if cand_lookup and getattr(cand_lookup, "resume_pdf", None):
                resume_pdf_data = cand_lookup.resume_pdf
                
        # Fallback: check if the original file exists anywhere in uploads directory
        if not resume_pdf_data and filename:
            possible_paths = [
                os.path.join("uploads", filename),
                os.path.join("uploads", "screening", filename),
            ]
            for p in possible_paths:
                if os.path.exists(p):
                    try:
                        with open(p, "rb") as f_pdf:
                            resume_pdf_data = base64.b64encode(f_pdf.read()).decode("utf-8")
                        break
                    except Exception as e:
                        print(f"Failed to read fallback PDF from {p}: {e}")

        if existing_sub:
            existing_sub.status = "Shortlisted"
            if match_score is not None:
                existing_sub.match_score = match_score
            if recommendation:
                existing_sub.recommendation = recommendation
            if summary:
                existing_sub.summary = summary
            if resume_pdf_data and existing_sub.resume_pdf != resume_pdf_data:
                existing_sub.resume_scan = {}
                existing_sub.resume_pdf = resume_pdf_data
            if current_user.tenant_id and not existing_sub.tenant_id:
                existing_sub.tenant_id = current_user.tenant_id
            existing_sub.updated_at = datetime.now(timezone.utc)
            session.add(existing_sub)
            sub_id = existing_sub.id
        else:
            sub_id = _make_workorder_id(session, requisition_id)
            new_sub = CandidateSubmission(
                id=sub_id,
                requisition_id=requisition_id,
                candidate_name=candidate_name,
                candidate_email=candidate_email,
                vendor_name=vendor_name or getattr(current_user, "tenant_name", None) or getattr(current_user, "name", None) or "Vendor A",
                filename=filename,
                fingerprint="",
                match_score=match_score,
                recommendation=recommendation,
                status="Shortlisted",
                summary=summary,
                details={},
                matched_skills=[],
                missing_skills=[],
                hiring_manager_notes="",
                resume_pdf=resume_pdf_data,
                workorder_id=sub_id,
            )
            new_sub.tenant_id = current_user.tenant_id
            session.add(new_sub)
            
        session.commit()

        # Seamlessly sync/upsert candidate submission into MongoDB with deduplication check
        try:
            from modules.shared.db import db
            mongo_or_filters = []
            if sub_id:
                mongo_or_filters.append({"id": sub_id})
                mongo_or_filters.append({"submission_id": sub_id})
                mongo_or_filters.append({"workorder_id": sub_id})
            if cand_id:
                mongo_or_filters.append({"id": cand_id})
                mongo_or_filters.append({"submission_id": cand_id})
                mongo_or_filters.append({"workorder_id": cand_id})
            if cand_email_clean:
                mongo_or_filters.append({"candidate_email": {"$regex": f"^{_re.escape(cand_email_clean)}$", "$options": "i"}})
            if cand_name_clean:
                mongo_or_filters.append({"candidate_name": {"$regex": f"^{_re.escape(cand_name_clean)}$", "$options": "i"}})
            if filename:
                mongo_or_filters.append({"filename": filename})

            existing_mongo = None
            if mongo_or_filters:
                existing_mongo = db["candidate_submissions"].find_one({
                    "requisition_id": requisition_id,
                    "$or": mongo_or_filters
                })

            mongo_doc = {
                "requisition_id": requisition_id,
                "candidate_name": candidate_name,
                "candidate_email": candidate_email or "",
                "vendor_name": vendor_name or getattr(current_user, "tenant_name", None) or getattr(current_user, "name", None) or "bridgeon",
                "filename": filename or "",
                "fingerprint": "",
                "match_score": match_score or 0,
                "recommendation": recommendation or "Recommended",
                "status": "Shortlisted",
                "summary": summary or "",
                "tenant_id": current_user.tenant_id,
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "workorder_id": sub_id,
                "candidate_id": sub_id,
            }
            if resume_pdf_data:
                mongo_doc["resume_pdf"] = resume_pdf_data

            if existing_mongo:
                final_id = existing_mongo.get("workorder_id") or existing_mongo.get("id") or existing_mongo.get("submission_id") or sub_id
                mongo_doc["id"] = final_id
                mongo_doc["submission_id"] = final_id
                mongo_doc["workorder_id"] = final_id
                mongo_doc["candidate_id"] = final_id
                db["candidate_submissions"].update_one(
                    {"_id": existing_mongo["_id"]},
                    {"$set": mongo_doc}
                )
                sub_id = final_id
            else:
                mongo_doc["id"] = sub_id
                mongo_doc["submission_id"] = sub_id
                mongo_doc["workorder_id"] = sub_id
                mongo_doc["candidate_id"] = sub_id
                db["candidate_submissions"].update_one(
                    {"id": sub_id},
                    {"$set": mongo_doc},
                    upsert=True
                )
        except Exception as mongo_err:
            print(f"Failed to sync shortlisted candidate to MongoDB: {mongo_err}")

        notify_candidate_shortlisted(
            requisition_id=requisition_id,
            candidate_name=candidate_name,
            vendor_name=vendor_name or getattr(current_user, "tenant_name", None) or getattr(current_user, "name", None) or "Vendor A",
            match_score=match_score,
        )
        return {
            "status": "success",
            "message": f"Candidate {candidate_name} shortlisted and saved to candidate_submissions",
            "submission_id": sub_id
        }


@router.get("/shortlist-status/{requisition_id}")
@router.get("/requisitions/{requisition_id}/shortlist/status")
def get_candidate_shortlist_status(
    requisition_id: str,
    current_user: User = Depends(get_current_user),
) -> dict:
    """Return real-time 48-hour sourcing window countdown and shortlist status."""
    from modules.candidate.shortlist_service import get_requisition_shortlist_status
    return get_requisition_shortlist_status(requisition_id)


@router.post("/shortlist-send-now/{requisition_id}")
@router.post("/requisitions/{requisition_id}/shortlist/send-now")
def send_candidate_shortlist_now(
    requisition_id: str,
    body: dict | None = None,
    current_user: User = Depends(get_current_user),
) -> dict:
    """Instantly dispatch the current candidate shortlist to the Hiring Manager before 48h."""
    from modules.candidate.shortlist_service import dispatch_requisition_shortlist
    notes = (body or {}).get("notes")
    actor_name = current_user.name or current_user.email or "Recruiter"
    actor_label = f"{actor_name} ({current_user.role})"
    return dispatch_requisition_shortlist(
        requisition_id=requisition_id,
        dispatched_by=actor_label,
        is_auto=False,
        notes=notes,
    )


@router.post("/shortlist-generate/{requisition_id}")
@router.post("/requisitions/{requisition_id}/shortlist/generate")
def generate_candidate_shortlist_endpoint(
    requisition_id: str,
    current_user: User = Depends(get_current_user),
) -> dict:
    """Generate or update candidate shortlist using our algorithm."""
    from modules.candidate.shortlist_service import generate_and_rank_requisition_shortlist
    return generate_and_rank_requisition_shortlist(requisition_id)

