// External, read-only availability probe for status.evstamp.com.
// Runs on GitHub Actions in this public repository, outside Google Cloud.
// Writes status.json, and posts to Telegram when a component changes state.
// Never sends credentials to EVStamp, never touches customer records or vehicles.
import { readFile, writeFile } from "node:fs/promises";

const TIMEOUT_MS = 10_000;
const STATUS_FILE = new URL("../status.json", import.meta.url);

/** Components shown on the page, in order. A check returns "operational", "degraded" or "outage". */
const components = [
  {
    id: "verification",
    name: "Public certificate verification",
    probes: [
      { url: "https://verify.evstamp.com/", expect: (r) => r.status === 200 },
      // Optional: a public synthetic certificate, set as the repository variable VERIFY_FIXTURE_SLUG.
      ...(process.env.VERIFY_FIXTURE_SLUG
        ? [{
            url: `https://api.evstamp.com/v1/verify/${encodeURIComponent(process.env.VERIFY_FIXTURE_SLUG)}`,
            expect: (r) => r.status === 200,
          }]
        : []),
    ],
  },
  {
    id: "api",
    name: "EVStamp API",
    probes: [
      {
        // api.evstamp.com passes only /v1/* to the API (Firebase Hosting rewrite until the edge
        // load balancer is on), so /health answers 404 from Hosting. This public read also
        // exercises the database.
        url: "https://api.evstamp.com/v1/legal-documents?market=US&locale=en",
        expect: (r, body) => r.status === 200 && Array.isArray(body?.data),
        json: true,
      },
    ],
  },
  {
    id: "tesla",
    name: "Tesla Fleet API",
    // Only reported with independent evidence. Without TESLA_STATUS_URL it stays "unknown".
    probes: process.env.TESLA_STATUS_URL
      ? [{ url: process.env.TESLA_STATUS_URL, expect: (r) => r.status === 200 }]
      : [],
  },
];

async function probe({ url, expect, json }) {
  const started = Date.now();
  try {
    const r = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "user-agent": "evstamp-status-monitor" },
    });
    let body = null;
    if (json) body = await r.json().catch(() => null);
    else await r.arrayBuffer().catch(() => null);
    const ms = Date.now() - started;
    return { ok: Boolean(expect(r, body)), ms, code: r.status };
  } catch (e) {
    return { ok: false, ms: Date.now() - started, code: null, error: e?.name ?? "error" };
  }
}

/** Retry once before calling a failure, so one dropped packet does not page anyone. */
async function probeWithRetry(p) {
  const first = await probe(p);
  if (first.ok) return first;
  await new Promise((res) => setTimeout(res, 5_000));
  return probe(p);
}

async function evaluate(c) {
  if (c.probes.length === 0) return { state: "unknown", note: "Not monitored" };
  const results = await Promise.all(c.probes.map(probeWithRetry));
  results.forEach((r, i) => {
    const u = new URL(c.probes[i].url);
    console.log(`${c.id} ${u.host}${u.pathname} -> ${r.code ?? r.error} in ${r.ms} ms${r.ok ? "" : " (failed)"}`);
  });
  const failed = results.filter((r) => !r.ok).length;
  const slow = results.some((r) => r.ok && r.ms > 5_000);
  if (failed === results.length) return { state: "outage" };
  if (failed > 0 || slow) return { state: "degraded" };
  return { state: "operational" };
}

async function readPrevious() {
  try {
    return JSON.parse(await readFile(STATUS_FILE, "utf8"));
  } catch {
    return null;
  }
}

/** Returns true when Telegram accepted the message (or alerts are not configured). Never throws. */
async function notify(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) {
    console.log("Telegram not configured; skipped alert:", text);
    return true;
  }
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) console.log("Telegram alert failed with HTTP", r.status);
    return r.ok;
  } catch (e) {
    console.log("Telegram alert failed:", e?.name ?? "error");
    return false;
  }
}

const LABEL = { operational: "Operational", degraded: "Degraded", outage: "Outage", unknown: "Unknown" };

const previous = await readPrevious();
const now = new Date().toISOString();
const evaluated = [];
for (const c of components) evaluated.push({ id: c.id, name: c.name, ...(await evaluate(c)) });

const changes = evaluated.filter((c) => {
  const before = previous?.components?.find((p) => p.id === c.id)?.state ?? "unknown";
  return before !== c.state;
});

// Alerts that Telegram did not accept earlier are kept in status.json and retried each run.
const pending = Array.isArray(previous?.pendingAlerts) ? [...previous.pendingAlerts] : [];

const isTest = process.env.MONITOR_TEST_ALERT === "true";
if (isTest) {
  await notify(`[TEST] EVStamp status monitor test alert at ${now}. No action needed.`);
} else if (previous && changes.length > 0) {
  // The first run only sets the baseline; later runs alert on real transitions.
  const lines = changes.map((c) => {
    const before = previous.components?.find((p) => p.id === c.id)?.state ?? "unknown";
    return `${c.name}: ${LABEL[before]} -> ${LABEL[c.state]}`;
  });
  const worst = changes.some((c) => c.state === "outage")
    ? "OUTAGE"
    : changes.every((c) => c.state === "operational")
      ? "RECOVERED"
      : "CHANGE";
  pending.push(`EVStamp status ${worst} (${now})\n${lines.join("\n")}\nhttps://status.evstamp.com`);
}

const stillPending = [];
for (const text of pending.slice(-20)) {
  if (!(await notify(text))) stillPending.push(text);
}

const status = { checkedAt: now, components: evaluated };
if (stillPending.length > 0) status.pendingAlerts = stillPending;
await writeFile(STATUS_FILE, JSON.stringify(status, null, 2) + "\n");

// Tell the workflow whether to commit: on a change, a pending-alert change, or as an hourly heartbeat.
const lastCheck = previous?.checkedAt ? Date.parse(previous.checkedAt) : 0;
const heartbeatDue = Date.now() - lastCheck > 55 * 60 * 1000;
const pendingChanged = (previous?.pendingAlerts?.length ?? 0) !== stillPending.length;
const shouldCommit = changes.length > 0 || pendingChanged || heartbeatDue;
if (process.env.GITHUB_OUTPUT) {
  await writeFile(process.env.GITHUB_OUTPUT, `commit=${shouldCommit}\n`, { flag: "a" });
}

console.log(JSON.stringify(status));
