import { useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { request } from '../../api/client';
import { todayForDeadline, deadlineError, startDateError } from '../../utils/submissionDeadline';
import { useAuth } from '../../context/AuthContext';
import {
  ArrowLeft,
  Sparkles,
  HelpCircle,
  AlertCircle,
  CheckCircle2,
  Plus,
  X,
  FileText,
  Clock,
  Briefcase,
  DollarSign,
  MapPin,
  ShieldCheck,
  Calendar,
  Layers,
  ChevronRight,
  ChevronDown,
  ClipboardCheck,
  Info,
  Check,
  BookOpen
} from 'lucide-react';

const TABS = [
  { id: 'role', label: 'Role', icon: Briefcase },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'engagement', label: 'Engagement', icon: Clock },
  { id: 'commercials', label: 'Commercials', icon: DollarSign },
  { id: 'work_setup', label: 'Work setup', icon: MapPin },
  { id: 'compliance', label: 'Compliance', icon: ShieldCheck },
  { id: 'process', label: 'Process', icon: Calendar },
];

const ENGAGEMENT_TYPES = ['Contract', 'Contract-to-Hire', 'Full-time'];
const WORK_MODES = ['Remote', 'Hybrid', 'Onsite'];
const EQUIPMENT_OPTIONS = ['Company-provided', 'Vendor-provided', 'BYOD'];
const CONTRACT_OPTIONS = ['Consultancy agreement', 'NDA-only', 'MSA-linked', 'Permanent offer'];
const SENIORITY_OPTIONS = ['Junior', 'Mid', 'Senior', 'Lead', 'Principal'];
const PRIORITY_OPTIONS = ['High', 'Normal', 'Low'];
const BOOL_OPTIONS = ['Yes', 'No'];

const TIMEZONE_OPTIONS = [
  { label: 'IST (UTC+05:30) - India Standard Time', value: 'IST', tz: 'IST (UTC+05:30)' },
  { label: 'EST (UTC-05:00) - Eastern Standard Time', value: 'EST', tz: 'EST (UTC-05:00)' },
  { label: 'PST (UTC-08:00) - Pacific Standard Time', value: 'PST', tz: 'PST (UTC-08:00)' },
  { label: 'CST (UTC-06:00) - Central Standard Time', value: 'CST', tz: 'CST (UTC-06:00)' },
  { label: 'GMT/BST (UTC+00:00/+01:00) - London', value: 'GMT', tz: 'GMT (UTC+00:00)' },
  { label: 'CET (UTC+01:00) - Central Europe', value: 'CET', tz: 'CET (UTC+01:00)' },
  { label: 'SGT (UTC+08:00) - Singapore / HK', value: 'SGT', tz: 'SGT (UTC+08:00)' },
  { label: 'AEST (UTC+10:00) - Sydney, Australia', value: 'AEST', tz: 'AEST (UTC+10:00)' },
  { label: 'UTC (Universal Coordinated Time)', value: 'UTC', tz: 'UTC' },
];

const SHIFT_PRESETS = [
  { label: 'Standard Day (9:30 AM – 6:30 PM)', start: '09:30', end: '18:30' },
  { label: 'Morning Shift (9:00 AM – 5:00 PM)', start: '09:00', end: '17:00' },
  { label: 'Early Shift (8:00 AM – 4:00 PM)', start: '08:00', end: '16:00' },
  { label: 'Mid / Afternoon Shift (1:00 PM – 9:00 PM)', start: '13:00', end: '21:00' },
  { label: 'US Overlay / Night (6:30 PM – 3:30 AM)', start: '18:30', end: '03:30' },
  { label: 'Flexible / Core Overlap', start: '', end: '' },
];

function format24to12(timeStr) {
  if (!timeStr) return '';
  const [hStr, mStr] = timeStr.split(':');
  let h = parseInt(hStr, 10);
  const m = mStr || '00';
  if (isNaN(h)) return '';
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  h = h ? h : 12;
  return `${h}:${m.padStart(2, '0')} ${ampm}`;
}

function parseShiftComponents(shiftString, fallbackTimezone = 'IST') {
  const str = String(shiftString || '').trim();
  let startTime = '09:30';
  let endTime = '18:30';
  let tz = fallbackTimezone || 'IST';

  // Check if string contains known timezone
  for (const opt of TIMEZONE_OPTIONS) {
    if (str.includes(opt.value) || str.includes(opt.tz)) {
      tz = opt.value;
      break;
    }
  }

  // Regex to extract times e.g. 9:30 AM – 6:30 PM or 09:30 - 18:30
  const match12 = str.match(/(\d{1,2}):?(\d{2})?\s*(am|pm)?\s*(?:–|-|to)\s*(\d{1,2}):?(\d{2})?\s*(am|pm)?/i);
  if (match12) {
    const parseHour = (h, m, ampm) => {
      let hr = parseInt(h, 10);
      const min = m || '00';
      if (ampm) {
        const isPM = ampm.toLowerCase() === 'pm';
        if (isPM && hr < 12) hr += 12;
        if (!isPM && hr === 12) hr = 0;
      }
      return `${String(hr).padStart(2, '0')}:${min.padStart(2, '0')}`;
    };
    startTime = parseHour(match12[1], match12[2], match12[3]);
    endTime = parseHour(match12[4], match12[5], match12[6] || match12[3]);
  }

  return { startTime, endTime, tz };
}

const toISODate = (d) => {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const addDuration = (duration, startDate) => {
  const m = String(duration || '').match(/(\d+)\s*(day|week|month|year)s?/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const unit = m[2].toLowerCase();
  const base = startDate ? new Date(startDate) : new Date();
  if (isNaN(base.getTime())) return null;
  const d = new Date(base);
  if (unit === 'day') d.setDate(d.getDate() + n);
  else if (unit === 'week') d.setDate(d.getDate() + n * 7);
  else if (unit === 'month') d.setMonth(d.getMonth() + n);
  else if (unit === 'year') d.setFullYear(d.getFullYear() + n);
  return toISODate(d);
};

export const computeDurationFromDates = (startDate, endDate) => {
  if (!startDate || !endDate) return '';
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return '';

  const diffMs = end.getTime() - start.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return '';

  // Approximate months
  const totalMonths = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) + (end.getDate() - start.getDate()) / 30;
  const roundedMonths = Math.round(totalMonths);

  if (diffDays < 14) {
    return `${diffDays} ${diffDays === 1 ? 'day' : 'days'}`;
  }
  if (diffDays < 30) {
    const weeks = Math.round(diffDays / 7);
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  }
  if (roundedMonths >= 12 && roundedMonths % 12 === 0) {
    const years = roundedMonths / 12;
    return `${years} ${years === 1 ? 'year' : 'years'}`;
  }
  if (roundedMonths >= 1) {
    return `${roundedMonths} ${roundedMonths === 1 ? 'month' : 'months'}`;
  }
  return `${diffDays} days`;
};

const WORKFLOW_STEPS = [
  { id: 'Draft', label: 'Role Parameters', num: '1', active: true },
  { id: 'PendingApproval', label: 'Review & Approval', num: '2' },
  { id: 'Published', label: 'Live Distribution', num: '3' },
];

export default function NewRequisition() {
  const { user, token } = useAuth();
  const navigate = useNavigate();
  const templateSelectRef = useRef(null);

  const [activeTab, setActiveTab] = useState('role');
  const [roleTitle, setRoleTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [rawJd, setRawJd] = useState('');
  const [templates, setTemplates] = useState([]);
  const [companyProfiles, setCompanyProfiles] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Skill input tags
  const [skillInput, setSkillInput] = useState('');
  const [niceSkillInput, setNiceSkillInput] = useState('');
  const [certInput, setCertInput] = useState('');

  // 6-Section Requisition Prefill State (Clean empty state)
  const [prefill, setPrefill] = useState({
    // 1. Role
    job_family: '',
    seniority: '',
    experience_band: '',
    headcount: 1,
    vendor_candidate_limit: 1,
    must_have_skills: [],
    nice_to_have_skills: [],
    certifications: [],
    // 2. Engagement
    engagement_type: '',
    duration: '',
    start_date: '',
    ends_on: '',
    extension_likely: '',
    // 3. Commercials
    rate_basis: '',
    ceiling_internal: '',
    vendor_floor: '',
    vendor_cap: '',
    budget_cap_currency: 'INR',
    // 4. Work Setup
    work_mode: '',
    primary_location: '',
    timezone: '',
    shift_hours: '',
    equipment_provided: '',
    // 5. Compliance
    bgv_required: '',
    drug_test_required: '',
    nda_required: '',
    ip_assignment_required: '',
    contract_template: '',
    // 6. Process
    target_start_date: '',
    submission_deadline: '',
    interview_rounds: '',
    priority: '',
  });

  // Load Templates & Company Profiles
  useEffect(() => {
    let isMounted = true;

    // 1. Templates
    request('/api/templates', { token })
      .then((data) => {
        if (isMounted) {
          const list = Array.isArray(data) ? data : data?.templates || [];
          setTemplates(list);
        }
      })
      .catch(() => {
        request('/templates', { token })
          .then((data) => {
            if (isMounted) {
              const list = Array.isArray(data) ? data : data?.templates || [];
              setTemplates(list);
            }
          })
          .catch(() => { });
      });

    // 2. Company Profiles
    request('/company-profiles', { token })
      .then((data) => {
        if (isMounted) {
          const list = Array.isArray(data) ? data : data?.company_profiles || [];
          setCompanyProfiles(list);
        }
      })
      .catch(() => { });

    return () => {
      isMounted = false;
    };
  }, [token]);

  const handlePrefillChange = (section, field, value) => {
    setPrefill((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'duration') {
        const newStart = prev.start_date;
        const ends = addDuration(value, newStart);
        if (ends) next.ends_on = ends;
      } else if (field === 'ends_on') {
        const newStart = prev.start_date;
        const calculatedDur = computeDurationFromDates(newStart, value);
        if (calculatedDur) next.duration = calculatedDur;
      } else if (field === 'start_date') {
        if (prev.duration) {
          const ends = addDuration(prev.duration, value);
          if (ends) next.ends_on = ends;
        } else if (prev.ends_on) {
          const calculatedDur = computeDurationFromDates(value, prev.ends_on);
          if (calculatedDur) next.duration = calculatedDur;
        }
      }
      return next;
    });
  };


  const handleTemplateSelect = (templateId) => {
    setSelectedTemplateId(templateId);
    if (!templateId) {
      setRoleTitle('');
      setDepartment('');
      setRawJd('');
      setPrefill({
        job_family: '',
        seniority: '',
        experience_band: '',
        headcount: 1,
        vendor_candidate_limit: 1,
        must_have_skills: [],
        nice_to_have_skills: [],
        certifications: [],
        engagement_type: '',
        duration: '',
        start_date: '',
        ends_on: '',
        extension_likely: '',
        rate_basis: '',
        ceiling_internal: '',
        vendor_floor: '',
        vendor_cap: '',
        budget_cap_currency: 'INR',
        work_mode: '',
        primary_location: '',
        timezone: '',
        shift_hours: '',
        equipment_provided: '',
        bgv_required: '',
        drug_test_required: '',
        nda_required: '',
        ip_assignment_required: '',
        contract_template: '',
        target_start_date: '',
        submission_deadline: '',
        interview_rounds: '',
        priority: '',
      });
      return;
    }

    const tpl = templates.find((t) => String(t.id) === String(templateId));
    if (!tpl) return;

    const sr = tpl.structured_role || tpl.parsed_template || {};
    const title = sr.title || sr.role_title || tpl.name || tpl.title || '';
    const dept = sr.department || sr.job_family || tpl.department || '';

    setRoleTitle(title);
    setDepartment(dept);
    if (tpl.description || tpl.raw_jd) setRawJd(tpl.description || tpl.raw_jd || '');

    setPrefill({
      job_family: sr.job_family || sr.department || dept || '',
      seniority: sr.seniority || sr.seniority_level || '',
      experience_band: sr.experience_band || sr.years_experience || sr.experience || '',
      headcount: sr.headcount || sr.openings || 1,
      vendor_candidate_limit: sr.vendor_candidate_limit || sr.headcount || 1,
      must_have_skills: Array.isArray(sr.must_have_skills) ? sr.must_have_skills : [],
      nice_to_have_skills: Array.isArray(sr.nice_to_have_skills) ? sr.nice_to_have_skills : [],
      certifications: Array.isArray(sr.certifications) ? sr.certifications : [],
      engagement_type: sr.engagement_type || '',
      duration: (sr.start_date && sr.ends_on && computeDurationFromDates(sr.start_date, sr.ends_on)) || sr.duration || sr.contract_duration || '',
      start_date: sr.start_date || '',
      ends_on: sr.ends_on || (sr.start_date && (sr.duration || sr.contract_duration) ? addDuration(sr.duration || sr.contract_duration, sr.start_date) : '') || '',
      extension_likely: sr.extension_likely || '',
      rate_basis: sr.rate_basis || '',
      ceiling_internal: sr.ceiling_internal || sr.rate_card_cap || '',
      vendor_floor: sr.vendor_floor || sr.rate_card_floor || '',
      vendor_cap: sr.vendor_cap || sr.rate_card_cap || '',
      budget_cap_currency: sr.budget_cap_currency || 'INR',
      work_mode: sr.work_mode || '',
      primary_location: sr.primary_location || sr.location || '',
      timezone: sr.timezone || '',
      shift_hours: sr.shift_hours || '',
      equipment_provided: sr.equipment_provided || '',
      bgv_required: sr.bgv_required || '',
      drug_test_required: sr.drug_test_required || '',
      nda_required: sr.nda_required || '',
      ip_assignment_required: sr.ip_assignment_required || '',
      contract_template: sr.contract_template || '',
      target_start_date: sr.target_start_date || '',
      submission_deadline: sr.submission_deadline || '',
      interview_rounds: sr.interview_rounds || '',
      priority: sr.priority || '',
    });
  };

  // Skill Add / Remove Handlers
  const addMustHaveSkill = () => {
    if (!skillInput.trim()) return;
    if (!prefill.must_have_skills.includes(skillInput.trim())) {
      setPrefill((prev) => ({
        ...prev,
        must_have_skills: [...prev.must_have_skills, skillInput.trim()],
      }));
    }
    setSkillInput('');
  };

  const removeMustHaveSkill = (index) => {
    setPrefill((prev) => ({
      ...prev,
      must_have_skills: prev.must_have_skills.filter((_, i) => i !== index),
    }));
  };

  const addNiceSkill = () => {
    if (!niceSkillInput.trim()) return;
    if (!prefill.nice_to_have_skills.includes(niceSkillInput.trim())) {
      setPrefill((prev) => ({
        ...prev,
        nice_to_have_skills: [...prev.nice_to_have_skills, niceSkillInput.trim()],
      }));
    }
    setNiceSkillInput('');
  };

  const removeNiceSkill = (index) => {
    setPrefill((prev) => ({
      ...prev,
      nice_to_have_skills: prev.nice_to_have_skills.filter((_, i) => i !== index),
    }));
  };

  const addCert = () => {
    if (!certInput.trim()) return;
    if (!prefill.certifications.includes(certInput.trim())) {
      setPrefill((prev) => ({
        ...prev,
        certifications: [...prev.certifications, certInput.trim()],
      }));
    }
    setCertInput('');
  };

  const removeCert = (index) => {
    setPrefill((prev) => ({
      ...prev,
      certifications: prev.certifications.filter((_, i) => i !== index),
    }));
  };

  // Dynamic Live Assistant Checklist & Readiness Score
  const checklist = useMemo(() => {
    const items = [
      {
        id: 'job_title',
        tab: 'role',
        label: 'Job Title',
        filled: Boolean(roleTitle.trim()),
        detail: roleTitle.trim() ? (roleTitle.length > 14 ? `${roleTitle.slice(0, 14)}...` : roleTitle) : 'Required to create role',
        required: true,
      },
      {
        id: 'job_family',
        tab: 'role',
        label: 'Job Family / Dept',
        filled: Boolean(prefill.job_family.trim() || department.trim()),
        detail: (prefill.job_family || department) ? (prefill.job_family || department) : 'Recommended for category',
        required: false,
      },
      {
        id: 'skills',
        tab: 'skills',
        label: 'Must-have Skills',
        filled: prefill.must_have_skills.length > 0,
        detail: prefill.must_have_skills.length > 0 ? `${prefill.must_have_skills.length} skills added` : 'Add at least 1 key skill',
        required: true,
      },
      {
        id: 'duration',
        tab: 'engagement',
        label: 'Engagement Duration',
        filled: Boolean(prefill.duration),
        detail: prefill.duration ? prefill.duration : 'Contract length',
        required: true,
      },
      {
        id: 'commercials',
        tab: 'commercials',
        label: 'Ceiling Rate / Budget',
        filled: Boolean(prefill.ceiling_internal),
        detail: prefill.ceiling_internal ? `₹${prefill.ceiling_internal}` : 'Rate cap per month/hr',
        required: false,
      },
      {
        id: 'deadline',
        tab: 'process',
        label: 'Submission Deadline',
        filled: Boolean(prefill.submission_deadline),
        detail: prefill.submission_deadline ? prefill.submission_deadline : 'Target submission cutoff',
        required: true,
      },
    ];

    const filledCount = items.filter((i) => i.filled).length;
    const score = Math.round((filledCount / items.length) * 100);

    return { items, filledCount, total: items.length, score };
  }, [roleTitle, department, prefill]);

  const completedSteps = useMemo(() => {
    let count = 0;
    if (roleTitle.trim() && prefill.must_have_skills.length > 0) count++;
    if (prefill.submission_deadline && (prefill.duration || prefill.ceiling_internal)) count++;
    if (submitting) count++;
    return count;
  }, [roleTitle, prefill.must_have_skills, prefill.submission_deadline, prefill.duration, prefill.ceiling_internal, submitting]);

  const canSubmit = Boolean(roleTitle.trim() && prefill.submission_deadline && !deadlineError(prefill.submission_deadline));

  // Submit Handler
  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!roleTitle.trim()) {
      setError('Please provide a Job Title before proceeding.');
      setActiveTab('role');
      return;
    }
    if (!prefill.submission_deadline) {
      setError('Please provide a Submission Deadline in the Process tab.');
      setActiveTab('process');
      return;
    }
    if (deadlineError(prefill.submission_deadline)) {
      setError(deadlineError(prefill.submission_deadline));
      setActiveTab('process');
      return;
    }
    if (startDateError(prefill.start_date)) {
      setError(startDateError(prefill.start_date));
      setActiveTab('engagement');
      return;
    }
    if (prefill.start_date && prefill.ends_on && new Date(prefill.ends_on) < new Date(prefill.start_date)) {
      setError('Estimated End Date cannot be earlier than Start Date.');
      setActiveTab('engagement');
      return;
    }

    setSubmitting(true);
    setError('');

    try {
      // Retrieve active company profile ID
      let profileId = companyProfiles[0]?.id;
      if (!profileId) {
        try {
          const profList = await request('/company-profiles', { token });
          if (Array.isArray(profList) && profList.length > 0) {
            profileId = profList[0].id;
          }
        } catch (e) { }
      }

      const payload = {
        company_profile_id: profileId || 'default',
        title: roleTitle.trim(),
        description: rawJd.trim() || `${roleTitle.trim()} contract requirement`,
        tech_stack_hint: prefill.must_have_skills || [],
        intake_mode: 'guided',
        prefill: {
          ...prefill,
          title: roleTitle.trim(),
          department: department.trim() || prefill.job_family || '',
        },
      };

      const res = await request('/requisitions', {
        method: 'POST',
        body: payload,
        token,
      });

      const newId = res.id || res.requisition_id;
      window.dispatchEvent(new CustomEvent('refresh-hm-data'));
      window.dispatchEvent(new CustomEvent('tj-requisitions-updated'));
      if (newId) {
        navigate(`/dashboard/requisitions/${newId}`);
      } else {
        navigate('/dashboard/requisitions/drafted');
      }
    } catch (err) {
      console.error('Failed to create requisition draft:', err);
      setError(err.message || 'Failed to create requisition. Please check your inputs.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="w-full min-w-0 pb-16 space-y-4 text-left"
      style={{ fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif" }}
    >
      {/* Main Grid: Form (8 cols) + AI Guide & Assistant Copilot (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Column: Transparent Header + Form Sections (8 cols) */}
        <div className="lg:col-span-8 space-y-3.5">
          {/* Top Header Area (Transparent) */}
          <div className="pt-1">
            <div className="text-[10px] font-extrabold text-gray-400 tracking-wider uppercase mb-1">
              TERM JOBS • CREATE REQUISITION
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight leading-none">
              New Contract Requirement
            </h1>
            <p className="text-xs sm:text-[13px] text-gray-500 font-normal mt-1 max-w-2xl">
              Define role parameters, skills, and budget ceilings for your contract requirement
            </p>

            {/* Workflow Step Indicator */}
            <div className="flex items-center gap-1.5 mt-2.5 flex-wrap">
              {WORKFLOW_STEPS.map((st, i) => (
                <div key={st.id} className="flex items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${
                      st.active
                        ? 'bg-black text-white shadow-2xs'
                        : 'bg-white/70 border border-white/90 text-gray-500'
                    }`}
                  >
                    <span className="text-[10px]">{st.num}.</span>
                    <span>{st.label}</span>
                  </span>
                  {i < WORKFLOW_STEPS.length - 1 && (
                    <ChevronRight size={12} className="text-gray-300 shrink-0" />
                  )}
                </div>
              ))}
            </div>
          </div>

          {error && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0 text-red-500" />
              <span>{error}</span>
            </div>
          )}

          {/* Core Requisition Builder Card */}
          <div className="bg-white/40 backdrop-blur-2xl border border-white/70 rounded-2xl p-5 sm:p-6 shadow-[0_8px_32px_0_rgba(0,0,0,0.03),inset_0_1px_1px_rgba(255,255,255,0.85)] space-y-5">
            {/* Tab Bar */}
            <div className="flex items-center gap-1.5 p-1 bg-white/50 backdrop-blur-xl border border-white/80 rounded-2xl overflow-x-auto shadow-2xs">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-black text-white shadow-xs'
                        : 'text-gray-600 hover:text-black hover:bg-white/60'
                    }`}
                  >
                    <Icon size={13} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* TAB 1: ROLE */}
            {activeTab === 'role' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Job Title <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={roleTitle}
                      onChange={(e) => setRoleTitle(e.target.value)}
                      placeholder="e.g. Senior Backend Engineer"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black focus:bg-white transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Job Family / Department
                    </label>
                    <input
                      type="text"
                      value={prefill.job_family}
                      onChange={(e) => handlePrefillChange('role', 'job_family', e.target.value)}
                      placeholder="e.g. Platform Engineering"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black focus:bg-white transition-all"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Seniority Level
                    </label>
                    <select
                      value={prefill.seniority}
                      onChange={(e) => handlePrefillChange('role', 'seniority', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select Seniority Level...</option>
                      {SENIORITY_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Experience Band
                    </label>
                    <input
                      type="text"
                      value={prefill.experience_band}
                      onChange={(e) => handlePrefillChange('role', 'experience_band', e.target.value)}
                      placeholder="e.g. 3-6 yrs"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Headcount Openings
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={prefill.headcount}
                      onChange={(e) => handlePrefillChange('role', 'headcount', parseInt(e.target.value, 10) || 1)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1 min-w-0">
                    <label className="flex items-center gap-1.5 text-[10.5px] font-extrabold text-red-600 uppercase tracking-tight whitespace-nowrap h-5 select-none">
                      <span>Vendor Candidate Limit<span className="text-red-600 font-bold ml-0.5">*</span></span>
                      <span className="px-1.5 py-0.5 rounded text-[8.5px] font-black uppercase bg-red-100 text-red-700 border border-red-200 shrink-0">IMPORTANT</span>
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="50"
                      value={prefill.vendor_candidate_limit ?? 1}
                      onChange={(e) => handlePrefillChange('role', 'vendor_candidate_limit', parseInt(e.target.value, 10) || 1)}
                      className="w-full bg-red-50/40 border border-red-300 rounded-xl px-3.5 py-2.5 text-xs font-extrabold text-red-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-500/20 transition-all font-mono"
                      placeholder="1"
                    />
                    <p className="text-[10px] text-gray-400">
                      Maximum number of candidate submissions allowed per vendor for this role.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: SKILLS & JD */}
            {activeTab === 'skills' && (
              <div className="space-y-3 pt-0.5">
                {/* 2-Column Grid: Must-Have Skills + Nice-To-Have Skills */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {/* Must-have Skills Tag Input */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                        Must-Have Skills <span className="text-red-500">*</span>
                      </label>
                      <span className="text-[10px] text-gray-400">Core required</span>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={skillInput}
                        onChange={(e) => setSkillInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addMustHaveSkill())}
                        placeholder="Type skill & press Enter"
                        className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black focus:bg-white transition-all"
                      />
                      <button
                        type="button"
                        onClick={addMustHaveSkill}
                        className="px-3 py-2 rounded-xl bg-black text-white text-xs font-bold hover:bg-gray-800 transition-colors cursor-pointer shrink-0"
                      >
                        + Add
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1 pt-0.5 min-h-[26px]">
                      {prefill.must_have_skills.map((skill, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-gray-100 border border-gray-200 text-gray-900 text-[11px] font-bold"
                        >
                          <span>{skill}</span>
                          <button
                            type="button"
                            onClick={() => removeMustHaveSkill(idx)}
                            className="text-gray-400 hover:text-red-600 transition-colors cursor-pointer"
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                      {prefill.must_have_skills.length === 0 && (
                        <span className="text-[10.5px] text-gray-400 italic py-0.5">No skills added yet.</span>
                      )}
                    </div>
                  </div>

                  {/* Nice-to-have skills */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                        Nice-to-Have Skills (Optional)
                      </label>
                      <span className="text-[10px] text-gray-400">Bonus</span>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={niceSkillInput}
                        onChange={(e) => setNiceSkillInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addNiceSkill())}
                        placeholder="e.g. Docker, Redis, AWS"
                        className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black focus:bg-white transition-all"
                      />
                      <button
                        type="button"
                        onClick={addNiceSkill}
                        className="px-3 py-2 rounded-xl bg-gray-200 text-gray-800 text-xs font-bold hover:bg-gray-300 transition-colors cursor-pointer shrink-0"
                      >
                        + Add
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1 pt-0.5 min-h-[26px]">
                      {prefill.nice_to_have_skills.map((skill, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-gray-50 border border-gray-200 text-gray-700 text-[11px] font-medium"
                        >
                          <span>{skill}</span>
                          <button
                            type="button"
                            onClick={() => removeNiceSkill(idx)}
                            className="text-gray-400 hover:text-red-600 transition-colors cursor-pointer"
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                      {prefill.nice_to_have_skills.length === 0 && (
                        <span className="text-[10.5px] text-gray-400 italic py-0.5">Optional secondary skills.</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Job Description Raw Text (Optional) */}
                <div className="space-y-1 pt-2 border-t border-gray-100">
                  <div className="flex items-center justify-between">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Raw Job Brief / Past JD (Optional)
                    </label>
                    <span className="text-[10px] text-gray-400">AI auto-extract ready</span>
                  </div>
                  <textarea
                    rows="3"
                    value={rawJd}
                    onChange={(e) => setRawJd(e.target.value)}
                    placeholder="Paste rough notes, responsibilities, or an existing JD here. AI will extract and structure it automatically."
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 focus:outline-none focus:border-black focus:bg-white transition-all leading-relaxed"
                  />
                  <p className="text-[10px] text-gray-400 font-normal">
                    Rough notes, scope of work, or legacy JD text will be automatically parsed into candidate requirements.
                  </p>
                </div>
              </div>
            )}

            {/* TAB 2: ENGAGEMENT */}
            {activeTab === 'engagement' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Engagement Type
                    </label>
                    <select
                      value={prefill.engagement_type}
                      onChange={(e) => handlePrefillChange('engagement', 'engagement_type', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select Engagement Type...</option>
                      {ENGAGEMENT_TYPES.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Contract Duration
                    </label>
                    <input
                      type="text"
                      value={prefill.duration}
                      onChange={(e) => handlePrefillChange('engagement', 'duration', e.target.value)}
                      placeholder="e.g. 6 months / 1 year"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div className="space-y-1 min-w-0">
                    <label className="flex items-center gap-1.5 text-[10.5px] font-extrabold text-red-600 uppercase tracking-tight whitespace-nowrap h-5 select-none">
                      <span>Start Date<span className="text-red-600 font-bold ml-0.5">*</span></span>
                      <span className="px-1.5 py-0.5 rounded text-[8.5px] font-black uppercase bg-red-100 text-red-700 border border-red-200 shrink-0">MANDATORY</span>
                    </label>
                    <input
                      type="date"
                      min={todayForDeadline()}
                      value={prefill.start_date}
                      onChange={(e) => handlePrefillChange('engagement', 'start_date', e.target.value)}
                      className="w-full bg-red-50/40 border border-red-300 rounded-xl px-3.5 py-2 text-xs font-extrabold text-red-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-500/20 transition-all"
                      required
                    />
                    {startDateError(prefill.start_date) && <p role="alert" className="text-xs text-red-600">{startDateError(prefill.start_date)}</p>}
                  </div>

                  <div className="space-y-1 min-w-0">
                    <label className="flex items-center gap-1.5 text-[10.5px] font-extrabold text-red-600 uppercase tracking-tight whitespace-nowrap h-5 select-none">
                      <span>Estimated End Date<span className="text-red-600 font-bold ml-0.5">*</span></span>
                      <span className="px-1.5 py-0.5 rounded text-[8.5px] font-black uppercase bg-red-100 text-red-700 border border-red-200 shrink-0">MANDATORY</span>
                    </label>
                    <input
                      type="date"
                      value={prefill.ends_on}
                      min={prefill.start_date && prefill.start_date > todayForDeadline() ? prefill.start_date : todayForDeadline()}
                      onChange={(e) => handlePrefillChange('engagement', 'ends_on', e.target.value)}
                      className="w-full bg-red-50/40 border border-red-300 rounded-xl px-3.5 py-2 text-xs font-extrabold text-red-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-500/20 transition-all"
                      required
                    />
                  </div>

                  <div className="space-y-1 min-w-0">
                    <label className="flex items-center gap-1.5 text-[10.5px] font-extrabold text-red-600 uppercase tracking-tight whitespace-nowrap h-5 select-none">
                      <span>Extension Likely?<span className="text-red-600 font-bold ml-0.5">*</span></span>
                      <span className="px-1.5 py-0.5 rounded text-[8.5px] font-black uppercase bg-red-100 text-red-700 border border-red-200 shrink-0">MANDATORY</span>
                    </label>
                    <select
                      value={prefill.extension_likely}
                      onChange={(e) => handlePrefillChange('engagement', 'extension_likely', e.target.value)}
                      className="w-full bg-red-50/40 border border-red-300 rounded-xl px-3 py-2 text-xs font-extrabold text-red-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-500/20 transition-all"
                      required
                    >
                      <option value="">Select...</option>
                      {BOOL_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {prefill.start_date && prefill.ends_on && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-gray-50 border border-gray-200/80 text-[11px] text-gray-600">
                    <Clock size={13} className="text-gray-500 shrink-0" />
                    <span>
                      Selected tenure: <strong className="text-gray-900">{computeDurationFromDates(prefill.start_date, prefill.ends_on) || 'Custom'}</strong>
                      {prefill.duration && prefill.duration !== computeDurationFromDates(prefill.start_date, prefill.ends_on) && (
                        <span className="text-gray-500 ml-1">
                          (contract duration field: <span className="font-semibold text-gray-700">{prefill.duration}</span>)
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: COMMERCIALS */}
            {activeTab === 'commercials' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Rate Basis
                    </label>
                    <select
                      value={prefill.rate_basis}
                      onChange={(e) => handlePrefillChange('commercials', 'rate_basis', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="Monthly rate">Monthly rate (INR)</option>
                      <option value="Daily rate">Daily rate (INR)</option>
                      <option value="Hourly rate">Hourly rate (INR)</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Internal Ceiling Cap (₹)
                    </label>
                    <input
                      type="text"
                      value={prefill.ceiling_internal}
                      onChange={(e) => handlePrefillChange('commercials', 'ceiling_internal', e.target.value)}
                      placeholder="e.g. 150000 / 18L"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Vendor Visible Floor (₹)
                    </label>
                    <input
                      type="text"
                      value={prefill.vendor_floor}
                      onChange={(e) => handlePrefillChange('commercials', 'vendor_floor', e.target.value)}
                      placeholder="e.g. 120000"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Vendor Visible Cap (₹)
                    </label>
                    <input
                      type="text"
                      value={prefill.vendor_cap}
                      onChange={(e) => handlePrefillChange('commercials', 'vendor_cap', e.target.value)}
                      placeholder="e.g. 150000"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: WORK SETUP */}
            {activeTab === 'work_setup' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Work Mode
                    </label>
                    <select
                      value={prefill.work_mode}
                      onChange={(e) => handlePrefillChange('work_setup', 'work_mode', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select Work Mode...</option>
                      {WORK_MODES.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Primary Location
                    </label>
                    <input
                      type="text"
                      value={prefill.primary_location}
                      onChange={(e) => handlePrefillChange('work_setup', 'primary_location', e.target.value)}
                      placeholder="e.g. Bangalore, India"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    />
                  </div>
                </div>

                {/* Timezone & Working Shift Hours Component */}
                <div className="bg-gray-50/80 border border-gray-200/90 rounded-2xl p-4 space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-200/60 pb-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-800 uppercase tracking-wider">
                        Timezone & Working Shift Hours
                      </label>
                      <p className="text-[11px] text-gray-500 font-normal">
                        Select a standard shift preset or choose custom working hours and primary timezone.
                      </p>
                    </div>
                    {prefill.shift_hours && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold text-gray-900 bg-white border border-gray-200 shadow-2xs">
                        <Clock size={11} className="text-gray-500" />
                        <span>{prefill.shift_hours}</span>
                      </span>
                    )}
                  </div>

                  {/* Preset Pills */}
                  <div>
                    <span className="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                      Quick Shift Presets
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {SHIFT_PRESETS.map((preset) => {
                        const parsed = parseShiftComponents(prefill.shift_hours, prefill.timezone || 'IST');
                        const isSelected = Boolean(
                          preset.start &&
                          preset.end &&
                          parsed.startTime === preset.start &&
                          parsed.endTime === preset.end
                        );
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              if (!preset.start) {
                                handlePrefillChange('work_setup', 'shift_hours', 'Flexible / Core Overlap');
                                return;
                              }
                              const tz = prefill.timezone || parsed.tz || 'IST';
                              const formatted = `${format24to12(preset.start)} – ${format24to12(preset.end)} ${tz}`;
                              handlePrefillChange('work_setup', 'shift_hours', formatted);
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-black text-white border-black shadow-xs'
                                : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400 hover:bg-gray-100/60'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Custom Time Pickers & Timezone */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    {(() => {
                      const parsed = parseShiftComponents(prefill.shift_hours, prefill.timezone || 'IST');
                      return (
                        <>
                          <div className="space-y-1">
                            <label className="block text-[10px] font-bold text-gray-600 uppercase tracking-wider">
                              Shift Start Time
                            </label>
                            <input
                              type="time"
                              value={parsed.startTime}
                              onChange={(e) => {
                                const newStart = e.target.value;
                                const tz = prefill.timezone || parsed.tz || 'IST';
                                const formatted = `${format24to12(newStart)} – ${format24to12(parsed.endTime)} ${tz}`;
                                handlePrefillChange('work_setup', 'shift_hours', formatted);
                              }}
                              className="w-full bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all shadow-2xs"
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="block text-[10px] font-bold text-gray-600 uppercase tracking-wider">
                              Shift End Time
                            </label>
                            <input
                              type="time"
                              value={parsed.endTime}
                              onChange={(e) => {
                                const newEnd = e.target.value;
                                const tz = prefill.timezone || parsed.tz || 'IST';
                                const formatted = `${format24to12(parsed.startTime)} – ${format24to12(newEnd)} ${tz}`;
                                handlePrefillChange('work_setup', 'shift_hours', formatted);
                              }}
                              className="w-full bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all shadow-2xs"
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="block text-[10px] font-bold text-gray-600 uppercase tracking-wider">
                              Timezone
                            </label>
                            <select
                              value={prefill.timezone || parsed.tz || 'IST'}
                              onChange={(e) => {
                                const newTz = e.target.value;
                                handlePrefillChange('work_setup', 'timezone', newTz);
                                if (parsed.startTime && parsed.endTime) {
                                  const formatted = `${format24to12(parsed.startTime)} – ${format24to12(parsed.endTime)} ${newTz}`;
                                  handlePrefillChange('work_setup', 'shift_hours', formatted);
                                }
                              }}
                              className="w-full bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all shadow-2xs"
                            >
                              {TIMEZONE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Equipment Provision
                    </label>
                    <select
                      value={prefill.equipment_provided}
                      onChange={(e) => handlePrefillChange('work_setup', 'equipment_provided', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select Provision...</option>
                      {EQUIPMENT_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: COMPLIANCE */}
            {activeTab === 'compliance' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      BGV Verification Required?
                    </label>
                    <select
                      value={prefill.bgv_required}
                      onChange={(e) => handlePrefillChange('compliance', 'bgv_required', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select...</option>
                      {BOOL_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      NDA Execution Required?
                    </label>
                    <select
                      value={prefill.nda_required}
                      onChange={(e) => handlePrefillChange('compliance', 'nda_required', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select...</option>
                      {BOOL_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Contract Agreement Type
                    </label>
                    <select
                      value={prefill.contract_template}
                      onChange={(e) => handlePrefillChange('compliance', 'contract_template', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      <option value="">Select Agreement Type...</option>
                      {CONTRACT_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 6: PROCESS */}
            {activeTab === 'process' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1 min-w-0">
                    <label className="flex items-center gap-1.5 text-[10.5px] font-extrabold text-red-600 uppercase tracking-tight whitespace-nowrap h-5 select-none">
                      <span>Submission Deadline<span className="text-red-600 font-bold ml-0.5">*</span></span>
                      <span className="px-1.5 py-0.5 rounded text-[8.5px] font-black uppercase bg-red-100 text-red-700 border border-red-200 shrink-0">MANDATORY</span>
                    </label>
                    <input
                      type="date"
                      value={prefill.submission_deadline}
                      min={todayForDeadline()}
                      max="9999-12-31"
                      onChange={(e) => handlePrefillChange('process', 'submission_deadline', e.target.value)}
                      className="w-full bg-red-50/40 border border-red-300 rounded-xl px-3.5 py-2 text-xs font-extrabold text-red-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-500/20 transition-all"
                      required
                    />
                    {deadlineError(prefill.submission_deadline) && (
                      <p role="alert" className="text-xs text-red-600">{deadlineError(prefill.submission_deadline)}</p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                      Priority Level
                    </label>
                    <select
                      value={prefill.priority}
                      onChange={(e) => handlePrefillChange('process', 'priority', e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                    >
                      {PRIORITY_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider">
                    Interview Rounds Structure
                  </label>
                  <input
                    type="text"
                    value={prefill.interview_rounds}
                    onChange={(e) => handlePrefillChange('process', 'interview_rounds', e.target.value)}
                    placeholder="e.g. 2 rounds (Technical Screen + Hiring Manager Loop)"
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2 text-xs font-semibold text-gray-900 focus:outline-none focus:border-black transition-all"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Interactive Copilot & Live Assistant Side Tab (4 cols) */}
        <div className="lg:col-span-4 space-y-2.5">
          {/* Main Assistant Glassmorphic Card (Compact) */}
          <div className="bg-white/70 backdrop-blur-2xl border border-white/80 rounded-2xl p-3.5 shadow-[0_12px_40px_0_rgba(0,0,0,0.04),inset_0_1px_1px_rgba(255,255,255,0.9)] space-y-2.5 sticky top-4">
            {/* Role Template Autofill Dark Module */}
            <div className="bg-[#12141a] border border-white/10 rounded-xl p-3 text-white shadow-sm space-y-2">
              <div className="flex items-start gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-white/10 border border-white/10 flex items-center justify-center text-white shrink-0 mt-0.5">
                  <FileText size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1 flex-wrap">
                    <h4 className="font-bold text-xs text-white tracking-tight">
                      Use Role Template
                    </h4>
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-white/10 border border-white/15 text-[9px] font-semibold text-amber-300">
                      ⚡ 100% Auto
                    </span>
                  </div>
                  <p className="text-[10px] text-gray-400 leading-snug mt-0.5">
                    Pick a Director-approved role template to autofill all 34 requisition parameters.
                  </p>
                </div>
              </div>

              <div className="relative pt-0.5">
                <select
                  ref={templateSelectRef}
                  value={selectedTemplateId}
                  onChange={(e) => handleTemplateSelect(e.target.value)}
                  className="w-full bg-[#1c202a] hover:bg-[#232834] border border-white/15 text-gray-200 text-[11px] font-medium rounded-lg px-2.5 py-1.5 pr-7 appearance-none focus:outline-none focus:ring-1 focus:ring-white/30 cursor-pointer transition-colors shadow-inner"
                >
                  <option value="" className="bg-[#1c202a] text-gray-300">
                    Select a template to auto-populate...
                  </option>
                  {templates.length > 0 ? (
                    <optgroup label="🏢 Director-Approved Templates" className="bg-[#1c202a] text-gray-300">
                      {templates.map((tpl) => {
                        const label =
                          tpl.name ||
                          tpl.title ||
                          tpl.role_title ||
                          (tpl.structured_role && (tpl.structured_role.title || tpl.structured_role.role_title)) ||
                          `Template #${tpl.id.slice(0, 8)}`;
                        const dept =
                          tpl.department ||
                          (tpl.structured_role && (tpl.structured_role.department || tpl.structured_role.job_family));
                        return (
                          <option key={tpl.id} value={tpl.id} className="bg-[#1c202a] text-gray-200">
                            {label} {dept ? `(${dept})` : ''}
                          </option>
                        );
                      })}
                    </optgroup>
                  ) : (
                    <option disabled value="" className="bg-[#1c202a] text-gray-400">
                      No templates assigned by Director yet
                    </option>
                  )}
                </select>
                <ChevronDown
                  size={12}
                  className="text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none mt-0.5"
                />
              </div>

              {roleTitle && (
                <div className="flex items-center justify-between p-1.5 rounded-lg bg-white/5 border border-white/10 text-[10px] text-gray-300">
                  <span className="flex items-center gap-1.5 truncate">
                    <CheckCircle2 size={11} className="text-emerald-400 shrink-0" />
                    <span className="truncate">Active: <strong className="text-white">{roleTitle}</strong></span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleTemplateSelect('')}
                    className="text-[9.5px] text-gray-400 hover:text-red-400 font-bold ml-1.5 underline cursor-pointer shrink-0"
                    title="Clear template"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>

            {/* STEPS TO COMPLETE */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-gray-500 uppercase tracking-wider">
                  Steps to complete
                </span>
                <span className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[9.5px] font-bold">
                  {completedSteps} of 3 completed
                </span>
              </div>

              <div className="relative pl-5 space-y-1.5">
                {/* Connecting Stepper Line */}
                <div className="absolute left-[9px] top-3 bottom-3 w-[1px] bg-gray-200" />

                {/* Step 1 */}
                <div className="relative">
                  <span
                    className={`absolute -left-5 top-2.5 w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center z-10 transition-colors ${
                      roleTitle && prefill.must_have_skills?.length > 0
                        ? 'bg-black text-white shadow-xs'
                        : 'bg-black text-white shadow-xs'
                    }`}
                  >
                    1
                  </span>
                  <div
                    onClick={() => setActiveTab(roleTitle ? 'skills' : 'role')}
                    className="flex items-center justify-between p-2 rounded-xl bg-white/80 backdrop-blur-md border border-white/90 hover:border-gray-200 shadow-2xs hover:shadow-xs transition-all cursor-pointer group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-gray-50/90 border border-gray-100 flex items-center justify-center text-gray-700 shrink-0">
                        <FileText size={13} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-[11px] text-gray-900 group-hover:text-black leading-tight">
                          Provide Role & Core Skills
                        </div>
                        <div className="text-[9.5px] text-gray-400 leading-tight mt-0.5">
                          Fill in Job Title and at least 1 must-have skill.
                        </div>
                      </div>
                    </div>
                    <ChevronRight size={12} className="text-gray-400 group-hover:text-gray-700 shrink-0 ml-1 transition-colors" />
                  </div>
                </div>

                {/* Step 2 */}
                <div className="relative">
                  <span
                    className={`absolute -left-5 top-2.5 w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center z-10 transition-colors ${
                      prefill.submission_deadline && (prefill.duration || prefill.ceiling_internal)
                        ? 'bg-black text-white shadow-xs'
                        : 'bg-gray-100 text-gray-600 border border-gray-200'
                    }`}
                  >
                    2
                  </span>
                  <div
                    onClick={() => setActiveTab('commercials')}
                    className="flex items-center justify-between p-2 rounded-xl bg-white/80 backdrop-blur-md border border-white/90 hover:border-gray-200 shadow-2xs hover:shadow-xs transition-all cursor-pointer group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-gray-50/90 border border-gray-100 flex items-center justify-center text-gray-700 shrink-0">
                        <DollarSign size={13} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-[11px] text-gray-900 group-hover:text-black leading-tight">
                          Set Budget & Submission Deadline
                        </div>
                        <div className="text-[9.5px] text-gray-400 leading-tight mt-0.5">
                          Configure duration and target cutoff date.
                        </div>
                      </div>
                    </div>
                    <ChevronRight size={12} className="text-gray-400 group-hover:text-gray-700 shrink-0 ml-1 transition-colors" />
                  </div>
                </div>

                {/* Step 3 */}
                <div className="relative">
                  <span
                    className={`absolute -left-5 top-2.5 w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center z-10 transition-colors ${
                      canSubmit
                        ? 'bg-black text-white shadow-xs'
                        : 'bg-gray-100 text-gray-600 border border-gray-200'
                    }`}
                  >
                    3
                  </span>
                  <div
                    onClick={handleSubmit}
                    className="flex items-center justify-between p-2 rounded-xl bg-white/80 backdrop-blur-md border border-white/90 hover:border-gray-200 shadow-2xs hover:shadow-xs transition-all cursor-pointer group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-gray-50/90 border border-gray-100 flex items-center justify-center text-gray-700 shrink-0">
                        <ClipboardCheck size={13} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-[11px] text-gray-900 group-hover:text-black leading-tight">
                          Create & Review
                        </div>
                        <div className="text-[9.5px] text-gray-400 leading-tight mt-0.5">
                          Create draft and submit for approval.
                        </div>
                      </div>
                    </div>
                    <ChevronRight size={12} className="text-gray-400 group-hover:text-gray-700 shrink-0 ml-1 transition-colors" />
                  </div>
                </div>
              </div>
            </div>

            {/* REQUIRED FIELDS CHECKLIST */}
            <div className="space-y-1.5 pt-0.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-gray-500 uppercase tracking-wider">
                  Required Fields Checklist
                </span>
                <span className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[9.5px] font-bold">
                  {checklist.filledCount} of 6 completed
                </span>
              </div>

              <div className="bg-white/70 backdrop-blur-md border border-white/90 rounded-xl px-2.5 py-0.5 divide-y divide-gray-100 shadow-2xs">
                {checklist.items.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => setActiveTab(item.tab)}
                    className="flex items-center justify-between py-1.5 px-0.5 hover:bg-gray-50/60 transition-colors cursor-pointer group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {item.filled ? (
                        <div className="w-3.5 h-3.5 rounded-full bg-black text-white shrink-0 flex items-center justify-center text-[8px] font-bold">
                          <Check size={9} strokeWidth={3} />
                        </div>
                      ) : (
                        <div className="w-3.5 h-3.5 rounded-full border border-gray-300 shrink-0" />
                      )}
                      <span
                        className={`text-[11px] ${
                          item.filled ? 'font-bold text-gray-900' : 'font-medium text-gray-700'
                        }`}
                      >
                        {item.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 ml-1.5">
                      <span className="text-[10px] text-gray-400 max-w-[120px] truncate text-right">
                        {item.detail}
                      </span>
                      <ChevronRight size={11} className="text-gray-400 group-hover:text-gray-700 transition-colors shrink-0" />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Action CTA inside Side Tab */}
            <div className="pt-0.5">
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting || !canSubmit}
                className="w-full py-2.5 px-3 rounded-xl bg-black hover:bg-neutral-900 text-white text-xs font-bold shadow-md hover:shadow-lg transition-all active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Sparkles size={14} />
                <span>{submitting ? 'Creating...' : 'Create Requisition →'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
