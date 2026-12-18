import { useEffect, useState } from "react";
import { request } from "../../api/client";
import { validatePhone } from "../../utils/phoneValidation";

const endpoint = "/api/superadmin/candidate-pool";
const fields = {
  name: "Name",
  email: "Email",
  phone: "Phone",
  title: "Title",
  skills: "Skills",
  summary: "Summary",
  vendor_name: "Channel / vendor",
};

// Bound in-flight multipart requests regardless of batch size.
async function processQueue(items, work, cancelled = () => false) {
  const queue = items.slice();
  async function worker() {
    while (queue.length && !cancelled()) await work(queue.shift());
  }
  await Promise.all(Array.from({ length: 3 }, worker));
}

export default function ResumeBatch({
  files,
  token,
  candidates,
  vendor,
  close,
  refresh,
  saving,
  setSaving,
}) {
  const [rows, setRows] = useState(() =>
    files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      profile: { vendor_name: vendor },
      state: "Queued",
    })),
  );
  const [filter, setFilter] = useState(false);
  function patch(id, changes) {
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...changes } : row)),
    );
  }
  async function read(row) {
    const { file, id } = row;
    if (
      !file.size ||
      file.size > 4000000 ||
      !/\.(pdf|docx?)$/i.test(file.name)
    ) {
      patch(id, {
        state: "Invalid",
        error: "Choose a non-empty PDF, DOCX or DOC up to 4 MB.",
      });
      return;
    }
    patch(id, { state: "Reading", error: "" });
    const body = new FormData();
    body.append("resume", file);
    try {
      const profile = await request(endpoint + "/preview", {
        method: "POST",
        token,
        body,
        timeout: 30000,
      });
      patch(id, { state: "Reviewed", profile: { ...row.profile, ...profile } });
    } catch (err) {
      patch(id, {
        state: "Failed",
        error: err.message || "Could not read resume.",
      });
    }
  }
  useEffect(() => {
    let stopped = false;
    const timer = setTimeout(() => processQueue(rows, read, () => stopped), 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // Each modal owns a single, immutable selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const seen = new Set(
    candidates.map((c) => c.candidate_email?.trim().toLowerCase()),
  );
  const saved = rows.filter((r) => r.state === "Saved");
  saved.forEach((r) => seen.add(r.profile.email.trim().toLowerCase()));
  const reading = rows.filter((r) =>
    ["Queued", "Reading"].includes(r.state),
  ).length;
  const review = rows.map((row) => {
    const { profile, state } = row;
    const email = profile.email?.trim().toLowerCase();
    let issue = "";
    if (state === "Reviewed") {
      if (!profile.name?.trim()) issue = "Name required";
      else if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        issue = "Valid email required";
      else if (seen.has(email)) issue = "Duplicate email";
      else if (
        profile.phone &&
        validatePhone(profile.phone, { required: false })
      )
        issue = "Check phone";
      else seen.add(email);
    }
    return { ...row, issue, ready: state === "Reviewed" && !issue };
  });
  const ready = review.filter((r) => r.ready);
  const attention = review.filter((r) => r.issue || r.error);
  async function save() {
    setSaving(true);
    try {
      await processQueue(ready, async (row) => {
        patch(row.id, { state: "Saving", error: "" });
        const body = new FormData();
        for (const key of Object.keys(fields))
          body.append(key, row.profile[key]?.trim() || "");
        body.append("resume", row.file);
        body.append("import_id", row.id);
        try {
          const result = await request(endpoint, {
            method: "POST",
            token,
            body,
            timeout: 90000,
          });
          if (!result?.candidate_id)
            throw new Error("Save could not be confirmed.");
          patch(row.id, { state: "Saved" });
        } catch (err) {
          patch(row.id, {
            state: "Reviewed",
            error: err.message || "Save failed. Retry this file.",
          });
        }
      });
      await refresh();
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div className="px-6 py-3 border-b bg-teal-50 text-sm text-teal-900">
        <p role="status">
          {rows.length} files · {reading} pending · {ready.length} ready ·{" "}
          {saved.length} saved
        </p>
        <progress
          className="w-full accent-teal-700"
          max={rows.length || 1}
          value={saving ? saved.length : rows.length - reading}
        />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={filter}
            onChange={(e) => setFilter(e.target.checked)}
          />{" "}
          Needs attention ({attention.length})
        </label>
      </div>
      <div className="min-h-0 overflow-y-auto divide-y divide-slate-200 px-5 text-xs">
        {(filter ? attention : review).map((row) => (
          <div className="py-3" key={row.id}>
            <div className="flex items-center justify-between gap-2">
              <strong className="truncate" title={row.file.name}>
                {row.file.name}
              </strong>
              <span
                className={
                  row.ready || row.state === "Saved"
                    ? "text-teal-700"
                    : "text-slate-600"
                }
              >
                {row.ready ? "Ready" : row.issue || row.state}
              </span>
              {!saving && !["Queued", "Reading", "Saved"].includes(row.state) && (
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) => prev.filter((r) => r.id !== row.id))
                  }
                >
                  Remove
                </button>
              )}
            </div>
            {row.error && <p className="text-red-700">{row.error}</p>}
            {row.state === "Failed" && (
              <button
                type="button"
                disabled={saving || !!reading}
                onClick={() => read(row)}
                className="text-teal-800 underline"
              >
                Retry reading
              </button>
            )}
            {row.state === "Reviewed" && (
              <details open={!!row.issue || !!row.error}>
                <summary className="cursor-pointer py-1 text-slate-600">
                  {row.profile.name} · {row.profile.email} · Edit
                </summary>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {Object.entries(fields).map(([key, label]) => (
                    <label key={key}>
                      {label}
                      <input
                        disabled={saving}
                        className="mt-1 block w-full rounded-lg border p-2"
                        value={row.profile[key] || ""}
                        onChange={(e) =>
                          patch(row.id, {
                            profile: { ...row.profile, [key]: e.target.value },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </details>
            )}
          </div>
        ))}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
        <button type="button" disabled={saving} onClick={close}>
          {saved.length ? "Done" : "Cancel"}
        </button>
        <button
          type="button"
          className="rounded-xl bg-teal-800 px-4 py-2 text-white disabled:opacity-50"
          disabled={saving || !!reading || !ready.length}
          onClick={save}
        >
          {saving ? "Saving…" : "Add " + ready.length + " to Pool"}
        </button>
      </footer>
    </>
  );
}
