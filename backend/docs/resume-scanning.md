# Résumé scanning

Candidate Pool queues a scan when Super Admin saves a résumé. The stored original
remains available for download. For the existing pool, **Scan pending résumés**
in Candidate Pool processes stored originals using the same scanner. Its counts
cover candidate and application documents, which can include multiple copies of
a candidate's résumé.

For continuous processing and backfill, run the worker under a process supervisor
with the same MongoDB settings as the app. Run from the backend directory.

    python -m modules.candidate.scan_worker

Add --once to drain the available queue and exit. Local runs route to QA by
default. The Super Admin action runs against the database of the deployed app.

Each scan claims a MongoDB record with an expiring lease. Completed results
retain per-page evidence and warnings. The scanner uses bundled English
Tesseract data with the Linux OCR wheel. On macOS, install the Tesseract CLI
for local scans. PDF extraction supports up to 250 pages. Word preview shows
extracted text and preserves the original file for download.
