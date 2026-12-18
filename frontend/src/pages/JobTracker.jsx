import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Plus,
  X,
  CalendarDays,
  Users,
  GripVertical,
  RefreshCw,
} from "lucide-react";
import AdminPageHeader, {
  AdminMetric,
} from "../components/admin/AdminPageHeader";
import ResumePreviewModal from "../components/ResumePreviewModal";
import { useAuth } from "../context/AuthContext";
import { request } from "../api/client";

const api = "/api/superadmin/jobs";
const stages = [
  "New job",
  "Under review",
  "Sourcing",
  "Candidates found",
  "Submitted",
  "Interviewing",
  "Filled",
  "On hold",
  "Closed",
];
const colors = [
  "#253b53",
  "#456079",
  "#287478",
  "#0d9488",
  "#117b76",
  "#165d62",
  "#0f766e",
  "#657489",
  "#34495e",
];
const priorities = ["Urgent", "High", "Medium", "Low"];
const feasibility = ["Pending", "Yes", "Maybe", "No"];
const fields = [
  ["title", "Job title"],
  ["company_name", "Client"],
  ["stage", "Stage", stages],
  ["priority", "Priority", priorities],
  ["headcount", "Openings", "number"],
  ["feasibility", "Can we fill it?", feasibility],
  ["submission_deadline", "Submission deadline", "date"],
  ["follow_up", "Follow-up", "date"],
  ["received", "Received", "date"],
  ["start_date", "Joining date", "date"],
  ["source", "Source"],
  ["contact", "Client contact"],
  ["skills", "Must-have skills"],
  ["preferred_skills", "Preferred skills"],
  ["qualifications", "Qualifications"],
  ["salary", "Budget"],
  ["location", "Location"],
  ["work_mode", "Work mode", ["", "Remote", "Hybrid", "On-site"]],
  ["experience", "Experience"],
  ["employment_type", "Employment type"],
  ["notice", "Notice period"],
  ["recruiter", "Recruiter"],
  ["difficulty", "Difficulty"],
  ["availability", "Candidate availability"],
  ["commercial", "Commercial feasibility"],
  ["closure_reason", "Reason for closing"],
];
const publicFields =
  "title company_name headcount submission_deadline start_date skills salary location work_mode experience employment_type job_description".split(
    " ",
  );
const input =
  "min-w-0 rounded-lg border border-slate-200 bg-white p-2 text-sm text-slate-800";
const primary =
  "rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const active = (j) => !["Filled", "Closed"].includes(j.stage);
const joined = (j) => j.candidates.filter((c) => c.status === "Joined").length;
const today = () => new Date().toLocaleDateString("sv-SE");
const overdue = (j) =>
  active(j) && j.submission_deadline && j.submission_deadline < today();
const code = (j) => "JOB-" + j.id.slice(0, 8).toUpperCase();
const options = (list) =>
  list.map((v) => (
    <option key={v} value={v}>
      {v || "Choose…"}
    </option>
  ));

function Suggestions({ job, token, shortlist, preview }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    request(api + "/" + job.id + "/suggestions", {
      token,
      noCache: true,
      timeout: 30000,
    })
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [job.id, token]);

  const available = rows?.filter(
    (row) => !job.candidates.some((c) => c.id === row.id),
  );
  return (
    <section className="mb-5 rounded-xl border border-[#dfe5ec] bg-[#f5f7fa] p-3">
      <h3 className="font-semibold text-[#122033]">Candidate assistant</h3>
      <p className="my-1 text-xs text-[#456079]">
        Ranked by evidence in resumes for the saved role. Confirm experience and
        availability before contacting candidates.
      </p>
      <div className="max-h-64 overflow-y-auto" aria-live="polite">
        {failed
          ? "Could not load suggestions. Reopen this job to retry."
          : !available
            ? "Checking resumes…"
            : !available.length
              ? "No additional strong résumé matches. Check the saved role requirements or scan pending résumés in Candidate Pool."
              : available.map((c) => (
                  <article
                    key={c.id}
                    className="mt-2 rounded-lg border border-[#e1e7ee] bg-white p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="text-sm">{c.name}</strong>
                      <span className="text-slate-600">
                        {c.skill_count
                          ? c.hits + " / " + c.skill_count + " skill terms"
                          : "Role terms found"}
                      </span>
                    </div>
                    {c.title && <p>{c.title}</p>}
                    {c.experience_years != null && <p>{c.experience_years} years relevant experience · {c.experience_source}</p>}
                    {c.evidence?.length > 0 && <details className="mt-2">
                      <summary className="cursor-pointer font-semibold">Résumé evidence</summary>
                      <ul className="mt-1 list-disc pl-4">{c.evidence.map((item, index) => (
                        <li key={index}>{item.page ? 'Page ' + item.page + ' · ' : ''}<mark className="bg-teal-100">{item.text}</mark></li>
                      ))}</ul>
                    </details>}
                    <p className="my-1 text-teal-800">
                      Matched · {c.matched.join(", ")}
                    </p>
                    {c.missing.length > 0 && (
                      <p>Review · {c.missing.join(", ")}</p>
                    )}
                    <div className="mt-2 flex items-center gap-3">
                      <button
                        type="button"
                        className="rounded-lg bg-teal-700 px-3 py-1.5 font-semibold text-white"
                        onClick={() => shortlist(c)}
                      >
                        + Shortlist
                      </button>
                      {(c.resume || c.filename) && (
                        <button
                          type="button"
                          className="font-semibold text-teal-800"
                          onClick={() => preview(c)}
                        >
                          View resume
                        </button>
                      )}
                    </div>
                  </article>
                ))}
      </div>
    </section>
  );
}

export default function JobTracker() {
  const { token } = useAuth();
  const [jobs, setJobs] = useState([]),
    [job, setJob] = useState(null),
    [pool, setPool] = useState(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [tab, setTab] = useState("Overview"),
    [preview, setPreview] = useState(null);
  const [filters, setFilters] = useState({}),
    [query, setQuery] = useState(""),
    [search, setSearch] = useState("");
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setJobs(await request(api, { token, noCache: true }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }, [token]);
  useEffect(() => {
    load();
  }, [load]);
  const manualSearch = search.trim().length >= 2;
  useEffect(() => {
    if (!job?.id || tab !== "Candidates" || !manualSearch || pool) return;
    request("/api/superadmin/candidate-pool", { token, noCache: true })
      .then((r) => setPool(r.candidates))
      .catch((e) => setError(e.message));
  }, [tab, token, pool, job?.id, manualSearch]);
  function open(row) {
    setJob(row);
    setTab(row?.id ? "Candidates" : "Overview");
    setSearch("");
    setError("");
  }
  function change(key, value) {
    setJob({ ...job, [key]: value });
  }
  async function save(row) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { history: _history, ...body } = row;
      const saved = await request(api + (row.id ? "/" + row.id : ""), {
        method: row.id ? "PUT" : "POST",
        token,
        body,
      });
      setJobs((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
      open(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const visible = jobs.filter(
    (j) =>
      [code(j), j.title, j.company_name, j.skills, j.recruiter]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      Object.entries(filters).every(
        ([k, v]) =>
          !v ||
          (k === "attention"
            ? v === "Overdue"
              ? overdue(j)
              : v === "No candidates"
                ? !j.candidates.length
                : active(j) && j.follow_up === today()
            : j[k] === v),
      ),
  );
  const matches = pool
    ?.filter(
      (c) =>
        !job?.candidates.some((x) => x.id === c.id) &&
        [c.candidate_name, c.candidate_email, c.skills]
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    )
    .slice(0, 20);
  const warning = error && (
    <p role="alert" className="text-sm text-red-700">
      {error}
    </p>
  );
  return (
    <div className="admin-page">
      <AdminPageHeader
        title="Job Tracker"
        section="Hiring"
        description="Private requirements · Drag a card or edit its stage to move it."
      >
        <button
          className={input}
          aria-label="Refresh"
          disabled={busy}
          onClick={load}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className={primary}
          onClick={() =>
            open({
              stage: stages[0],
              priority: "Medium",
              headcount: 1,
              received: today(),
              feasibility: "Pending",
              candidates: [],
            })
          }
        >
          <Plus className="inline" size={16} /> Add job
        </button>
      </AdminPageHeader>
      <div className="admin-metrics admin-metrics-five">
        {Object.entries({
          "Total jobs": jobs.length,
          Active: jobs.filter(active).length,
          "With candidates": jobs.filter((j) => j.candidates.length).length,
          Filled: jobs.filter((j) => j.stage === "Filled").length,
          Overdue: jobs.filter(overdue).length,
        }).map(([label, value]) => (
          <AdminMetric key={label} label={label} value={value} />
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          className={input + " flex-1"}
          placeholder="Search jobs, clients, skills or recruiters"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {Object.entries({
          priority: priorities,
          feasibility,
          attention: ["Overdue", "No candidates", "Follow-up today"],
        }).map(([k, list]) => (
          <select
            key={k}
            aria-label={k}
            className={input}
            onChange={(e) => setFilters({ ...filters, [k]: e.target.value })}
          >
            <option value="">
              {k === "priority"
                ? "All priorities"
                : k === "attention"
                  ? "All jobs"
                  : "Any feasibility"}
            </option>
            {options(list)}
          </select>
        ))}
      </div>
      {!job && warning}
      <div className="flex gap-4 overflow-x-auto pb-4">
        {stages.map((stage, i) => {
          const rows = visible.filter((j) => j.stage === stage);
          return (
            <section
              key={stage}
              style={{ borderTop: "3px solid " + colors[i] }}
              className="w-72 shrink-0 rounded-xl bg-[#edf2f6] p-3 min-h-80"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const row = jobs.find(
                  (j) => j.id === e.dataTransfer.getData("text/plain"),
                );
                if (row && row.stage !== stage) save({ ...row, stage });
              }}
            >
              <h2 className="mb-4 flex items-center justify-between px-1 text-sm font-semibold text-[#172536]">
                {stage}
                <span className="rounded-full bg-[#253b53] px-2 py-0.5 text-xs text-white">
                  {rows.length}
                </span>
              </h2>
              {!rows.length && (
                <div className="rounded-lg border border-dashed border-slate-300 p-5 text-center text-xs text-slate-500">
                  {busy ? "Loading…" : "No jobs"}
                </div>
              )}
              {rows.map((j) => (
                <button
                  key={j.id}
                  draggable
                  disabled={busy}
                  onDragStart={(e) =>
                    e.dataTransfer.setData("text/plain", j.id)
                  }
                  onClick={() => open(j)}
                  className="mb-3 block w-full cursor-grab rounded-xl border border-[#dfe5ec] bg-white p-4 text-left text-xs text-[#456079] shadow-sm hover:border-teal-600"
                >
                  <span className="flex items-center justify-between">
                    <GripVertical size={14} />
                    {code(j)}
                    <b
                      className={
                        ["Urgent", "High"].includes(j.priority)
                          ? "text-red-600"
                          : "text-teal-700"
                      }
                    >
                      {j.priority}
                    </b>
                  </span>
                  <strong className="mt-3 block break-words text-base text-[#122033]">
                    {j.title}
                  </strong>
                  {j.company_name}
                  <span className="my-3 block truncate">{j.skills}</span>
                  <span className="flex items-center gap-1 border-t pt-3">
                    <Users size={14} />
                    {j.candidates.length} candidates · {joined(j)}/{j.headcount}{" "}
                    filled
                  </span>
                  <span className="mt-2 block">
                    Feasible · {j.feasibility} ·{" "}
                    {Math.floor(
                      (Date.now() - Date.parse(j.stage_since)) / 86400000,
                    )}
                    d in stage
                  </span>
                  {j.submission_deadline && (
                    <span
                      className={
                        "mt-2 block " + (overdue(j) ? "text-red-600" : "")
                      }
                    >
                      <CalendarDays className="inline" size={14} /> Due{" "}
                      {j.submission_deadline}
                    </span>
                  )}
                  {j.follow_up && (
                    <span className="mt-2 block">Follow up {j.follow_up}</span>
                  )}
                </button>
              ))}
            </section>
          );
        })}
      </div>
      {job && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40">
          <form
            role="dialog"
            aria-label="Job details"
            onSubmit={(e) => {
              e.preventDefault();
              save(job);
            }}
            className="flex h-full w-full max-w-2xl flex-col gap-4 bg-white p-5 shadow-xl"
          >
            <header className="flex justify-between font-bold">
              {job.id ? job.title + " · " + code(job) : "New job"}
              <button
                type="button"
                disabled={busy}
                aria-label="Close"
                onClick={() => open(null)}
              >
                <X />
              </button>
            </header>
            <div className="flex gap-3 overflow-auto">
              {(job.id
                ? ["Overview", "Candidates", "Notes", "Activity"]
                : ["Overview", "Notes"]
              ).map((t) => (
                <button
                  type="button"
                  key={t}
                  className={
                    tab === t ? "border-b-2 border-teal-700 text-teal-700" : ""
                  }
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto text-sm">
              {job.id && tab === "Candidates" && (
                <div>
                  <Suggestions
                    key={job.id}
                    job={job}
                    token={token}
                    preview={setPreview}
                    shortlist={(c) =>
                      change("candidates", [
                        ...job.candidates,
                        { id: c.id, name: c.name, status: "Shortlisted" },
                      ])
                    }
                  />
                </div>
              )}
              {tab === "Overview" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {fields.map(([key, label, type]) => {
                    const props = {
                      className: input,
                      value: job[key] ?? "",
                      onChange: (e) =>
                        change(
                          key,
                          e.target.value || (type === "date" ? null : ""),
                        ),
                    };
                    return (
                      <label className="flex flex-col gap-1" key={key}>
                        {label}
                        {Array.isArray(type) ? (
                          <select {...props}>{options(type)}</select>
                        ) : (
                          <input
                            {...props}
                            required={["title", "company_name"].includes(key)}
                            type={type || "text"}
                            min={1}
                          />
                        )}
                      </label>
                    );
                  })}
                  <label className="flex flex-col sm:col-span-2">
                    Job description
                    <textarea
                      rows={5}
                      className={input}
                      value={job.job_description || ""}
                      onChange={(e) =>
                        change("job_description", e.target.value)
                      }
                    />
                  </label>
                </div>
              )}
              {tab === "Candidates" && (
                <>
                  <p className="mb-3">
                    {joined(job)} / {job.headcount} joined ·{" "}
                    <Link
                      className="text-teal-700 underline"
                      to="/dashboard/superadmin/candidates"
                      target="_blank"
                    >
                      Add in Candidate Pool
                    </Link>{" "}
                    <button type="button" onClick={() => setPool(null)}>
                      ↻ Refresh pool
                    </button>
                  </p>
                  {job.candidates.map((c) => {
                    const edit = (patch) =>
                      change(
                        "candidates",
                        job.candidates.map((x) =>
                          x === c ? { ...c, ...patch } : x,
                        ),
                      );
                    return (
                      <div
                        key={c.id}
                        className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-3"
                      >
                        <b>{c.name}</b>
                        <select
                          className={input}
                          value={c.status}
                          onChange={(e) =>
                            edit({
                              status: e.target.value,
                              ...(e.target.value === "Submitted"
                                ? { submitted: today() }
                                : {}),
                            })
                          }
                        >
                          {options([
                            "Shortlisted",
                            "Submitted",
                            "Interviewing",
                            "Selected",
                            "Joined",
                            "Rejected",
                          ])}
                        </select>
                        <button type="button" onClick={() => setPreview(c)}>
                          Resume
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            change(
                              "candidates",
                              job.candidates.filter((x) => x !== c),
                            )
                          }
                        >
                          Unlink
                        </button>
                        {c.submitted && <span>Submitted {c.submitted}</span>}
                        {c.status === "Rejected" && (
                          <input
                            className={input}
                            placeholder="Rejection reason"
                            value={c.reason || ""}
                            onChange={(e) => edit({ reason: e.target.value })}
                          />
                        )}
                      </div>
                    );
                  })}
                  <input
                    className={input + " w-full"}
                    placeholder="Manual search · type at least two characters"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {!manualSearch
                    ? null
                    : !pool
                      ? "Loading candidates…"
                      : !matches.length
                        ? "No matching candidates"
                        : matches.map((c) => (
                            <button
                              type="button"
                              className="block w-full border-b py-3 text-left"
                              key={c.id}
                              onClick={() =>
                                change("candidates", [
                                  ...job.candidates,
                                  {
                                    id: c.id,
                                    name:
                                      c.candidate_name ||
                                      c.candidate_email ||
                                      c.id,
                                    status: "Shortlisted",
                                  },
                                ])
                              }
                            >
                              + {c.candidate_name} · {c.candidate_email}
                            </button>
                          ))}
                </>
              )}
              {tab === "Notes" && (
                <textarea
                  className={input + " w-full"}
                  rows={4}
                  placeholder="Add a private note"
                  value={job.note || ""}
                  onChange={(e) => change("note", e.target.value)}
                />
              )}
              {["Notes", "Activity"].includes(tab) &&
                job.history
                  ?.slice()
                  .reverse()
                  .map(
                    (h) =>
                      (tab === "Activity" || h.note) && (
                        <div key={h.at} className="border-b py-3">
                          <small>
                            {new Date(h.at).toLocaleString()} · {h.actor}
                          </small>
                          <p>{h.action}</p>
                          <p className="whitespace-pre-wrap">{h.note}</p>
                        </div>
                      ),
                  )}
            </div>
            {warning}
            <footer className="flex items-center justify-between gap-2 border-t pt-3">
              {job.id && (
                <Link
                  className="text-sm text-teal-700"
                  to="/dashboard/superadmin/requisitions"
                  state={{
                    trackerDraft: {
                      client_request_id: job.id,
                      ...Object.fromEntries(
                        publicFields.map((k) => [k, job[k] ?? ""]),
                      ),
                    },
                  }}
                >
                  Review for publication →
                </Link>
              )}
              <button disabled={busy} className={primary}>
                Save job
              </button>
            </footer>
          </form>
        </div>
      )}
      {preview && (
        <ResumePreviewModal
          token={token}
          candidateId={preview.id}
          filename={preview.filename || preview.name + ".pdf"}
          evidence={preview.evidence}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
