"""Rank role-specific evidence without exposing raw resume text."""
import re

from .accounting_match import evaluate_accounting, is_accounting_job

STOP = set("""
a an and are as at be by can for from has have in is it of on or our the to we will with you your
about ability responsibilities qualifications skills skill experience years year required preferred
work working job role position candidate team looking strong knowledge must good excellent
senior junior sr jr lead remote onsite hybrid full time part contract level based including
developer engineer specialist manager professional experienced seeking company join
""".split())
ALIASES = {'reactjs': 'react', 'react.js': 'react', 'nodejs': 'node', 'node.js': 'node',
           'js': 'javascript', 'ts': 'typescript', 'postgresql': 'postgres',
           'k8s': 'kubernetes'}


def tokens(text):
    text = re.sub(r'\b(front|back|full)[ -](end|stack)\b', r'\1\2', str(text).lower())
    return [ALIASES.get(t, t) for t in re.findall(r'\w+(?:\.\w+)*(?:\+\+|#)?', text)
            if t not in STOP and not t.isdigit() and (len(t) > 1 or t in ('c', 'r'))]


def suggestions(database, job):
    accounting = is_accounting_job(job)
    title = set(tokens(job['title']))
    # Keep occupational words for role evidence, even when too generic to score.
    occupations = set(re.findall(r'\b(?:developer|engineer|specialist|manager|lead)\b', job['title'].lower()))
    if occupations & {'developer', 'engineer'}:
        occupations.update({'developer', 'engineer'})
    skills = set(tokens(job.get('skills', '')))
    description = set(tokens(job.get('job_description', ''))) - title - skills
    weights = {word: 1 for word in description}
    weights.update(dict.fromkeys(title, 4))
    weights.update(dict.fromkeys(skills, 6))
    if not title and len(skills) < 2:
        return []
    linked = {c['id'] for c in job.get('candidates', [])}
    excluded = set()
    ranked = {}
    fields = dict(id=1, candidate_id=1, candidate_name=1, candidate_email=1,
                  candidate_title=1, extracted_text=1, resume_text=1,
                  filename=1, **{'resume_scan.pages': 1})
    for collection in ('candidates', 'candidate_submissions'):
        for row in database[collection].find({'is_deleted': {'$ne': True}}, fields):
            cid = str(row.get('id') or row['_id'])
            key = (row.get('candidate_email') or '').strip().lower() or row.get('candidate_id') or cid
            if cid in linked or row.get('candidate_id') in linked:
                excluded.add(key)
                continue
            scanned = (row.get('resume_scan') or {}).get('pages') or []
            readable = [page for page in scanned if page['text'].strip()]
            resume = ('\n'.join(page['text'] for page in readable) or row.get('extracted_text') or row.get('resume_text') or '').strip()
            if not resume:
                continue
            if accounting:
                match = evaluate_accounting(job, readable or [{'page': None, 'text': resume}])
                if match:
                    rank = (match.pop('score'), match['hits'], match['role_hit'])
                    if key not in ranked or rank > ranked[key][0]:
                        ranked[key] = (rank, dict(id=cid, name=row.get('candidate_name') or 'Unnamed candidate',
                                                  title=row.get('candidate_title') or '', filename=row.get('filename'),
                                                  resume=True, **match))
                continue
            resume = '\n'.join(line for line in resume.splitlines()
                               if not re.search(r'\b(?:no experience|not familiar|never used)\b', line, re.I))
            evidence = set(tokens(resume))
            matched = weights.keys() & evidence
            skill_hits = skills & evidence
            if skills and len(skill_hits) * 4 < len(skills) * 3:
                continue
            # Require role terms together in a short passage, not scattered
            # across unrelated sections or a list of generic tools.
            role_hit = False
            for line in re.split(r'[\n;|]+', resume):
                if not line.strip():
                    continue
                words = line.lower().split()
                for start in range(0, len(words), 8):
                    span = ' '.join(words[start:start + 16])
                    if not title.issubset(tokens(span)):
                        continue
                    if occupations and not occupations.intersection(re.findall(r'\w+', span)):
                        continue
                    role_hit = bool(title or occupations)
                    if role_hit:
                        break
                if role_hit:
                    break
            if not role_hit and not (len(skill_hits) >= 2 and title and title <= evidence):
                continue
            if not role_hit and not skills:
                continue
            score = len(skill_hits) * 6 + 4 * int(role_hit) + min(5, len(description & evidence))
            rank = (score, len(skill_hits), role_hit)
            if key not in ranked or rank > ranked[key][0]:
                ranked[key] = (rank, dict(
                    id=cid, name=row.get('candidate_name') or 'Unnamed candidate',
                    title=row.get('candidate_title') or '', filename=row.get('filename'),
                    resume=True, role_hit=role_hit, skill_count=len(skills), hits=len(skill_hits),
                    matched=sorted(matched, key=lambda t: (-weights[t], t))[:8],
                    missing=sorted(skills - matched)[:8],
                    evidence=[dict(page=page['page'], text=line[:320])
                              for page in (readable or [{'page': None, 'text': resume}])
                              for line in page['text'].splitlines()
                              if (skills | title).intersection(tokens(line))][:6]))
    return [item for _, item in sorted(
        (value for key, value in ranked.items() if key not in excluded),
        key=lambda pair: pair[0], reverse=True)]
