import base64
import shutil
from io import BytesIO
from types import SimpleNamespace
from pathlib import Path

import mongomock
import pytest
from docx import Document

from modules.candidate.document_scan import scan_document
from modules.candidate.scan_worker import scan_next
from modules.requisition.suggestions import suggestions


def test_native_and_scanned_pages_reach_head_accountant_matching():
    pytest.importorskip('pypdfium2')
    pdf = pytest.importorskip('pymupdf')
    if not shutil.which('tesseract'):
        pytest.importorskip('tesserocr')
    with pdf.open() as images, pdf.open() as document:
        page = images.new_page()
        page.insert_text((60, 100), 'Finance Manager 1999 - 2025\nManaged the accounting team\nFinancial reporting and GST compliance', fontsize=17)
        image = page.get_pixmap(matrix=pdf.Matrix(2, 2)).tobytes('png')
        document.new_page().insert_text((60, 100), 'Professional resume and qualifications. References available on request.')
        page = document.new_page()
        page.insert_image(page.rect, stream=image)
        data = document.tobytes()
    db = mongomock.MongoClient().db
    db.candidates.insert_one({
        'id': 'finance', 'filename': 'scan.pdf', 'candidate_name': 'Accounting Candidate',
        'resume_pdf': base64.b64encode(data).decode(), 'candidate_title': 'Finance Manager',
    })
    db.candidates.insert_one({'id': 'sales', 'extracted_text': 'Sales Manager with 25 years of experience'})
    assert scan_next(db, 'candidates')
    assert not scan_next(db, 'candidates')
    row = db.candidates.find_one({'id': 'finance'})
    assert row['resume_scan']['status'] == 'complete'
    result = suggestions(db, {'title': 'Head Accountant', 'experience': '20 years', 'skills': 'GST'})
    assert [match['id'] for match in result] == ['finance']
    assert result[0]['experience_years'] == 26
    assert result[0]['hits'] == 1
    assert any(item['page'] == 2 for item in result[0]['evidence'])


def test_docx_and_legacy_word_preview(monkeypatch):
    from importlib import import_module
    from modules.candidate.router import get_candidate_resume

    db = mongomock.MongoClient().db
    monkeypatch.setattr(import_module('modules.shared.db'), 'db', db)
    doc = Document()
    doc.add_heading('Chief Accountant')
    doc.add_table(rows=1, cols=1).cell(0, 0).text = 'GST and statutory audit'
    stream = BytesIO()
    doc.save(stream)
    legacy = Path(__file__).with_name('candidate') / 'fixtures' / 'legacy-accountant.doc'
    docs = [('docx', stream.getvalue()), ('doc', legacy.read_bytes())]
    for extension, original in docs:
        db.candidates.insert_one({
            'id': extension, 'filename': f'resume.{extension}',
            'resume_pdf': base64.b64encode(original).decode(),
        })
        actor = SimpleNamespace(role='Super Admin')
        assert get_candidate_resume(extension, actor).body == original
        response = get_candidate_resume(extension, actor, view='text')
        assert b'Chief Accountant' in response.body
