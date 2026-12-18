import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { API_BASE_URL } from '../api/client';

export default function ResumePreviewModal({ token, filename, extractedText, evidence, candidateId, onClose }) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [showText, setShowText] = useState(Boolean(evidence?.length));
  const dialogRef = useRef(null);
  const closeRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl;
    async function loadResume() {
      try {
        const path = candidateId
          ? `/api/candidates/${encodeURIComponent(candidateId)}/resume`
          : '/api/candidate-profile/resume';
        const response = await fetch(`${API_BASE_URL}${path}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!response.ok) {
          const details = await response.json().catch(() => null);
          throw new Error(typeof details?.detail === 'string' ? details.detail : 'Could not load the uploaded resume. Please try again.');
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const type = blob.type.split(';')[0];
        const isWord = type.includes('word') || type === 'application/msword' || (!type && /\.docx?$/i.test(filename || ''));
        const isPdf = !isWord && (type === 'application/pdf' || (!type && /\.pdf$/i.test(filename || '')));
        objectUrl = URL.createObjectURL(blob);
        let pages = [];
        if (type === 'text/plain') pages = [{page: null, text: await blob.text()}];
        if (candidateId && (!isPdf || evidence?.length) && !pages.length) {
          const textResponse = await fetch(API_BASE_URL + path + '?view=text', {
            headers: { Authorization: 'Bearer ' + token },
            signal: controller.signal,
          }).catch(() => null);
          if (textResponse?.ok) pages = (await textResponse.json()).pages || [];
        }
        if (!controller.signal.aborted) setPreview({ url: objectUrl, isPdf, pages });
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message);
      }
    }
    loadResume();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, filename, candidateId, evidence]);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const handleKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key !== 'Tab') return;
      const controls = dialogRef.current?.querySelectorAll('button, a[href], iframe, [tabindex="0"]');
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 p-3 sm:p-6" onClick={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Uploaded resume preview"
        className="flex h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b p-4">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold text-neutral-900">Uploaded Resume</h2>
            <p className="truncate text-xs text-neutral-500">{filename}</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close resume preview"
            className="rounded-lg px-3 py-1.5 text-sm font-semibold text-neutral-700 hover:bg-neutral-100">Close</button>
        </div>
        {preview?.isPdf && preview.pages.length > 0 && <div className="border-b p-3">
          <button type="button" className="text-sm font-semibold text-teal-800" onClick={() => setShowText(!showText)}>
            {showText ? 'View original PDF' : 'View highlighted text'}
          </button>
        </div>}
        <div className="min-h-0 flex-1 bg-neutral-100">
          {error ? <p role="alert" className="p-5 text-sm text-red-700">{error}</p>
            : !preview ? <p role="status" className="p-5 text-sm text-neutral-600">Loading resume…</p>
            : preview.isPdf && (!showText || !preview.pages.length) ? <iframe title="Uploaded resume" src={preview.url} className="h-full w-full border-0" />
            : <div className="h-full overflow-auto p-5">
                <p className="mb-3 text-xs text-neutral-500">{preview.isPdf ? "Extracted résumé text" : "Word document text preview"}</p>
                {preview.pages.length ? preview.pages.map((page, index) => (
                  <section key={index} className="mb-3 rounded-xl bg-white p-5 text-sm">
                    {page.page && <h3 className="mb-2 font-semibold">Page {page.page}</h3>}
                    {page.text.split('\n').map((line, n) => <div className="whitespace-pre-wrap break-words" key={n}>
                      {evidence?.some(item => (item.page == null || item.page === page.page) && item.text && line.includes(item.text))
                        ? <mark className="bg-teal-100">{line}</mark> : line}
                    </div>)}
                  </section>
                )) : extractedText ? <pre className="whitespace-pre-wrap break-words rounded-xl bg-white p-5 text-sm text-neutral-800">{extractedText}</pre>
                  : <p className="text-sm text-neutral-700">A text preview is unavailable for this document. You can download the original file below.</p>}
              </div>}
        </div>
        {preview && <div className="flex justify-end border-t p-3">
          <a href={preview.url} download={filename || 'resume'}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white">Download original</a>
        </div>}
      </div>
    </div>,
    document.body,
  );
}
