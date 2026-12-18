"""Private recruiting board, isolated from public requisitions."""
from datetime import date
from typing import Annotated, Literal
from uuid import uuid4, uuid5, NAMESPACE_URL

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from modules.shared.db import db, _utcnow
from .superadmin_router import require_superadmin

router = APIRouter(prefix='/api/superadmin/jobs', dependencies=[Depends(require_superadmin)])
Required = Annotated[str, Field(min_length=1, max_length=255)]


class Candidate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, str_max_length=1000)
    id: Required
    name: Required
    status: Literal['Shortlisted', 'Submitted', 'Interviewing', 'Selected', 'Joined', 'Rejected'] = 'Shortlisted'
    reason: str = ''
    submitted: date | None = None


class Job(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, str_max_length=1500)
    version: int = Field(default=0, ge=0)
    title: Required
    company_name: Required
    stage: Literal['New job', 'Under review', 'Sourcing', 'Candidates found', 'Submitted', 'Interviewing', 'Filled', 'On hold', 'Closed'] = 'New job'
    priority: Literal['Urgent', 'High', 'Medium', 'Low'] = 'Medium'
    feasibility: Literal['Pending', 'Yes', 'Maybe', 'No'] = 'Pending'
    headcount: int = Field(default=1, ge=1, le=100000)
    submission_deadline: date | None = None
    follow_up: date | None = None
    received: date | None = None
    start_date: date | None = None
    source: str = ''
    contact: str = ''
    skills: str = ''
    preferred_skills: str = ''
    qualifications: str = ''
    salary: str = ''
    experience: str = ''
    location: str = ''
    work_mode: str = ''
    employment_type: str = ''
    notice: str = ''
    recruiter: str = ''
    difficulty: str = ''
    availability: str = ''
    commercial: str = ''
    closure_reason: str = ''
    job_description: str = Field('', max_length=30000)
    candidates: list[Candidate] = Field(default_factory=list, max_length=500)
    note: str = Field('', max_length=5000)


@router.get('')
def jobs():
    return list(db.tracker_jobs.find({}, {'_id': 0}).sort('updated', -1))


@router.post('')
def create(job: Job, user=Depends(require_superadmin)):
    return save(job, user)


@router.put('/{job_id}')
def update(job_id: str, job: Job, user=Depends(require_superadmin)):
    old = db.tracker_jobs.find_one({'id': job_id})
    if not old:
        raise HTTPException(404, 'Job unavailable')
    return save(job, user, old)


def save(job, user, old=None):
    previous = old or {}
    data = job.model_dump(mode='json', exclude={'note'})
    links = {c['id']: c for c in data['candidates']}
    if len(links) != len(job.candidates):
        raise HTTPException(422, 'Candidate already linked')
    joined = sum(c.status == 'Joined' for c in job.candidates)
    if joined > job.headcount or (job.stage == 'Filled' and joined != job.headcount):
        raise HTTPException(422, 'Filled jobs require one joined candidate per opening.')
    if joined == job.headcount:
        data['stage'] = 'Filled'
    now = _utcnow().isoformat()
    changes = []
    if not old:
        changes.append('Job created')
    if previous.get('stage') != data['stage']:
        changes.append('Moved to ' + data['stage'])
        data['stage_since'] = now
    before = {c['id']: c for c in previous.get('candidates', [])}
    for key, candidate in links.items():
        if before.get(key) != candidate:
            changes.append(candidate['name'] + ' · ' + candidate['status'])
    changes.extend('Unlinked ' + before[k]['name'] for k in before.keys() - links.keys())
    event = dict(at=now, actor=user.email, action=', '.join(changes) or ('Note added' if job.note else 'Details updated'), note=job.note)
    data.update(updated=now, version=job.version + 1)
    if not old:
        key = str(uuid4())
        posting = str(uuid5(NAMESPACE_URL, f'superadmin-post:{user.id}:{key}'))
        data.update(id=key, posting_id=posting, history=[event], version=1)
        db.tracker_jobs.insert_one(dict(data, _id=key))
        return data
    result = db.tracker_jobs.update_one(
        {'_id': old['_id'], 'version': job.version},
        {'$set': data, '$push': {'history': event}})
    if not result.matched_count:
        raise HTTPException(409, 'Another edit was saved. Refresh the board and try again.')
    return db.tracker_jobs.find_one({'_id': old['_id']}, {'_id': 0})


@router.get('/{job_id}/suggestions')
def job_suggestions(job_id: str):
    from .suggestions import suggestions
    job = db.tracker_jobs.find_one({'_id': job_id})
    if not job:
        raise HTTPException(404, 'Job unavailable')
    return suggestions(db, job)
