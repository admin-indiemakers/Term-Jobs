"""Evidence-based matching for accounting leadership roles."""
import re
from datetime import date

ACCOUNTING = r'\b(?:accountant|accounting|accounts (?:manager|head)|financial controller|finance manager|head of (?:finance|accounts)|chief financial officer)\b'
LEADERSHIP = r'\b(?:(?:chief|head|senior) accountant|accounts (?:manager|head)|finance manager|financial controller|(?:led|managed|supervised) (?:a |the )?(?:\d+[- ](?:person|member) |accounting |finance )?team)\b'
COMPETENCIES = {
    'Accounts finalization': r'finali[sz](?:ation|ing|ed)|financial statements|balance sheets?',
    'Financial reporting': r'financial reporting|management accounts|statutory reporting',
    'General ledger': r'general ledger|\bgl accounting\b|month[- ]end close',
    'Tax compliance': r'\bgst\b|\btds\b|\bvat\b|tax compliance',
    'Audit': r'statutory audit|internal audit|external audit|audit coordination',
    'Reconciliation': r'\breconciliation\b|\breconciled\b',
    'Payables and receivables': r'accounts payable|accounts receivable|\bap/ar\b',
    'Budgeting': r'\bbudgeting\b|forecasting',
}


def is_accounting_job(job):
    return bool(re.search(ACCOUNTING, job['title'], re.I))


def experience_years(text, domain):
    claimed = []
    intervals = []
    current = date.today().year
    for line in text.splitlines():
        if not re.search(domain, line, re.I):
            continue
        for years in re.findall(r'(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b', line, re.I):
            if int(years) < 70:
                claimed.append(int(years))
        for start, end in re.findall(
            r'\b((?:19|20)\d{2})\s*(?:[-–—]|to)\s*(\d{4}|present|current|now)\b', line, re.I
        ):
            start, end = int(start), int(end) if end.isdigit() else current
            if 0 < end - start <= 65 and end <= current:
                intervals.append((start, end))
    # Union of calendar-year intervals. Year-only dates are approximations.
    dated = len({year for lo, hi in intervals for year in range(lo, hi)})
    return dated or max(claimed, default=0), 'dated roles' if dated else 'résumé statement' if claimed else 'unknown'


def evaluate_accounting(job, pages):
    spans = [(p.get('page'), line.strip()) for p in pages
             for line in re.split(r'[\n;|]', p['text']) if line.strip()
             and not re.search(r'\b(?:no experience|not familiar|never used)\b', line, re.I)]
    lines = [line for _, line in spans]
    text = '\n'.join(lines)
    if not re.search(ACCOUNTING, text, re.I):
        return None
    years, source = experience_years(text, ACCOUNTING)
    leadership = bool(re.search(LEADERSHIP, text, re.I))
    senior = bool(re.search(r'\b(head|chief|manager|controller|lead)\b', job['title'], re.I))
    competencies = [label for label, rule in COMPETENCIES.items() if re.search(rule, text, re.I)]
    if not competencies and not years and not leadership:
        return None
    if senior and not leadership and (years < 8 or len(competencies) < 2):
        return None
    target = '\n'.join(job.get(key) or '' for key in ('skills', 'job_description'))
    requested = [label for label, rule in COMPETENCIES.items() if re.search(rule, target, re.I)]
    extras = re.split(r'[,;\n]', '\n'.join(job.get(key) or '' for key in ('skills', 'qualifications')))
    requested += [term.strip() for term in extras if term.strip()
                  and not any(re.search(rule, term, re.I) for rule in COMPETENCIES.values())]
    requested = list(dict.fromkeys(requested))
    confirmed = [term for term in requested if term in competencies
                 or (term not in COMPETENCIES and re.search(r'(?<!\w)' + re.escape(term) + r'(?!\w)', text, re.I))]
    preferred = [term.strip() for term in re.split(r'[,;\n]', job.get('preferred_skills') or '') if term.strip()]
    preferred_hits = [term for term in preferred if re.search(
        COMPETENCIES.get(term, r'(?<!\w)' + re.escape(term) + r'(?!\w)'), text, re.I)]
    matched = list(dict.fromkeys(confirmed + competencies + preferred_hits))
    minimum = re.search(r'\d+', job.get('experience') or '')
    missing = [label for label in requested if label not in confirmed]
    if minimum and years < int(minimum[0]):
        missing.append('Relevant experience below stated minimum' if years else 'Relevant experience unverified')
    if senior and not leadership:
        missing.append('Accounting leadership unverified')
    score = 10 + min(years, 30) + 9 * int(leadership) + 3 * len(competencies) + 2 * len(preferred_hits) - 4 * len(missing)
    evidence_pattern = '|'.join([ACCOUNTING, LEADERSHIP, *COMPETENCIES.values(), *(re.escape(term) for term in confirmed + preferred_hits)])
    evidence = [dict(page=page, text=line[:320]) for page, line in spans
                if re.search(evidence_pattern, line, re.I)][:8]
    return dict(score=score, hits=len(confirmed), skill_count=len(requested),
                matched=matched or ['Accounting experience'], missing=missing, evidence=evidence,
                experience_years=years or None, experience_source=source, role_hit=leadership)
