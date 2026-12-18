"""Read an uploaded resume without creating a candidate or calling external services."""
import re
from io import BytesIO
from zipfile import ZipFile

from fastapi import APIRouter, Depends, HTTPException, UploadFile

from modules.requisition.superadmin_router import require_superadmin

router = APIRouter(dependencies=[Depends(require_superadmin)])


def read_resume(data, filename):
    stream = BytesIO(data)
    if filename.lower().endswith('.pdf'):
        from pypdf import PdfReader
        reader = PdfReader(stream)
        return '\n'.join(page.extract_text() or '' for page in reader.pages[:12])
    from modules.resume_screener.pipeline.extractor import extract_docx
    with ZipFile(stream) as archive:
        if sum(item.file_size for item in archive.infolist()) > 25000000:
            raise ValueError('Document too large')
    return extract_docx(stream)


def resume_fields(text):
    from .extractor import _build_fallback_profile
    profile = _build_fallback_profile(text)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    title = profile['candidate_title']
    if title not in lines or '@' in title:
        title = ''
    for line in lines[:6]:
        labeled = re.match(r'^(?:job title|title|designation|current role)\s*:\s*(.+)', line, re.I)
        if labeled:
            title = labeled[1]
            break
        if not title and len(line) < 65 and re.search(
                r'\b(accountant|recruiter|nurse|teacher|writer|executive|officer|coordinator|technician|scientist|marketer|administrator|director|intern)\b', line, re.I):
            title = line
    name = ''
    for line in lines[:5]:
        part = re.split(r'\s*[|•]\s*|\s+[-–—]\s+', line)[0]
        part = re.sub(r'^(?:full )?name\s*:\s*', '', part, flags=re.I)
        if (part != title and 1 <= len(part.split()) <= 5
                and re.fullmatch(r"[^\W\d_][^\W\d_ .'-]*(?:[ .'-]+[^\W\d_]+)*\.?", part)
                and not re.search(r'\b(cv|resume|curriculum|vitae|profile|contact|skills|summary|experience|education|objective|personal|professional)\b', part, re.I)):
            name = part
            break
    phone = ''
    for match in re.finditer(r'(?<!\w)\+?\d[\d ().-]{8,22}\d(?!\w)', text):
        digits = re.sub(r'\D', '', match.group())
        if 10 <= len(digits) <= 15:
            phone = ('+' if match.group().startswith('+') or len(digits) > 10 else '') + digits
            break
    skills = profile['skills']
    summary = ''
    for index, line in enumerate(lines):
        label = re.match(r'^(?:(?:professional|technical|key|core) )?(skills|summary|about me|profile|objective)(?:\s*[:–-]\s*|$)', line, re.I)
        if not label:
            continue
        value = line[label.end():] or (lines[index + 1] if index + 1 < len(lines) else '')
        if re.fullmatch(r'(?:skills|education|experience|employment|projects|summary|contact|certifications):?', value, re.I):
            continue
        if label[1].lower() == 'skills':
            skills = [s.strip() for s in re.split(r'[,;|•]', value) if s.strip()] + skills
        elif not summary:
            summary = value[:1500]
    return dict(name=name, email=profile['candidate_email'] or '', phone=phone, title=title,
                skills=', '.join(dict.fromkeys(skills)), summary=summary)


@router.post('/api/superadmin/candidate-pool/preview')
def preview(resume: UploadFile):
    filename = resume.filename or ''
    if not filename.lower().endswith(('.pdf', '.docx')):
        raise HTTPException(415, 'Choose a PDF or DOCX resume.')
    data = resume.file.read(4000001)
    if len(data) > 4000000:
        raise HTTPException(413, 'Choose a resume under 4 MB.')
    try:
        text = read_resume(data, filename)
    except Exception:
        raise HTTPException(422, 'Cannot read this resume. Try an unlocked PDF or DOCX.') from None
    if not text.strip():
        raise HTTPException(422, 'No text found. Try a text-based resume or enter details manually.')
    return resume_fields(text)
