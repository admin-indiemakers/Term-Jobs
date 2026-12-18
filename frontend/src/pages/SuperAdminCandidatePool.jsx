import ResumeBatch from '../components/admin/ResumeBatch';
import CandidateApplicationActions from '../components/admin/CandidateApplicationActions';
import AdminPageHeader, { AdminMetric } from '../components/admin/AdminPageHeader';
import { useEffect, useState, useMemo, useRef } from 'react';
import { API_BASE_URL, request, clearApiCache } from '../api/client';
import { useAuth } from '../context/AuthContext';
import NotificationBell from '../components/NotificationBell';
import {
  Users,
  Search,
  FileText,
  Download,
  Eye,
  Building2,
  ExternalLink,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Layers,
  Phone,
  Mail,
  Globe,
  X,
  UserCheck,
  Briefcase,
  LogOut
} from 'lucide-react';
import { validatePhone } from '../utils/phoneValidation';

const emptyCandidate = {
    name: '',
    email: '',
    phone: '',
    title: '',
    vendor_name: 'Direct Applicant',
    skills: '',
    summary: '',
    resumeFile: null,
  };

const getSkillsArray = (skills) => {
  if (Array.isArray(skills)) {
    return skills
      .flatMap((s) => (typeof s === 'string' ? s.split(',').map((x) => x.trim()).filter(Boolean) : [String(s).trim()]))
      .filter(Boolean);
  }
  if (typeof skills === 'string') {
    return skills.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
};

const applicationFitLabel = (app) => app.resume_match_score != null
  ? `${Math.round(app.resume_match_score)}% Resume match`
  : app.match_score != null ? `${Math.round(app.match_score)}% Saved fit · resume score unavailable` : 'Resume match unavailable';

export default function SuperAdminCandidatePool() {
  const { token, logout } = useAuth();
  const [candidates, setCandidates] = useState([]);
  const [vendorsList, setVendorsList] = useState([]);
  const [stats, setStats] = useState({
    total: 0,
    portal_applicants: 0,
    vendor_candidates: 0,
    resumes_count: 0,
    contributing_vendors: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [applicationAction, setApplicationAction] = useState('');

  const handleApplicationAction = async (application, action) => {
    setApplicationAction(`${application.submission_id}:${action}`);
    setError('');
    setSuccess('');
    try {
      const result = await request(`/api/candidates/${encodeURIComponent(application.submission_id)}/${action}`, {
        token, method: 'POST', body: { requisition_id: application.requisition_id },
      });
      setSuccess(result.message);
      await fetchPoolData(true);
    } catch (err) {
      setError(err.message || 'Could not update this application.');
    } finally {
      setApplicationAction('');
    }
  };

  const renderApplicationActions = (application) => (
    <CandidateApplicationActions application={application} applicationAction={applicationAction} onAction={handleApplicationAction} />
  );

  // Search and Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSource, setSelectedSource] = useState('all'); // 'all', 'portal', 'vendor'
  const [selectedVendor, setSelectedVendor] = useState('all');
  const [selectedSkill, setSelectedSkill] = useState('all');

  // Modals and Inspector
  const [selectedCandidateForModal, setSelectedCandidateForModal] = useState(null);
  const [applicationsCandidateId, setApplicationsCandidateId] = useState('');
  const applicationsSection = useRef(null);
  const viewApplications = (candidate) => {
    setApplicationsCandidateId(candidate.id);
    applicationsSection.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [inspectCandidate, setInspectCandidate] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [deleteCandidateTarget, setDeleteCandidateTarget] = useState(null);

  // Resume PDF preview state
  const [pdfBlobUrl, setPdfBlobUrl] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState('');

  // Add Candidate Form
  const [addForm, setAddForm] = useState(emptyCandidate);
  const [reading, setReading] = useState(false);
  const [previewMessage, setPreviewMessage] = useState('');
  const uploadSequence = useRef(0);
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addError, setAddError] = useState('');

  const fetchPoolData = async (forceRefresh = false) => {
    setLoading(true);
    if (forceRefresh) {
      clearApiCache();
    }
    const startTime = Date.now();
    try {
      const res = await request('/api/superadmin/candidate-pool', { token, forceRefresh, noCache: true });
      setCandidates(res.candidates || []);
      setVendorsList(res.vendors || []);
      if (res.stats) setStats(res.stats);
      setError('');
      return res;
    } catch (err) {
      setError(err.message || 'Failed to load Candidate Pool');
      throw err;
    } finally {
      const elapsed = Date.now() - startTime;
      if (forceRefresh && elapsed < 400) {
        setTimeout(() => setLoading(false), 400 - elapsed);
      } else {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchPoolData().catch(() => {});
  }, [token]);

  // Clean up PDF blob URL when modal closes
  useEffect(() => {
    if (!selectedCandidateForModal && pdfBlobUrl) {
      URL.revokeObjectURL(pdfBlobUrl);
      setPdfBlobUrl(null);
    }
  }, [selectedCandidateForModal]);

  // Auto-dismiss success notification
  useEffect(() => {
    if (success) {
      const t = setTimeout(() => setSuccess(''), 3000);
      return () => clearTimeout(t);
    }
  }, [success]);

  // Handle viewing resume in modal
  const handleViewResume = async (cand) => {
    setSelectedCandidateForModal(cand);
    setPdfLoading(false);
    setPdfError('');
    if (pdfBlobUrl) {
      URL.revokeObjectURL(pdfBlobUrl);
      setPdfBlobUrl(null);
    }

    if (cand.filename?.toLowerCase().endsWith('.docx')) {
      setPdfError('DOCX files cannot be previewed here. Use Download to open the original file.');
      return;
    }

    setPdfLoading(true);

    try {
      const res = await fetch(`${API_BASE_URL}/api/candidates/${encodeURIComponent(cand.id)}/resume`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        throw new Error(`Unable to fetch resume (${res.status})`);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setPdfBlobUrl(url);
    } catch (err) {
      setPdfError(err.message || 'Error loading PDF resume preview');
    } finally {
      setPdfLoading(false);
    }
  };

  // Handle direct resume download
  const handleDownloadResume = async (cand) => {
    if (!cand?.has_resume) {
      setError('No resume has been uploaded for this candidate.');
      return;
    }
    try {
      const res = await fetch(`${API_BASE_URL}/api/candidates/${encodeURIComponent(cand.id)}/resume`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const details = await res.json().catch(() => null);
        throw new Error(typeof details?.detail === 'string' ? details.detail : `Resume download failed (${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const extension = cand.filename?.toLowerCase().endsWith('.docx') ? 'docx' : 'pdf';
      a.download = `${(cand.candidate_name || 'Candidate').replace(/[^a-z0-9_-]+/gi, '_')}_Resume.${extension}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(`Could not download resume: ${err.message}`);
    }
  };

  // Handle candidate deletion
  const handleDeleteCandidate = async () => {
    if (!deleteCandidateTarget) return;
    try {
      await request(`/api/superadmin/candidate-pool/${deleteCandidateTarget.id}`, {
        token,
        method: 'DELETE',
      });
      setSuccess(`Candidate ${deleteCandidateTarget.candidate_name} removed from pool.`);
      setDeleteCandidateTarget(null);
      if (inspectCandidate?.id === deleteCandidateTarget.id) {
        setInspectCandidate(null);
      }
      fetchPoolData(true).catch(() => {});
    } catch (err) {
      setError(err.message || 'Failed to remove candidate');
    }
  };

  const [batch, setBatch] = useState(null);
  const picker = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [dropNotice, setDropNotice] = useState('');

  function chooseResumes(files) {
    if (batch || addSubmitting) {
      setDropNotice('Finish or close this import before dropping another batch.');
      return;
    }
    setDropNotice('');
    setShowAddModal(true);
    setAddError('');
    if (!files.length) {
      setAddError('No files received. Select PDF or DOCX files using Choose files.');
      return;
    }
    if (files.length === 1) return previewResume(files[0]);
    uploadSequence.current++;
    setReading(false);
    setBatch(Array.from(files));
  }

  // Native file drags can land on the table, dialog, or file input itself.
  // Capture before the browser opens a file or applies the input default.
  useEffect(() => {
    function hasFiles(event) {
      return Array.from(event.dataTransfer?.types || []).includes('Files');
    }
    function over(event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    }
    function leave(event) {
      if (!event.relatedTarget) setDragging(false);
    }
    function drop(event) {
      setDragging(false);
      const transfer = event.dataTransfer;
      if (!transfer || (!hasFiles(event) && !transfer.files.length)) return;
      event.preventDefault();
      event.stopPropagation();
      const files = Array.from(transfer.files);
      if (!files.length) {
        for (const item of Array.from(transfer.items || [])) {
          const file = item.kind === 'file' && item.getAsFile();
          if (file) files.push(file);
        }
      }
      chooseResumes(files);
    }
    const listeners = { dragenter: over, dragover: over, dragleave: leave, drop, dragend: leave };
    for (const [type, fn] of Object.entries(listeners)) window.addEventListener(type, fn, true);
    return () => {
      for (const [type, fn] of Object.entries(listeners)) window.removeEventListener(type, fn, true);
    };
  });

  function closeCandidate() {
    setDropNotice('');
    setBatch(null);
    uploadSequence.current++;
    setReading(false);
    setPreviewMessage('');
    setShowAddModal(false);
    setAddForm(emptyCandidate);
  }

  async function previewResume(file) {
    const sequence = ++uploadSequence.current;
    setAddError('');
    setPreviewMessage('');
    setReading(false);
    // A replacement must never inherit the previous applicant's details.
    const base = addForm.resumeFile ? { ...emptyCandidate, vendor_name: addForm.vendor_name } : addForm;
    setAddForm({ ...base, resumeFile: null });
    if (!file) return;
    if (!/\.(pdf|docx)$/i.test(file.name) || file.size > 4000000 || !file.size) {
      setAddError('Choose a non-empty PDF or DOCX up to 4 MB.');
      return;
    }
    setAddForm({ ...base, resumeFile: file });
    setReading(true);
    const body = new FormData();
    body.append('resume', file);
    try {
      const profile = await request('/api/superadmin/candidate-pool/preview', {
        method: 'POST', token, body, timeout: 30000,
      });
      if (sequence !== uploadSequence.current) return;
      setAddForm(current => {
        const next = { ...current };
        for (const field of ['name', 'email', 'phone', 'title', 'skills', 'summary']) {
          if (!current[field].trim() && profile[field]) next[field] = profile[field];
        }
        return next;
      });
      setPreviewMessage('Review the extracted details and fill in any missing fields before saving.');
    } catch (err) {
      if (sequence === uploadSequence.current) setAddError(err.message || 'Could not extract details. Enter them manually.');
    } finally {
      if (sequence === uploadSequence.current) setReading(false);
    }
  }

  // Handle manual addition
  const handleAddSubmit = async (e) => {
    e.preventDefault();
    if (reading || addSubmitting) return;
    if (!addForm.name || !addForm.email) {
      setAddError('Name and email are required.');
      return;
    }
    if (addForm.phone && addForm.phone.trim()) {
      const phoneErr = validatePhone(addForm.phone, { required: false });
      if (phoneErr) {
        setAddError(phoneErr);
        return;
      }
    }

    setAddSubmitting(true);
    setAddError('');
    try {
      const formData = new FormData();
      formData.append('name', addForm.name);
      formData.append('email', addForm.email);
      formData.append('phone', addForm.phone);
      formData.append('title', addForm.title);
      formData.append('vendor_name', addForm.vendor_name);
      formData.append('skills', addForm.skills);
      formData.append('summary', addForm.summary);
      if (addForm.resumeFile) {
        formData.append('resume', addForm.resumeFile);
      }

      const res = await request('/api/superadmin/candidate-pool', {
        method: 'POST',
        token,
        body: formData,
        timeout: 90000,
      });
      if (!res?.candidate_id) throw new Error('The upload completed without a candidate ID. Please refresh the pool before trying again.');
      setSearchTerm('');
      setSelectedSource('all');
      setSelectedVendor('all');
      setSelectedSkill('all');
      await fetchPoolData(true).catch(() => {});
      setSuccess('Candidate successfully added to the pool!');
      closeCandidate();
    } catch (err) {
      setAddError(err.message || 'Failed to add candidate. Please try again.');
    } finally {
      setAddSubmitting(false);
    }
  };

  // Export CSV
  const handleExportCSV = () => {
    if (!filteredCandidates.length) return;
    const headers = ['Candidate ID', 'Name', 'Email', 'Phone', 'Title', 'Source', 'Vendor', 'Skills', 'Applied Jobs Count', 'Date Added'];
    const rows = filteredCandidates.map((c) => [
      c.id,
      `"${(c.candidate_name || '').replace(/"/g, '""')}"`,
      c.candidate_email || '',
      c.candidate_phone || '',
      `"${(c.candidate_title || '').replace(/"/g, '""')}"`,
      c.source_type,
      `"${(c.vendor_name || '').replace(/"/g, '""')}"`,
      `"${getSkillsArray(c.skills).join(', ').replace(/"/g, '""')}"`,
      (c.applications || []).length,
      c.created_at || '',
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `termjobs_candidate_pool_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Extract all distinct skills across pool for skill filter dropdown
  const allSkills = useMemo(() => {
    const set = new Set();
    candidates.forEach((c) => {
      getSkillsArray(c.skills).forEach((s) => {
        if (s) set.add(s);
      });
    });
    return Array.from(set).sort();
  }, [candidates]);

  // Client-side filtering
  const filteredCandidates = useMemo(() => {
    return candidates.filter((c) => {
      // Source filter
      if (selectedSource === 'portal' && !c.is_direct_applicant) return false;
      if (selectedSource === 'vendor' && c.is_direct_applicant) return false;

      // Vendor filter
      if (selectedVendor !== 'all' && c.vendor_name?.toLowerCase() !== selectedVendor.toLowerCase()) {
        return false;
      }

      // Skill filter
      if (selectedSkill !== 'all') {
        const skillsList = getSkillsArray(c.skills);
        const hasSkill = skillsList.some(
          (sk) => sk.toLowerCase() === selectedSkill.toLowerCase()
        );
        if (!hasSkill) return false;
      }

      // Search term
      if (searchTerm.trim()) {
        const query = searchTerm.toLowerCase();
        const text = [
          c.candidate_name,
          c.candidate_email,
          c.candidate_phone,
          c.candidate_title,
          c.vendor_name,
          getSkillsArray(c.skills).join(' '),
          c.summary,
          ...(c.applications || []).map((a) => `${a.requisition_title} ${a.company_name}`),
        ]
          .join(' ')
          .toLowerCase();

        return query.split(/\s+/).every((term) => text.includes(term));
      }

      return true;
    });
  }, [candidates, selectedSource, selectedVendor, selectedSkill, searchTerm]);

  return (
    <div className="admin-page text-left" style={{ fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif" }}>
      <AdminPageHeader title="Candidate pool" section="Hiring" description="Drop 50+ resumes anywhere on this page or choose files. PDF or DOCX, up to 4 MB each.">
        {/* Top Right Actions: Notification Bell, Refresh, Export CSV, + Add Candidate & Sign out */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 flex-wrap">
          <NotificationBell />
          <input ref={picker} type="file" multiple accept=".pdf,.docx" className="hidden"
            aria-label="Choose resumes for bulk upload"
            onChange={e => { if (e.target.files.length) chooseResumes(Array.from(e.target.files)); e.target.value = ''; }} />
          <button type="button" onClick={() => picker.current.click()}
            className="rounded-xl bg-teal-800 hover:bg-teal-900 px-4 py-2 text-xs font-bold text-white">
            Upload resumes
          </button>

          <button
            type="button"
            onClick={() => fetchPoolData(true).catch(() => {})}
            title="Refresh candidate roster"
            className="p-2 rounded-xl border border-white/80 bg-white/70 hover:bg-white text-gray-700 shadow-2xs transition-all cursor-pointer flex items-center gap-1.5 active:scale-95"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            aria-label="Export candidates as CSV"
            className="px-3 py-1.5 rounded-xl border border-white/80 bg-white/70 hover:bg-white text-gray-800 text-xs font-bold shadow-2xs transition-all cursor-pointer flex items-center gap-1.5 active:scale-95"
          >
            <Download size={13} />
            <span className="hidden sm:inline">Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() => { setAddError(''); setShowAddModal(true); }}
            className="px-3 py-1.5 rounded-xl bg-gray-900 hover:bg-black text-white text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer active:scale-95"
          >
            <Plus size={14} />
            <span>+ Add Candidate</span>
          </button>

          <button
            onClick={logout}
            type="button"
            title="Sign out"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200/80 bg-rose-50/80 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-all shadow-2xs cursor-pointer active:scale-95"
          >
            <LogOut size={13} />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </AdminPageHeader>

      <section aria-label="Candidate pool metrics" className="admin-metrics" aria-busy={loading}>
        <AdminMetric label="Total candidates" value={loading ? null : stats.total} icon={Users} detail="All registered talent" />
        <AdminMetric label="Portal applicants" value={loading ? null : stats.portal_applicants} icon={UserCheck} detail="Applied directly" />
        <AdminMetric label="Vendor candidates" value={loading ? null : stats.vendor_candidates} icon={Building2} detail="Submitted by partners" />
        <AdminMetric label="Resumes available" value={loading ? null : stats.resumes_count} icon={FileText} detail={`${stats.contributing_vendors || 0} contributing vendors`} />
      </section>

      {error && (
        <div role="alert" className="p-3.5 bg-red-50/90 border border-red-200 rounded-xl text-xs text-red-700 font-medium flex items-center gap-2">
          <AlertCircle size={15} />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div role="status" className="p-3 bg-emerald-50/90 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-semibold flex items-center gap-2 shadow-2xs">
          <CheckCircle2 size={15} />
          <span>{success}</span>
        </div>
      )}

      {/* Control Bar: Search & Filter Controls */}
      <div className="admin-pool-toolbar">
        {/* Search Bar */}
        <div className="relative flex-1 min-w-0">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            aria-label="Search candidates"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search candidates by name, email, phone, skill, role, vendor..."
            className="w-full pl-9 pr-8 py-2 bg-white/80 border border-gray-200/80 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:outline-none focus:bg-white focus:border-black transition-all shadow-3xs"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm('')}
              aria-label="Clear candidate search"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Filter Dropdowns */}
        <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
          {/* Source Tabs */}
          <div className="flex items-center p-1 bg-gray-100/80 border border-gray-200/60 rounded-xl text-[11px] font-bold text-gray-600">
            <button
              type="button"
              aria-pressed={selectedSource === 'all'}
              onClick={() => setSelectedSource('all')}
              className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                selectedSource === 'all' ? 'bg-white text-black shadow-xs font-extrabold' : 'hover:text-black'
              }`}
            >
              All Sources
            </button>
            <button
              type="button"
              aria-pressed={selectedSource === 'portal'}
              onClick={() => setSelectedSource('portal')}
              className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                selectedSource === 'portal' ? 'bg-white text-emerald-700 shadow-xs font-extrabold' : 'hover:text-black'
              }`}
            >
              Portal Direct
            </button>
            <button
              type="button"
              aria-pressed={selectedSource === 'vendor'}
              onClick={() => setSelectedSource('vendor')}
              className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                selectedSource === 'vendor' ? 'bg-white text-blue-700 shadow-xs font-extrabold' : 'hover:text-black'
              }`}
            >
              Vendors
            </button>
          </div>

          {/* Vendor Dropdown */}
          <select
            aria-label="Filter by vendor"
            value={selectedVendor}
            onChange={(e) => setSelectedVendor(e.target.value)}
            className="px-3 py-2 bg-white/80 border border-gray-200/80 rounded-xl text-xs font-medium text-gray-800 focus:outline-none focus:bg-white focus:border-black cursor-pointer shadow-3xs"
          >
            <option value="all">All Vendors ({vendorsList.length})</option>
            {vendorsList.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          {/* Skill Filter Dropdown */}
          {allSkills.length > 0 && (
            <select
              aria-label="Filter by skill"
              value={selectedSkill}
              onChange={(e) => setSelectedSkill(e.target.value)}
              className="px-3 py-2 bg-white/80 border border-gray-200/80 rounded-xl text-xs font-medium text-gray-800 focus:outline-none focus:bg-white focus:border-black cursor-pointer max-w-[180px] shadow-3xs"
            >
              <option value="all">All Skills ({allSkills.length})</option>
              {allSkills.map((sk) => (
                <option key={sk} value={sk}>
                  {sk}
                </option>
              ))}
            </select>
          )}

          {(searchTerm || selectedSource !== 'all' || selectedVendor !== 'all' || selectedSkill !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setSelectedSource('all');
                setSelectedVendor('all');
                setSelectedSkill('all');
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-gray-500 hover:text-black hover:bg-gray-100 transition-colors"
            >
              Reset
            </button>
          )}
        </div>
      </div>

        <section ref={applicationsSection} aria-label="Applied requisitions" className="admin-application-review">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold text-gray-900"><Briefcase size={17} /> Application review</h2>
              <p className="mt-1 text-xs text-gray-500">Select a candidate to review resume fit, email an AI interview link, or send an application to the hiring manager.</p>
            </div>
            <select aria-label="Candidate application history" value={applicationsCandidateId} onChange={e => setApplicationsCandidateId(e.target.value)} className="max-w-full rounded-xl border border-gray-300 bg-white p-2.5 text-xs text-gray-800">
              <option value="">Choose a candidate</option>
              {candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.candidate_name} · {candidate.candidate_email || candidate.id}</option>)}
            </select>
          </div>
          {(() => {
            const candidate = candidates.find(item => item.id === applicationsCandidateId);
            if (!candidate) return <p className="mt-4 text-xs text-gray-500">Choose a candidate above or use View applications in their row.</p>;
            const applications = candidate.applications || [];
            return <div className="mt-4">
              <h3 className="mb-3 text-xs font-semibold text-gray-800">{candidate.candidate_name} · {applications.length} application{applications.length === 1 ? '' : 's'}</h3>
              {!applications.length ? <p className="rounded-xl border border-gray-200 bg-white p-4 text-xs text-gray-500">This candidate is in the talent pool and has not applied to a requisition yet.</p> :
                <div className="grid gap-3 lg:grid-cols-2">{applications.map(application => <article key={application.submission_id || application.requisition_id} className="rounded-xl border border-gray-200 bg-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div><p className="font-mono text-[11px] text-gray-500" title={application.requisition_id}>{application.requisition_id ? `REQ-${application.requisition_id.slice(0, 6).toUpperCase()}` : 'Requisition ID unavailable'}</p><h4 className="mt-1 text-sm font-semibold text-gray-900">{application.requisition_title}</h4><p className="mt-1 text-xs text-gray-500">{application.company_name}</p></div>
                    <span className="rounded-full border border-blue-100 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700">{application.status || 'Submitted'}</span>
                  </div>
                  <p className="mt-3 text-xs text-gray-500">Applied: {application.applied_at && !Number.isNaN(Date.parse(application.applied_at)) ? new Date(application.applied_at).toLocaleDateString() : 'Date unavailable'}</p>
                  <p className="mt-2 text-xs font-semibold text-emerald-800">{applicationFitLabel(application)}</p>
                  {renderApplicationActions(application)}
                </article>)}</div>}
            </div>;
          })()}
        </section>

      {/* Main Candidate Talent Table Container */}
      <div className="admin-candidate-list">
        <div className="p-4 border-b border-gray-100/90 flex items-center justify-between bg-white/40">
          <div className="text-sm font-semibold text-gray-900" role="status" aria-live="polite">
            Showing <span className="font-extrabold text-black">{filteredCandidates.length}</span> candidates
          </div>
          <div className="text-[11px] text-gray-500 font-medium hidden sm:block">
            Use View applications to invite or shortlist a candidate
          </div>
        </div>



        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center gap-3 text-gray-400">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-black"></div>
            <div className="text-xs font-medium">Loading candidate talent pool...</div>
          </div>
        ) : filteredCandidates.length === 0 ? (
          <div className="py-16 text-center text-gray-500 space-y-2">
            <Users size={36} className="mx-auto text-gray-300 stroke-[1.5]" />
            <div className="text-sm font-bold text-gray-800">No candidates found</div>
            <p className="text-xs text-gray-400 max-w-sm mx-auto">
              {searchTerm || selectedSource !== 'all' || selectedVendor !== 'all'
                ? 'Try broadening your search or resetting the active filters.'
                : 'No candidates registered or submitted yet.'}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50/60 text-gray-400 uppercase text-[10px] font-extrabold tracking-wider">
                    <th className="py-3 px-4">Candidate Profile</th>
                    <th className="py-3 px-4">Channel / Vendor</th>
                    <th className="py-3 px-4">Applied Requisitions</th>
                    <th className="py-3 px-4">Core Competencies</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-gray-700">
                  {filteredCandidates.map((cand) => {
                    const apps = cand.applications || [];



                    return (
                      <tr key={cand.id} className="hover:bg-white/80 transition-colors group">
                        {/* Candidate Column */}
                        <td className="py-3.5 px-4 min-w-[220px]">
                          <div className="flex items-center gap-3">
                            <div className="w-9 h-9 rounded-xl bg-gray-900 text-white font-extrabold text-xs flex items-center justify-center shrink-0 shadow-2xs">
                              {(cand.candidate_name || 'C').charAt(0).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <div className="font-extrabold text-gray-900 hover:text-black cursor-pointer flex items-center gap-1.5">
                                <span onClick={() => setInspectCandidate(cand)}>{cand.candidate_name}</span>
                              </div>
                              <div className="text-[11px] text-gray-500 font-medium truncate mt-0.5">
                                {cand.candidate_title || 'Candidate'}
                              </div>
                              <div className="text-[11px] text-gray-400 flex items-center gap-2 mt-1">
                                {cand.candidate_email && (
                                  <a
                                    href={`mailto:${cand.candidate_email}`}
                                    className="hover:text-gray-700 flex items-center gap-1"
                                    title={cand.candidate_email}
                                  >
                                    <Mail size={11} />
                                    <span className="truncate max-w-[140px]">{cand.candidate_email}</span>
                                  </a>
                                )}
                                {cand.candidate_phone && (
                                  <span className="flex items-center gap-0.5 text-gray-400" title={cand.candidate_phone}>
                                    <Phone size={10} />
                                    <span className="truncate">{cand.candidate_phone}</span>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Channel / Vendor Column */}
                        <td className="py-3.5 px-4 min-w-[170px]">
                          <div>
                            {cand.is_direct_applicant ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <UserCheck size={11} />
                                Portal Direct
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                                <Layers size={11} />
                                Vendor Partner
                              </span>
                            )}
                            <div className="text-[11px] font-semibold text-gray-800 mt-1.5 flex items-center gap-1">
                              <Building2 size={12} className="text-gray-400 shrink-0" />
                              <span className="truncate">{cand.vendor_name}</span>
                            </div>
                            {cand.created_at && (
                              <div className="text-[10px] text-gray-400 mt-0.5">
                                Added {new Date(cand.created_at).toLocaleDateString()}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Applications Column */}
                        <td className="py-3.5 px-4 min-w-[220px]">
                          <button type="button" onClick={() => viewApplications(cand)} className="mb-2 flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-100"><Briefcase size={13} /> View applications ({apps.length})</button>
                          {apps.length === 0 ? (
                            <div className="text-gray-400 text-[11px] italic">
                              General Talent Pool (No active requisition)
                            </div>
                          ) : (
                            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
  {apps.map((app) => (
    <div key={`${app.requisition_id}:${app.submission_id}`} className="rounded-lg border border-gray-200 bg-gray-50 p-2.5">
      <div className="font-bold text-gray-900 text-xs whitespace-normal">{app.requisition_title}</div>
      <div className="text-[10px] text-gray-500 mt-1">{app.company_name}</div>
      <div className="text-[10px] text-gray-500 break-all mt-1">Requisition: {app.requisition_id || 'Unavailable'}</div>
      <div className="text-[11px] font-bold text-emerald-800 mt-1">{applicationFitLabel(app)}</div>
      <div className="mt-1 text-[11px] text-gray-500">AI interview: {app.ai_interview_status || 'Not invited'}</div>
    </div>
  ))}
</div>
                          )}
                        </td>

                        {/* Skills Column */}
                        <td className="py-3.5 px-4 min-w-[200px]">
                          <div className="flex flex-wrap gap-1 max-w-[240px]">
                            {getSkillsArray(cand.skills).slice(0, 3).map((sk, idx) => (
                              <span
                                key={idx}
                                className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-700 text-[10.5px] font-medium border border-gray-200/60"
                              >
                                {sk}
                              </span>
                            ))}
                            {getSkillsArray(cand.skills).length > 3 && (
                              <span className="px-1.5 py-0.5 rounded-md bg-gray-50 text-gray-400 text-[10px] font-bold">
                                +{getSkillsArray(cand.skills).length - 3}
                              </span>
                            )}
                            {getSkillsArray(cand.skills).length === 0 && (
                              <span className="text-gray-400 text-[11px] italic">General Profile</span>
                            )}
                          </div>
                        </td>

                        {/* Actions Column */}
                        <td className="py-3.5 px-4 text-right min-w-[160px]">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleViewResume(cand)}
                              disabled={!cand.has_resume}
                              className="px-2.5 py-1.5 rounded-lg bg-black hover:bg-gray-800 text-white text-[11px] font-bold shadow-2xs transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              title={cand.has_resume ? 'View resume' : 'No uploaded resume'}
                            >
                              <FileText size={12} />
                              Resume
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDownloadResume(cand)}
                              disabled={!cand.has_resume}
                              className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-100 text-gray-700 text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              title={cand.has_resume ? 'Download resume' : 'No uploaded resume'}
                            >
                              <Download size={13} />
                            </button>

                            <button
                              type="button"
                              onClick={() => setInspectCandidate(cand)}
                              className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-100 text-gray-700 text-xs transition-colors cursor-pointer"
                              title="Candidate Profile Inspector"
                            >
                              <Eye size={13} />
                            </button>

                            <button
                              type="button"
                              onClick={() => setDeleteCandidateTarget(cand)}
                              className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-xs transition-colors cursor-pointer"
                              title="Remove Candidate"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Candidate Cards Alternative */}
            <div className="block md:hidden divide-y divide-gray-100/90">
              {filteredCandidates.map((cand) => {
                const apps = cand.applications || [];

                const skills = getSkillsArray(cand.skills);

                return (
                  <div key={cand.id} className="p-3.5 space-y-2.5 hover:bg-white/90 transition">
                    {/* Top Row: Avatar, Name, Title, Channel Pill */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-gray-900 text-white font-extrabold text-xs flex items-center justify-center shrink-0 shadow-2xs">
                          {(cand.candidate_name || 'C').charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div
                            onClick={() => setInspectCandidate(cand)}
                            className="font-black text-gray-950 text-sm truncate cursor-pointer hover:text-black"
                          >
                            {cand.candidate_name}
                          </div>
                          <div className="text-[11px] text-gray-500 font-medium truncate">
                            {cand.candidate_title || 'Candidate'}
                          </div>
                        </div>
                      </div>

                      {cand.is_direct_applicant ? (
                        <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <UserCheck size={10} />
                          Portal
                        </span>
                      ) : (
                        <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                          <Layers size={10} />
                          Vendor
                        </span>
                      )}
                    </div>

                    {/* Metadata: Vendor, Email, Phone */}
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500">
                      {cand.vendor_name && (
                        <span className="inline-flex items-center gap-1 font-semibold text-gray-700 bg-gray-100/80 px-2 py-0.5 rounded-md">
                          <Building2 size={11} className="text-gray-400" />
                          <span className="truncate max-w-[150px]">{cand.vendor_name}</span>
                        </span>
                      )}
                      {cand.candidate_email && (
                        <span className="truncate max-w-[170px] text-gray-400">
                          ✉ {cand.candidate_email}
                        </span>
                      )}
                      {cand.candidate_phone && (
                        <span className="text-gray-400">
                          📞 {cand.candidate_phone}
                        </span>
                      )}
                    </div>

                    <button type="button" onClick={() => viewApplications(cand)} className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800"><Briefcase size={13} /> View applications ({apps.length})</button>
                    {/* Applications / Target Role */}
                    {apps.length > 0 && (<div className="space-y-2 max-h-56 overflow-y-auto pr-1">
  {apps.map((app) => (
    <div key={`${app.requisition_id}:${app.submission_id}`} className="rounded-lg border border-gray-200 bg-gray-50 p-2.5">
      <div className="font-bold text-gray-900 text-xs whitespace-normal">{app.requisition_title}</div>
      <div className="text-[10px] text-gray-500 mt-1">{app.company_name}</div>
      <div className="text-[10px] text-gray-500 break-all mt-1">Requisition: {app.requisition_id || 'Unavailable'}</div>
      <div className="text-[11px] font-bold text-emerald-800 mt-1">{applicationFitLabel(app)}</div>
      <div className="mt-1 text-[11px] text-gray-500">AI interview: {app.ai_interview_status || 'Not invited'}</div>
    </div>
  ))}
</div>)}

                    {/* Skills tags */}
                    {skills.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {skills.slice(0, 3).map((sk, idx) => (
                          <span key={idx} className="px-2 py-0.5 rounded-md bg-white border border-gray-200/80 text-gray-700 text-[10px] font-medium shadow-3xs">
                            {sk}
                          </span>
                        ))}
                        {skills.length > 3 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-gray-100 text-gray-500 text-[10px] font-semibold">
                            +{skills.length - 3}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Action buttons strip on mobile */}
                    <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-gray-100 text-xs">
                      <button
                        type="button"
                        onClick={() => handleViewResume(cand)}
                        disabled={!cand.has_resume}
                        className="flex-1 py-1.5 px-2.5 rounded-xl bg-gray-900 hover:bg-black text-white text-[11px] font-bold shadow-2xs transition-all flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 active:scale-95"
                      >
                        <FileText size={12} />
                        <span>View Resume</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownloadResume(cand)}
                        disabled={!cand.has_resume}
                        className="p-1.5 rounded-xl border border-gray-200/80 hover:bg-gray-100 text-gray-700 transition cursor-pointer disabled:opacity-40 active:scale-95"
                        title="Download resume"
                      >
                        <Download size={13} />
                      </button>

                      <button
                        type="button"
                        onClick={() => setInspectCandidate(cand)}
                        className="p-1.5 rounded-xl border border-gray-200/80 hover:bg-gray-100 text-gray-700 transition cursor-pointer active:scale-95"
                        title="Inspect candidate"
                      >
                        <Eye size={13} />
                      </button>

                      <button
                        type="button"
                        onClick={() => setDeleteCandidateTarget(cand)}
                        className="p-1.5 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 transition cursor-pointer active:scale-95"
                        title="Delete"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Resume PDF Viewer Modal */}
      {selectedCandidateForModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl w-full max-w-4xl h-[90vh] flex flex-col shadow-2xl overflow-hidden border border-gray-200">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between bg-white shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-black text-white font-extrabold flex items-center justify-center">
                  <FileText size={18} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-extrabold text-gray-900">
                      {selectedCandidateForModal.candidate_name}&apos;s Resume
                    </h2>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Verified
                    </span>
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5 flex items-center gap-2">
                    <span>{selectedCandidateForModal.candidate_title || 'Candidate'}</span>
                    <span>•</span>
                    <span>{selectedCandidateForModal.vendor_name}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadResume(selectedCandidateForModal)}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-800 text-xs font-bold shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Download size={13} />
                  Download
                </button>
                {pdfBlobUrl && (
                  <a
                    href={pdfBlobUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-800 text-xs font-bold shadow-2xs transition-colors flex items-center gap-1.5"
                  >
                    <ExternalLink size={13} />
                    New Tab
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedCandidateForModal(null)}
                  className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 hover:text-black transition-colors cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Modal Body: PDF Viewer */}
            <div className="flex-1 min-h-0 bg-gray-100 relative">
              {pdfLoading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/90 z-10">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-black"></div>
                  <div className="text-xs font-bold text-gray-700">Loading resume PDF...</div>
                </div>
              )}

              {pdfError ? (
                <div className="p-8 text-center text-red-600 space-y-2">
                  <AlertCircle size={32} className="mx-auto" />
                  <div className="font-bold text-sm">Failed to display resume preview</div>
                  <div className="text-xs text-gray-500">{pdfError}</div>
                  <button
                    type="button"
                    onClick={() => handleDownloadResume(selectedCandidateForModal)}
                    className="mt-3 px-4 py-2 rounded-xl bg-black text-white text-xs font-bold"
                  >
                    Try Direct Download
                  </button>
                </div>
              ) : pdfBlobUrl ? (
                <iframe
                  src={`${pdfBlobUrl}#toolbar=1&navpanes=0`}
                  title="Candidate Resume"
                  className="w-full h-full border-0"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Candidate Inspector Slide-Over / Modal */}
      {inspectCandidate && (
        <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/50 backdrop-blur-2xs animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-xl h-full shadow-2xl border-l border-gray-200 flex flex-col overflow-hidden animate-in slide-in-from-right duration-300">
            {/* Inspector Header */}
            <div className="p-6 border-b border-gray-200 flex items-start justify-between bg-gray-50/50">
              <div className="flex items-start gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-black text-white font-extrabold text-base flex items-center justify-center shrink-0 shadow-xs">
                  {(inspectCandidate.candidate_name || 'C').charAt(0).toUpperCase()}
                </div>
                <div>
                  <h2 className="text-lg font-extrabold text-gray-900 tracking-tight">
                    {inspectCandidate.candidate_name}
                  </h2>
                  <div className="text-xs font-medium text-gray-600 mt-0.5">
                    {inspectCandidate.candidate_title || 'Candidate'}
                  </div>
                  <div className="flex items-center gap-2 mt-2">
                    {inspectCandidate.is_direct_applicant ? (
                      <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Portal Direct Applicant
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                        {inspectCandidate.vendor_name}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setInspectCandidate(null)}
                className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-500 hover:text-black transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Inspector Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Contact Information Bar */}
              <div className="p-4 bg-gray-50 border border-gray-200/80 rounded-xl space-y-2 text-xs">
                <div className="text-[10px] font-extrabold text-gray-400 uppercase tracking-wider mb-1">
                  CONTACT DETAILS
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-gray-500">Email:</span>
                  <a
                    href={`mailto:${inspectCandidate.candidate_email}`}
                    className="font-bold text-gray-900 hover:underline flex items-center gap-1"
                  >
                    <Mail size={12} />
                    {inspectCandidate.candidate_email || 'Not provided'}
                  </a>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-gray-500">Phone:</span>
                  <span className="font-bold text-gray-900 flex items-center gap-1">
                    <Phone size={12} />
                    {inspectCandidate.candidate_phone || 'Not provided'}
                  </span>
                </div>
                {inspectCandidate.details?.linkedin_url && (
                  <div className="flex items-center justify-between">
                    <span className="text-gray-500">LinkedIn:</span>
                    <a
                      href={inspectCandidate.details.linkedin_url}
                      target="_blank"
                      rel="noreferrer"
                      className="font-bold text-blue-600 hover:underline flex items-center gap-1"
                    >
                      <Globe size={12} />
                      Profile Link
                    </a>
                  </div>
                )}
                {inspectCandidate.details?.github_url && (
                  <div className="flex items-center justify-between">
                    <span className="text-gray-500">GitHub:</span>
                    <a
                      href={inspectCandidate.details.github_url}
                      target="_blank"
                      rel="noreferrer"
                      className="font-bold text-gray-900 hover:underline flex items-center gap-1"
                    >
                      <Globe size={12} />
                      Code Repository
                    </a>
                  </div>
                )}
              </div>

              {/* Summary / Cover Note */}
              {inspectCandidate.summary && (
                <div>
                  <div className="text-[10px] font-extrabold text-gray-400 uppercase tracking-wider mb-2">
                    CANDIDATE SUMMARY & NOTE
                  </div>
                  <div className="p-4 bg-white border border-gray-200 rounded-xl text-xs text-gray-700 leading-relaxed">
                    {inspectCandidate.summary}
                  </div>
                </div>
              )}

              {/* Skills Cloud */}
              <div>
                <div className="text-[10px] font-extrabold text-gray-400 uppercase tracking-wider mb-2">
                  TECHNICAL SKILLS & COMPETENCIES
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {getSkillsArray(inspectCandidate.skills).map((sk, idx) => (
                    <span
                      key={idx}
                      className="px-3 py-1 rounded-lg bg-gray-100 text-gray-800 text-xs font-semibold border border-gray-200"
                    >
                      {sk}
                    </span>
                  ))}
                  {getSkillsArray(inspectCandidate.skills).length === 0 && (
                    <div className="text-xs text-gray-400 italic">No explicit skills listed.</div>
                  )}
                </div>
              </div>

              {/* Applied Requisitions History */}
              <div>
                <div className="text-[10px] font-extrabold text-gray-400 uppercase tracking-wider mb-2">
                  APPLIED REQUISITIONS ({inspectCandidate.applications?.length || 0})
                </div>
                {(inspectCandidate.applications || []).length === 0 ? (
                  <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-500 italic">
                    Registered directly into general pool. Has not applied to a specific requisition.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {inspectCandidate.applications.map((app, idx) => (
                      <div
                        key={idx}
                        className="p-3.5 bg-white border border-gray-200 rounded-xl flex items-center justify-between gap-3 shadow-2xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-xs text-gray-900 truncate">
                            {app.requisition_title}
                          </div>
                          <div className="text-[11px] text-gray-500 mt-0.5 flex items-center gap-1.5">
                            <span>{app.company_name}</span>
                            <span>•</span>
                            <span className="text-gray-400">
                              {app.applied_at ? new Date(app.applied_at).toLocaleDateString() : 'Active'}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {app.match_score != null && (
                            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-extrabold bg-gray-100 text-gray-800">
                              {applicationFitLabel(app)}
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                            {app.status || 'Submitted'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Inspector Footer Actions */}
            <div className="p-4 border-t border-gray-200 bg-gray-50 flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setDeleteCandidateTarget(inspectCandidate)}
                className="px-3 py-2 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Trash2 size={13} />
                Delete
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadResume(inspectCandidate)}
                  disabled={!inspectCandidate.has_resume}
                  className="px-3.5 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-100 text-gray-800 text-xs font-bold shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Download size={13} />
                  Download Resume
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleViewResume(inspectCandidate);
                  }}
                  disabled={!inspectCandidate.has_resume}
                  className="px-4 py-2 rounded-xl bg-black hover:bg-gray-900 text-white text-xs font-bold shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <FileText size={13} />
                  View Resume
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {dragging && <div className="fixed inset-0 z-[9999] pointer-events-none flex items-center justify-center bg-slate-950/50">
        <div className="rounded-2xl border-2 border-dashed border-teal-600 bg-white p-10 text-center text-teal-900 shadow-xl">
          <strong className="block text-xl">{batch || addSubmitting ? 'Finish this import first' : 'Drop resumes to review'}</strong>
          PDF or DOCX · 4 MB per file
        </div>
      </div>}
      {/* Add Candidate Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className={`bg-white rounded-2xl w-full ${batch ? "max-w-3xl" : "max-w-lg"} max-h-[92dvh] shadow-2xl border border-gray-200 overflow-hidden flex flex-col`}>
            <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between bg-white">
              <div>
                <h2 className="text-base font-extrabold text-gray-900">{batch ? 'Review resumes' : 'Add Candidate to Pool'}</h2>
                <p className="text-xs text-gray-500 mt-0.5">{batch ? 'Review each profile before saving. Duplicate emails and incomplete profiles are skipped.' : 'Upload one or more resumes, or enter details manually.'}</p>
              </div>
              <button
                type="button"
                disabled={addSubmitting} onClick={closeCandidate}
                className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500"
              >
                <X size={16} />
              </button>
            </div>

            {dropNotice && <p role="alert" className="p-3 text-sm text-amber-900 bg-amber-50">{dropNotice}</p>}
            {batch ? <ResumeBatch files={batch} token={token} candidates={candidates}
              vendor={addForm.vendor_name} close={closeCandidate} saving={addSubmitting} setSaving={setAddSubmitting}
              refresh={() => fetchPoolData(true).catch(() => {})} /> :
            <form onSubmit={handleAddSubmit} className="p-6 space-y-4 text-xs overflow-y-auto">
              <div className="rounded-xl border border-dashed border-teal-300 bg-teal-50 p-4">
                <label className="block font-bold text-teal-900">
                  Drag and drop one or more resumes here · PDF or DOCX up to 4 MB each
                  <input type="file" multiple accept=".pdf,.docx" disabled={addSubmitting}
                    onChange={e => { chooseResumes(e.target.files); e.target.value = ''; }}
                    className="mt-2 block w-full text-transparent file:rounded-lg file:bg-teal-800 file:px-3 file:py-2 file:text-white" />
                </label>
                {addForm.resumeFile && <div className="mt-2 flex justify-between gap-2 text-teal-900">
                  <span className="truncate">{addForm.resumeFile.name}</span>
                  <button type="button" disabled={addSubmitting} onClick={() => previewResume(null)}>Clear profile</button>
                </div>}
                <p role="status" className="mt-1 text-teal-800">{reading ? 'Reading resume…' : previewMessage}</p>
              </div>
              <p className="text-gray-500">Fields marked <span className="font-bold text-red-600">*</span> are required.</p>
              {addError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{addError}</div>}
              <div>
                <label className="block text-gray-700 font-bold mb-1">Candidate Name <span className="text-red-600">*</span></label>
                <input
                  type="text"
                  required
                  value={addForm.name}
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                  placeholder="e.g. Priya Sharma"
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none focus:border-black"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-700 font-bold mb-1">Email <span className="text-red-600">*</span></label>
                  <input
                    type="email"
                    required
                    value={addForm.email}
                    onChange={(e) => setAddForm({ ...addForm, email: e.target.value })}
                    placeholder="priya@example.com"
                    className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none focus:border-black"
                  />
                </div>
                <div>
                  <label className="block text-gray-700 font-bold mb-1">Phone <span className="font-normal text-gray-500">(optional)</span></label>
                  <input
                    type="tel"
                    value={addForm.phone}
                    onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                    placeholder="e.g. 9876543210 or +91 9876543210"
                    className={`w-full px-3.5 py-2.5 bg-gray-50 border ${
                      addForm.phone && validatePhone(addForm.phone, { required: false })
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-gray-200 focus:border-black'
                    } rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none`}
                  />
                  {addForm.phone && validatePhone(addForm.phone, { required: false }) && (
                    <p className="mt-1 text-[11px] text-rose-600 font-medium">
                      {validatePhone(addForm.phone, { required: false })}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-700 font-bold mb-1">Title / Headline <span className="font-normal text-gray-500">(optional)</span></label>
                  <input
                    type="text"
                    value={addForm.title}
                    onChange={(e) => setAddForm({ ...addForm, title: e.target.value })}
                    placeholder="Senior Backend Engineer"
                    className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none focus:border-black"
                  />
                </div>
                <div>
                  <label className="block text-gray-700 font-bold mb-1">Channel / Vendor <span className="font-normal text-gray-500">(optional)</span></label>
                  <input
                    type="text"
                    value={addForm.vendor_name}
                    onChange={(e) => setAddForm({ ...addForm, vendor_name: e.target.value })}
                    placeholder="Direct Applicant or Vendor Name"
                    className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none focus:border-black"
                  />
                </div>
              </div>

              <div>
                <label className="block text-gray-700 font-bold mb-1">Skills (comma-separated) <span className="font-normal text-gray-500">(optional)</span></label>
                <input
                  type="text"
                  value={addForm.skills}
                  onChange={(e) => setAddForm({ ...addForm, skills: e.target.value })}
                  placeholder="Python, React, FastAPI, Docker, PostgreSQL"
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none focus:border-black"
                />
              </div>



              <div>
                <label className="block text-gray-700 font-bold mb-1">Professional Summary <span className="font-normal text-gray-500">(optional)</span></label>
                <textarea
                  rows={2}
                  value={addForm.summary}
                  onChange={(e) => setAddForm({ ...addForm, summary: e.target.value })}
                  placeholder="Brief overview of the candidate's background and achievements..."
                  className="w-full px-3.5 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-900 placeholder:text-gray-400 focus:bg-white focus:outline-none focus:border-black"
                />
              </div>

              <div className="pt-3 border-t border-gray-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={addSubmitting} onClick={closeCandidate}
                  className="px-4 py-2.5 rounded-xl border border-gray-200 text-gray-700 font-bold hover:bg-gray-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addSubmitting || reading}
                  className="px-5 py-2.5 rounded-xl bg-black hover:bg-gray-900 text-white font-bold shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {addSubmitting ? 'Adding...' : 'Add to Pool'}
                </button>
              </div>
            </form>}
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteCandidateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/60 backdrop-blur-2xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl w-full max-w-sm p-6 shadow-2xl border border-gray-200 space-y-4">
            <div className="w-10 h-10 rounded-full bg-red-50 border border-red-200 text-red-600 flex items-center justify-center">
              <Trash2 size={18} />
            </div>
            <div>
              <h3 className="font-extrabold text-sm text-gray-900">Remove Candidate</h3>
              <p className="text-xs text-gray-500 mt-1">
                Are you sure you want to remove{' '}
                <span className="font-bold text-gray-900">{deleteCandidateTarget.candidate_name}</span> from the platform candidate pool?
              </p>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteCandidateTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteCandidate}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-2xs"
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
