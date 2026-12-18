"""Process persisted resume files using atomic, expiring MongoDB claims."""
import argparse
import base64
import time
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from pymongo import ReturnDocument

from .document_scan import VERSION, scan_document

COLLECTIONS = ('candidates', 'candidate_submissions')
ORIGINAL = {'is_deleted': {'$ne': True}, 'resume_pdf': {'$type': 'string', '$nin': ['', None]}}


def scan_next(database, collection, *, candidate_id=None):
    now = datetime.now(timezone.utc)
    lease = str(uuid4())
    scope = {'id': candidate_id} if candidate_id else {}
    row = database[collection].find_one_and_update(
        {**ORIGINAL, **scope, 'resume_scan.version': {'$ne': VERSION},
         '$or': [{'resume_scan.lease_until': {'$exists': False}}, {'resume_scan.lease_until': {'$lt': now}}]},
        {'$set': {'resume_scan.status': 'processing', 'resume_scan.lease': lease,
                  'resume_scan.lease_until': now + timedelta(minutes=30)}},
        projection={'resume_pdf': 1, 'filename': 1}, return_document=ReturnDocument.AFTER,
    )
    if row is None:
        return False
    try:
        scan = scan_document(base64.b64decode(row['resume_pdf'], validate=True), row.get('filename') or '')
    except Exception:
        scan = dict(version=VERSION, status='failed', text='', pages=[])
    scan['scanned_at'] = datetime.now(timezone.utc)
    scan.pop('text')  # Page text retains provenance without duplicating the full document.
    # Leave room below MongoDB's document limit, including the original attachment.
    remaining = 400_000
    for page in scan['pages']:
        if len(page['text']) > remaining:
            page['text'] = page['text'][:remaining]
            page['warning'] = 'Text exceeded the indexing limit'
            scan['status'] = 'partial'
        remaining -= len(page['text'])
    database[collection].update_one(
        {'_id': row['_id'], 'resume_scan.lease': lease, 'resume_pdf': row['resume_pdf']},
        {'$set': {'resume_scan': scan}},
    )
    return True


def main():
    from modules.shared.db import db

    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true', help='Drain the current queue and exit')
    args = parser.parse_args()
    while True:
        processed = [scan_next(db, collection) for collection in COLLECTIONS]
        if not any(processed):
            if args.once:
                break
            time.sleep(10)


if __name__ == '__main__':
    main()
