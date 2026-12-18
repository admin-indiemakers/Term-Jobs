from io import BytesIO
from types import SimpleNamespace

import pytest
from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient

from modules.identity.router import get_current_user
from modules.candidate.resume_preview import router, resume_fields

URL = '/api/superadmin/candidate-pool/preview'
TEXT = ('Alex Thomas\nSales Executive\nalex@example.org\n+91 98765 43210\n'
        'Skills: Negotiation, CRM\nProfessional Summary\nFive years in sales.')


def client(role='Super Admin'):
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role=role)
    return TestClient(app)


@pytest.mark.parametrize('extension', ['docx', 'pdf'])
def test_resume_preview(extension):
    if extension == 'docx':
        doc = Document()
        for line in TEXT.splitlines():
            doc.add_paragraph(line)
        buffer = BytesIO()
        doc.save(buffer)
        data = buffer.getvalue()
    else:
        pymupdf = pytest.importorskip('pymupdf')
        with pymupdf.open() as doc:
            doc.new_page().insert_text((50, 50), TEXT)
            data = doc.tobytes()
    response = client().post(URL, files={'resume': ('cv.' + extension, data)})
    assert response.json() == dict(name='Alex Thomas', email='alex@example.org',
                                   phone='+919876543210', title='Sales Executive',
                                   skills='Negotiation, CRM', summary='Five years in sales.')


def test_no_invented_fields():
    assert not any(resume_fields('Resume\nEducation\n2020').values())


def test_file_validation_and_permissions():
    api = client()
    assert api.post(URL, files={'resume': ('cv.txt', b'x')}).status_code == 415
    assert api.post(URL, files={'resume': ('cv.docx', b'x')}).status_code == 422
    assert api.post(URL, files={'resume': ('cv.pdf', b'x'*4000001)}).status_code == 413
    assert client('Vendor').post(URL, files={'resume': ('cv.pdf', b'x')}).status_code == 403


def test_batch_row_retry_creates_one_candidate(monkeypatch):
    from importlib import import_module
    import mongomock
    import main

    database = mongomock.MongoClient().db
    monkeypatch.setattr(import_module('modules.shared.db'), 'db', database)
    app = FastAPI()
    app.post('/pool')(main.add_superadmin_candidate)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role='Super Admin', id='admin')
    api = TestClient(app)
    doc = Document()
    doc.add_paragraph(TEXT)
    buffer = BytesIO()
    doc.save(buffer)
    data = dict(name='Alex Thomas', email='alex@example.org', import_id='batch-row-1')
    files = {'resume': ('alex.docx', buffer.getvalue())}
    first = api.post('/pool', data=data, files=files)
    retry = api.post('/pool', data=data, files=files)
    assert first.status_code == retry.status_code == 200
    assert first.json()['candidate_id'] == retry.json()['candidate_id']
    assert database.candidates.count_documents({}) == 1
    assert 'Alex Thomas' in database.candidates.find_one()['extracted_text']
