"use strict";

function createReviewFeedback({ key, endpoint, onChange, onSync }) {
  const fields = ["note", "colour"];
  const entries = new Map();
  const inFlight = new Map();
  const checkedAt = new Map();
  const notifiedRetry = new Set();
  let retryTimer;

  try {
    for (const [idField, entry] of Object.entries(JSON.parse(localStorage.getItem(key) || "{}"))) {
      entries.set(idField, entry);
    }
  } catch {}

  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    } catch {}
  }

  function change(idField, entry) {
    entries.set(idField, entry);
    persist();
    onChange(idField.split(":")[1]);
  }

  async function request(idField, record) {
    const [field, id] = idField.split(":");
    const url = new URL(endpoint + "-" + field + "-" + encodeURIComponent(id));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      if (!record) url.searchParams.set("t", String(Date.now()));
      const response = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
        ...(record && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(record)
        })
      });
      if (!record && response.status === 404) return null;
      if (!response.ok) throw new Error("Feedback store " + response.status);
      if (record) return null;
      const body = await response.text();
      if (!body.trim()) return null;
      const remote = JSON.parse(body);
      const type = field === "note" ? "string" : "boolean";
      if (!remote || typeof remote.v !== type || !Number.isFinite(remote.t)) {
        throw new Error("Invalid feedback record");
      }
      return remote;
    } finally {
      clearTimeout(timer);
    }
  }

  function sync(idField, force = false) {
    if (!endpoint) return Promise.resolve();
    if (inFlight.has(idField)) return inFlight.get(idField);
    if (!entries.get(idField)?.pending && !force && Date.now() - checkedAt.get(idField) < 12000) {
      return Promise.resolve();
    }

    const [field, id] = idField.split(":");
    let sent;
    let failed = false;
    const task = (async () => {
      try {
        const remote = await request(idField);
        const local = entries.get(idField);
        checkedAt.set(idField, Date.now());
        if (remote && (!local || remote.t > local.record.t)) {
          change(idField, { record: remote, pending: false });
          if (local?.pending) onSync(id, field, "newer");
          notifiedRetry.delete(idField);
          return;
        }
        if (!local?.pending) return;

        sent = local;
        if (!remote || remote.t !== sent.record.t || remote.v !== sent.record.v) {
          await request(idField, sent.record);
        }
        if (entries.get(idField) === sent) {
          change(idField, { record: sent.record, pending: false });
          notifiedRetry.delete(idField);
          onSync(id, field, "saved");
        }
      } catch {
        failed = true;
        if (entries.get(idField)?.pending && !notifiedRetry.has(idField)) {
          notifiedRetry.add(idField);
          onSync(id, field, "retry");
        }
      } finally {
        inFlight.delete(idField);
        if (entries.get(idField)?.pending) {
          if (failed) {
            clearTimeout(retryTimer);
            retryTimer = setTimeout(flush, 8000);
          } else {
            void sync(idField, true);
          }
        }
      }
    })();

    inFlight.set(idField, task);
    return task;
  }

  function get(id, field) {
    return entries.get(field + ":" + id)?.record?.v ?? (field === "note" ? "" : false);
  }

  function set(id, field, value) {
    const idField = field + ":" + id;
    if (get(id, field) === value) return false;
    const previous = entries.get(idField)?.record?.t || 0;
    change(idField, {
      record: { v: value, t: Math.max(Date.now(), previous + 1) },
      pending: Boolean(endpoint)
    });
    if (endpoint) void sync(idField, true);
    else onSync(id, field, "local");
    return true;
  }

  function refresh(id, force) {
    return Promise.all(fields.map(field => sync(field + ":" + id, force)));
  }

  function flush() {
    for (const [idField, entry] of entries) {
      if (entry.pending) void sync(idField, true);
    }
  }

  window.addEventListener("online", flush);
  flush();
  return { get, set, refresh, flush };
}
