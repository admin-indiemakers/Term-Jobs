from types import SimpleNamespace
from uuid import uuid4

import mongomock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from modules.requisition import superadmin_router as posting
from modules.requisition import public_listing
from modules.requisition.public_listing import _public_item
from modules.identity.router import get_current_user
from modules.identity.domain.models import User


@pytest.fixture
def setup(monkeypatch):
    database = mongomock.MongoClient().db
    monkeypatch.setattr(posting, 'db', database)
    app = FastAPI()
    app.include_router(posting.router)
    app.include_router(posting.public_views_router)
    user = User(id='admin', tenant_id='platform', role='Super Admin', name='Admin')
    app.dependency_overrides[get_current_user] = lambda: user
    return database, app, TestClient(app), user


def payload(**changes):
    return dict(client_request_id=str(uuid4()), company_name='Asimovx Technology AB', title='Marketing Specialist',
                department='Sales', location='Kozhikode', work_mode='On-site', experience='3–5 years',
                duration='6 months', headcount=1, start_date='November 2099', submission_deadline='2099-11-10',
                skills=['SEO', 'Google Ads'], job_description='Build digital campaigns for our client.', **changes)


def test_publish_creates_public_company_role_without_touching_other_tenants(setup):
    database, _, client, _ = setup
    database.company_profiles.insert_one({'id': 'other-company', 'tenant_id': 'client', 'name': 'Asimovx Technology AB'})
    response = client.post('/api/superadmin/requisitions', json=payload())
    assert response.status_code == 201, response.text
    result = response.json()
    row = database.requisitions.find_one({'id': result['id']})
    assert row['status'] == 'Published'
    assert row['tenant_id'] == 'platform'
    assert row['company_profile_id'] != 'other-company'
    assert row['structured_role']['work_mode'] == 'On-site'
    assert row['generated_jd_markdown'] == 'Build digital campaigns for our client.'
    assert row['structured_role']['submission_deadline'] == '2099-11-10'
    profile = database.company_profiles.find_one({'id': row['company_profile_id']})
    assert profile['name'] == 'Asimovx Technology AB'
    assert database.company_profiles.find_one({'id': 'other-company'})['tenant_id'] == 'client'
    assert client.get('/api/superadmin/requisitions').json()[0]['company_name'] == profile['name']


def test_retry_creates_one_requisition(setup):
    database, _, client, _ = setup
    body = payload()
    first = client.post('/api/superadmin/requisitions', json=body).json()
    second = client.post('/api/superadmin/requisitions', json=body).json()
    assert first['id'] == second['id']
    assert database.requisitions.count_documents({}) == 1
    assert database.company_profiles.count_documents({}) == 1


def test_published_requisition_appears_on_public_open_roles_page(setup, monkeypatch):
    database, _, admin_client, _ = setup
    monkeypatch.setattr(public_listing, 'db', database)
    response = admin_client.post('/api/superadmin/requisitions', json=payload())
    assert response.status_code == 201
    requisition = response.json()
    public_app = FastAPI()
    public_app.include_router(posting.public_views_router)
    client = TestClient(public_app)

    page = client.get('/api/public/requisitions/page')
    assert page.status_code == 200
    assert [(row['id'], row['title'], row['company_name']) for row in page.json()['items']] == [
        (requisition['id'], requisition['title'], requisition['company_name'])
    ]

    assert admin_client.post(f"/api/superadmin/requisitions/{requisition['id']}/close").status_code == 200
    assert client.get('/api/public/requisitions/page').json()['items'] == []


def test_featured_posting_moves_to_first_public_page_and_can_be_unfeatured(setup, monkeypatch):
    database, _, client, user = setup
    monkeypatch.setattr(public_listing, 'db', database)
    first, second = [
        client.post('/api/superadmin/requisitions', json=payload()).json()
        for _ in range(2)
    ]
    # Older postings can lack the field entirely.
    database.requisitions.update_one({'id': second['id']}, {'$unset': {'featured': ''}})
    path = f"/api/superadmin/requisitions/{first['id']}/featured"
    listing = '/api/public/requisitions/page?page_size=1'
    assert client.get(listing).json()['items'][0]['id'] == second['id']

    user.role = 'Hiring Manager'
    assert client.patch(path, json={'featured': True}).status_code == 403
    user.role = 'Super Admin'
    assert client.patch(path, json={'featured': True}).status_code == 200
    admin_rows = client.get('/api/superadmin/requisitions').json()
    assert {row['id']: row['featured'] for row in admin_rows} == {
        first['id']: True, second['id']: False,
    }
    featured = client.get(listing + '&q=Marketing').json()['items'][0]
    assert featured['id'] == first['id'] and featured['featured'] is True

    assert client.patch(path, json={'featured': False}).status_code == 200
    assert client.get(listing).json()['items'][0]['id'] == second['id']
    assert client.post(f"/api/superadmin/requisitions/{first['id']}/close").status_code == 200
    assert client.patch(path, json={'featured': True}).status_code == 409


def test_retry_restores_internal_link_if_request_stopped_after_insert(setup):
    database, _, client, _ = setup
    body = payload(internal_link='https://example.com/brief')
    first = client.post('/api/superadmin/requisitions', json=body).json()
    database.requisition_internal_links.delete_one({'_id': first['id']})

    second = client.post('/api/superadmin/requisitions', json=body)
    assert second.status_code == 201
    assert second.json()['id'] == first['id']
    assert second.json()['internal_link'] == body['internal_link']
    assert database.requisitions.count_documents({}) == 1


@pytest.mark.parametrize('logo', [
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XGakAAAAASUVORK5CYII=',
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
])
def test_logo_on_managed_requisition_can_be_saved_and_removed(setup, logo):
    database, _, client, _ = setup
    body = payload(company_logo_url=logo)
    created = client.post('/api/superadmin/requisitions', json=body)
    assert created.status_code == 201, created.text
    path = '/api/superadmin/requisitions/' + created.json()['id']
    assert client.get('/api/superadmin/requisitions').json()[0]['company_logo_url'] == logo
    row = database.requisitions.find_one({'id': created.json()['id']})
    assert _public_item({**row, '_company': body['company_name']})['company_logo_url'] == logo
    assert client.post('/api/superadmin/requisitions', json=payload()).json()['company_logo_url'] == ''

    body.pop('client_request_id')
    body.pop('company_logo_url')
    assert client.put(path, json=body).json()['company_logo_url'] == logo
    assert client.put(path, json={**body, 'company_logo_url': ''}).json()['company_logo_url'] == ''


@pytest.mark.parametrize('logo', ['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,eHl6', 'https://example.com/logo.png'])
def test_logo_rejects_unsupported_formats_and_invalid_data(setup, logo):
    database, _, client, _ = setup
    assert client.post('/api/superadmin/requisitions', json=payload(company_logo_url=logo)).status_code == 422
    assert database.requisitions.count_documents({}) == 0


@pytest.mark.parametrize('field,value', [('company_name', '  '), ('work_mode', ''), ('submission_deadline', ''), ('submission_deadline', '2000-01-01'), ('job_description', ''), ('skills', [' ']), ('headcount', 0)])
def test_invalid_posting_cannot_publish(setup, field, value):
    database, _, client, _ = setup
    body = payload()
    body[field] = value
    assert client.post('/api/superadmin/requisitions', json=body).status_code == 422
    assert database.requisitions.count_documents({}) == 0


@pytest.mark.parametrize('role', ['Hiring Manager', 'Admin', 'Recruiter', 'Candidate'])
def test_only_superadmin_can_manage_postings(setup, role):
    database, app, client, _ = setup
    app.dependency_overrides[get_current_user] = lambda: User(id='other', tenant_id='other', role=role)
    for method, path, kwargs in [('get', '', {}), ('post', '', {'json': payload()}), ('get', '/req/applicants', {}), ('get', '/req/viewers', {}), ('post', '/req/close', {})]:
        assert getattr(client, method)('/api/superadmin/requisitions' + path, **kwargs).status_code == 403
    assert database.requisitions.count_documents({}) == 0


def test_applicants_are_scoped_and_in_shared_candidate_pool(setup, monkeypatch):
    import importlib
    shared_db = importlib.import_module("modules.shared.db")
    import main
    database, _, client, user = setup
    monkeypatch.setattr(shared_db, 'db', database)
    req_id = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    database.candidate_submissions.insert_many([
        {'id': 'applicant', 'requisition_id': req_id, 'candidate_name': 'Candidate', 'candidate_email': 'person@example.com',
         'vendor_name': 'Direct Applicant', 'resume_pdf': 'private-file', 'details': {'candidate_phone': '123'}, 'status': 'Submitted'},
        {'id': 'other-applicant', 'requisition_id': 'other', 'candidate_email': 'other@example.com'},
    ])
    applicants = client.get(f'/api/superadmin/requisitions/{req_id}/applicants').json()
    assert [row['id'] for row in applicants] == ['applicant']
    assert applicants[0]['has_resume'] is True
    assert 'resume_pdf' not in applicants[0]
    assert client.get('/api/superadmin/requisitions').json()[0]['applicants_count'] == 1
    pool = main.get_superadmin_candidate_pool(search=None, source=None, vendor=None, skill=None, current_user=user)
    candidate = next(row for row in pool['candidates'] if row['candidate_email'] == 'person@example.com')
    assert candidate['has_resume'] is True
    assert candidate['applications'][0]['requisition_id'] == req_id
    assert candidate['applications'][0]['company_name'] == 'Asimovx Technology AB'
    assert client.post(f'/api/superadmin/requisitions/{req_id}/close').status_code == 200
    assert database.requisitions.find_one({'id': req_id})['status'] == 'Closed'
    assert len(client.get(f'/api/superadmin/requisitions/{req_id}/applicants').json()) == 1


def test_cannot_read_or_close_unmanaged_requisition(setup):
    database, _, client, _ = setup
    database.requisitions.insert_one({'id': 'client-owned', 'status': 'Published'})
    assert client.get('/api/superadmin/requisitions/client-owned/applicants').status_code == 404
    assert client.post('/api/superadmin/requisitions/client-owned/close').status_code == 404
    assert database.requisitions.find_one({'id': 'client-owned'})['status'] == 'Published'


def test_posting_is_visible_on_public_board_with_correct_company(setup, monkeypatch):
    from contextlib import contextmanager
    from modules.shared.db import Session
    import main
    database, _, client, _ = setup
    req_id = client.post('/api/superadmin/requisitions', json=payload(internal_link='https://internal.example/client-brief')).json()['id']
    @contextmanager
    def session_factory():
        yield Session(database=database)
    monkeypatch.setattr(main, 'get_session', session_factory)
    monkeypatch.setattr(main, '_auto_close_expired', lambda: None)
    main._cache.clear()
    listings = main.list_public_requisitions()
    assert len(listings) == 1
    assert listings[0]['id'] == req_id
    assert listings[0]['company_name'] == 'Asimovx Technology AB'
    assert 'internal.example' not in str(listings)
    detail = main.get_public_requisition(req_id)
    assert 'internal.example' not in str(detail)
    assert 'internal.example' not in str(database.requisitions.find_one({'id': req_id}))
    assert detail['generated_jd_markdown'] == 'Build digital campaigns for our client.'
    assert detail['structured_role']['work_mode'] == 'On-site'
    assert detail['structured_role']['location'] == 'Kozhikode'
    main._cache.clear()


def test_public_application_to_managed_posting_saves_resume_in_pool(setup, monkeypatch):
    import asyncio
    import base64
    import importlib
    from contextlib import contextmanager
    from modules.shared.db import Session
    from modules.candidate import telegram_service, outreach_service
    import main
    database, _, client, user = setup
    monkeypatch.setattr(importlib.import_module('modules.shared.db'), 'db', database)
    @contextmanager
    def session_factory():
        yield Session(database=database)
    monkeypatch.setattr(main, 'get_session', session_factory)
    monkeypatch.setattr(telegram_service, 'get_telegram_bot_username', lambda: 'test_bot')
    monkeypatch.setattr(outreach_service, 'create_candidate_application_outreach', lambda **kwargs: {})
    req_id = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    resume = base64.b64encode(b'%PDF original resume').decode()
    database.candidates.insert_one({'id': 'candidate', 'candidate_name': 'Candidate', 'candidate_email': 'person@example.com',
        'resume_pdf': resume, 'filename': 'resume.pdf', 'skills': ['SEO'], 'details': {}})
    result = asyncio.run(main.apply_to_requisition(req_id, name='Candidate', email='person@example.com', phone='',
        linkedin_url='', github_url='', cover_note='', resume=None))
    assert result['status'] == 'success'
    applicants = client.get(f'/api/superadmin/requisitions/{req_id}/applicants').json()
    assert len(applicants) == 1 and applicants[0]['has_resume']
    candidate = database.candidates.find_one({'candidate_email': 'person@example.com'})
    assert candidate['resume_pdf'] == resume
    pool = main.get_superadmin_candidate_pool(search=None, source=None, vendor=None, skill=None, current_user=user)
    assert len(pool['candidates']) == 1
    assert pool['candidates'][0]['applications'][0]['requisition_id'] == req_id
    assert pool['candidates'][0]['has_resume']


def test_edit_preserves_applicants_status_and_updates_public_fields(setup):
    database, _, client, _ = setup
    body = payload()
    req_id = client.post('/api/superadmin/requisitions', json=body).json()['id']
    original = database.requisitions.find_one({'id': req_id})
    database.candidate_submissions.insert_one({'id': 'application', 'requisition_id': req_id})
    database.requisitions.update_one({'id': req_id}, {'$set': {'status': 'Closed', 'structured_role.extra': 'preserved'}})
    body.pop('client_request_id')
    body.update(company_name='New Client', title='Updated Role', work_mode='Hybrid', job_description='Updated summary', submission_deadline='2099-11-12')
    response = client.put(f'/api/superadmin/requisitions/{req_id}', json=body)
    assert response.status_code == 200, response.text
    assert response.json()['applicants_count'] == 1
    row = database.requisitions.find_one({'id': req_id})
    assert row['status'] == 'Closed'
    assert row['created_at'] == original['created_at']
    assert row['tenant_id'] == original['tenant_id']
    assert row['structured_role']['extra'] == 'preserved'
    assert row['structured_role']['work_mode'] == 'Hybrid'
    assert row['structured_role']['submission_deadline'] == '2099-11-12'
    assert row['generated_jd_markdown'] == row['intent']['description'] == row['structured_role']['job_description'] == 'Updated summary'
    assert row['title'] == row['intent']['title'] == row['structured_role']['title'] == 'Updated Role'
    assert database.company_profiles.find_one({'id': row['company_profile_id']})['name'] == 'New Client'
    assert database.company_profiles.find_one({'id': original['company_profile_id']})['name'] == original['company_name']
    assert database.requisitions.count_documents({}) == 1


def test_edit_rejects_invalid_details_and_unmanaged_roles(setup):
    database, _, client, _ = setup
    body = payload()
    req_id = client.post('/api/superadmin/requisitions', json=body).json()['id']
    body.pop('client_request_id')
    assert client.put('/api/superadmin/requisitions/missing', json=body).status_code == 404
    database.requisitions.insert_one({'id': 'unmanaged'})
    assert client.put('/api/superadmin/requisitions/unmanaged', json=body).status_code == 404
    body['work_mode'] = ''
    assert client.put(f'/api/superadmin/requisitions/{req_id}', json=body).status_code == 422
    assert database.requisitions.find_one({'id': req_id})['structured_role']['work_mode'] == 'On-site'


@pytest.mark.parametrize('role', ['Hiring Manager', 'Admin', 'Recruiter', 'Candidate'])
def test_edit_requires_superadmin(setup, role):
    _, app, client, _ = setup
    app.dependency_overrides[get_current_user] = lambda: User(id='other', tenant_id='other', role=role)
    body = payload()
    body.pop('client_request_id')
    assert client.put('/api/superadmin/requisitions/req', json=body).status_code == 403


def test_internal_link_is_optional_editable_and_clearable(setup):
    database, _, client, _ = setup
    body = payload(internal_link='https://internal.example/brief')
    result = client.post('/api/superadmin/requisitions', json=body).json()
    assert result['internal_link'] == body['internal_link']
    assert client.get('/api/superadmin/requisitions').json()[0]['internal_link'] == body['internal_link']
    body.pop('client_request_id')
    body['internal_link'] = 'https://internal.example/updated'
    assert client.put(f"/api/superadmin/requisitions/{result['id']}", json=body).json()['internal_link'] == body['internal_link']
    body['internal_link'] = ''
    assert client.put(f"/api/superadmin/requisitions/{result['id']}", json=body).json()['internal_link'] == ''
    assert client.post('/api/superadmin/requisitions', json=payload()).json()['internal_link'] == ''


@pytest.mark.parametrize('url', ['javascript:alert(1)', 'data:text/html,test', 'file:///tmp/file', 'not-a-link'])
def test_internal_link_rejects_unsafe_or_invalid_urls(setup, url):
    _, _, client, _ = setup
    assert client.post('/api/superadmin/requisitions', json=payload(internal_link=url)).status_code == 422


def test_admin_list_closes_expired_postings_and_preserves_applicants(setup):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    database, _, client, _ = setup
    today = datetime.now(ZoneInfo('Asia/Kolkata')).date()
    expired = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    due_today = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    database.requisitions.update_one({'id': expired}, {'$set': {'structured_role.submission_deadline': (today - timedelta(days=1)).isoformat()}})
    database.requisitions.update_one({'id': due_today}, {'$set': {'structured_role.submission_deadline': today.isoformat()}})
    database.candidate_submissions.insert_one({'id': 'applicant', 'requisition_id': expired})
    rows = {row['id']: row for row in client.get('/api/superadmin/requisitions').json()}
    assert rows[expired]['status'] == 'Closed'
    assert rows[expired]['applicants_count'] == 1
    assert rows[due_today]['status'] == 'Published'
    assert database.requisitions.find_one({'id': expired})['status'] == 'Closed'
    assert len(client.get(f'/api/superadmin/requisitions/{expired}/applicants').json()) == 1


def test_public_expiry_runs_before_cached_listing(setup, monkeypatch):
    from contextlib import contextmanager
    from modules.shared.db import Session
    from fastapi import HTTPException
    import main
    database, _, client, _ = setup
    req_id = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    @contextmanager
    def session_factory():
        yield Session(database=database)
    monkeypatch.setattr(main, 'get_session', session_factory)
    monkeypatch.setattr(main, '_auto_close_last_run', 0)
    main._cache.clear()
    assert any(row['id'] == req_id for row in main.list_public_requisitions())
    database.requisitions.update_one({'id': req_id}, {'$set': {'structured_role.submission_deadline': '2000-01-01'}})
    monkeypatch.setattr(main, '_auto_close_last_run', 0)
    assert main.list_public_requisitions() == []
    assert database.requisitions.find_one({'id': req_id})['status'] == 'Closed'
    with pytest.raises(HTTPException) as error:
        main.get_public_requisition(req_id)
    assert error.value.status_code == 404
    main._cache.clear()


def test_views_deduplicate_sessions_and_verified_candidates_and_match_applications(setup, monkeypatch):
    from modules.candidate_profile import router as candidate_auth
    from modules.identity.services.auth_service import create_access_token
    database, _, client, _ = setup
    monkeypatch.setattr(candidate_auth, 'db', database)
    req = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    path = f'/api/public/requisitions/{req}/views'
    for _ in range(2):
        assert client.post(path, json={'visitor_id': 'browser-one'}).status_code == 204
    database.candidates.insert_one({'id': 'candidate-one', 'candidate_name': 'Arjun', 'candidate_email': 'arjun@example.test', 'password_hash': 'private'})
    token = create_access_token({'sub': 'arjun@example.test', 'role': 'CandidateProfile'})
    headers = {'Authorization': f'Bearer {token}'}
    for browser in ['first-device', 'second-device']:
        assert client.post(path, headers=headers, json={'visitor_id': browser}).status_code == 204
    original = database.requisition_views.find_one({'candidate_email': 'arjun@example.test'})
    assert original['candidate_id'] == 'candidate-one'
    database.candidate_submissions.insert_many([
        {'id': 'app', 'requisition_id': req, 'candidate_email': 'ARJUN@example.test'},
        {'id': 'elsewhere', 'requisition_id': 'other', 'candidate_email': 'other@example.test'},
    ])
    data = client.get(f'/api/superadmin/requisitions/{req}/viewers').json()
    assert (data['total'], data['identified_count'], data['anonymous_count']) == (2, 1, 1)
    identified = next(row for row in data['viewers'] if row['candidate_email'])
    assert identified['candidate_name'] == 'Arjun'
    assert identified['has_applied'] is True
    assert identified['last_viewed_at'].endswith('+00:00')
    assert not any('password' in str(row) or 'visitor_id' in row for row in data['viewers'])
    anonymous = next(row for row in data['viewers'] if not row['candidate_email'])
    assert anonymous['candidate_name'] == 'Anonymous visitor'
    assert anonymous['has_applied'] is False
    listed = client.get('/api/superadmin/requisitions').json()[0]
    assert listed['viewers_count'] == 2
    assert listed['applicants_count'] == 1
    client.post(f'/api/superadmin/requisitions/{req}/close')
    assert client.get(f'/api/superadmin/requisitions/{req}/viewers').json()['total'] == 2
    assert client.post(path, json={'visitor_id': 'new-session'}).status_code == 404


def test_views_reject_forged_identity_and_unpublished_roles(setup, monkeypatch):
    from modules.candidate_profile import router as candidate_auth
    from modules.identity.services.auth_service import create_access_token
    database, _, client, _ = setup
    monkeypatch.setattr(candidate_auth, 'db', database)
    req = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    path = f'/api/public/requisitions/{req}/views'
    assert client.post(path, json={'visitor_id': 'session', 'candidate_email': 'forged@example.test'}).status_code == 422
    assert client.post(path, json={'visitor_id': '<script>'}).status_code == 422
    assert client.post(path, json={'visitor_id': 'session'}, headers={'Authorization': 'Bearer invalid'}).status_code == 401
    staff_token = create_access_token({'sub': 'admin', 'role': 'Super Admin'})
    assert client.post(path, json={'visitor_id': 'session'}, headers={'Authorization': f'Bearer {staff_token}'}).status_code == 403
    database.requisitions.insert_one({'id': 'draft', 'status': 'Draft'})
    database.requisitions.insert_one({'id': 'expired', 'status': 'Published', 'structured_role': {'submission_deadline': '2000-01-01'}})
    for missing in ['draft', 'expired', 'missing']:
        assert client.post(f'/api/public/requisitions/{missing}/views', json={'visitor_id': 'session'}).status_code == 404
    assert database.requisition_views.count_documents({}) == 0
    assert client.get('/api/superadmin/requisitions/missing/viewers').status_code == 404


def test_viewers_pagination_is_scoped_to_requested_role(setup):
    from datetime import datetime, timezone
    database, _, client, _ = setup
    req = client.post('/api/superadmin/requisitions', json=payload()).json()['id']
    now = datetime.now(timezone.utc)
    database.requisition_views.insert_many([
        {'_id': str(index), 'requisition_id': req, 'candidate_email': '', 'first_viewed_at': now, 'last_viewed_at': now}
        for index in range(51)
    ] + [{'_id': 'private-other', 'requisition_id': 'other', 'candidate_email': 'other@example.test'}])
    path = f'/api/superadmin/requisitions/{req}/viewers'
    first = client.get(path).json()
    second = client.get(path + '?page=2').json()
    assert first['total'] == 51 and first['has_more'] is True
    assert len(first['viewers']) == 50
    assert len(second['viewers']) == 1 and second['has_more'] is False
    assert set(row['id'] for row in first['viewers']).isdisjoint(row['id'] for row in second['viewers'])
    assert 'private-other' not in str(first) + str(second)
    assert client.get(path + '?page=0').status_code == 422


def test_private_tracker_workflow(setup, monkeypatch):
    from modules.requisition import tracker
    db, app, client, user = setup
    monkeypatch.setattr(tracker, 'db', db)
    app.include_router(tracker.router)
    url = '/api/superadmin/jobs'
    job = client.post(url, json=dict(title='Designer', company_name='Studio', headcount=2)).json()
    assert db.requisitions.count_documents({}) == 0
    path = url + '/' + job['id']
    job['candidates'] = [dict(id='one', name='Alice', status='Joined')]
    partial = client.put(path, json=job).json()
    assert "stage" in partial, partial
    assert partial['stage'] != 'Filled'
    assert client.put(path, json=job).status_code == 409
    assert client.put(path, json=dict(partial, stage='Filled')).status_code == 422
    partial['candidates'].append(dict(id='two', name='Bob', status='Joined'))
    result = client.put(path, json=dict(partial, note='Complete')).json()
    assert result['stage'] == 'Filled'
    assert client.get(url).json()[0]['history'][-1]['note'] == 'Complete'
    body = dict(payload(), client_request_id=job['id'])
    posted = client.post('/api/superadmin/requisitions', json=body).json()
    assert posted['id'] == job['posting_id']
    user.role = 'Vendor'
    assert client.get(url).status_code == 403
