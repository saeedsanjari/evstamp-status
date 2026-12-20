// Renders status.json written by the external monitor (monitor/check.mjs).
// Without fresh data the page keeps showing "Unknown": stale data never reads as operational.
// Re-fetches every 5 minutes and re-checks freshness every minute while the page stays open.
(() => {
  const STALE_MS = 90 * 60 * 1000;
  const LABEL = { operational: "Operational", degraded: "Degraded", outage: "Outage", unknown: "Unknown" };
  let data = null;

  async function load() {
    try {
      const r = await fetch("./status.json", { cache: "no-store" });
      if (r.ok) data = await r.json();
    } catch {
      /* keep the last data; freshness check below turns it Unknown when it expires */
    }
    render();
  }

  function render() {
  if (!data) return;
  const checked = Date.parse(data.checkedAt);
  if (!Number.isFinite(checked)) return;
  const stale = Date.now() - checked > STALE_MS;
  const when = new Date(checked).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  for (const c of data.components ?? []) {
    const li = document.querySelector(`li[data-id="${c.id}"]`);
    const badge = li?.querySelector(".badge");
    if (!badge) continue;
    const state = stale ? "unknown" : (LABEL[c.state] ? c.state : "unknown");
    badge.textContent = c.note && state === "unknown" ? c.note : LABEL[state];
    badge.dataset.state = state;
  }
  const title = document.getElementById("notice-title");
  const text = document.getElementById("notice-text");
  if (stale) {
    document.getElementById("notice").dataset.live = "false";
    title.textContent = "Monitoring data is out of date";
    text.textContent = `Last check ${when}. Current availability is unknown. This does not indicate an outage.`;
    return;
  }
  const states = (data.components ?? []).filter((c) => c.state !== "unknown").map((c) => c.state);
  if (states.includes("outage")) title.textContent = "Some services are unavailable";
  else if (states.includes("degraded")) title.textContent = "Some services are degraded";
  else title.textContent = "Monitored services are operating normally";
  text.textContent = `Last checked ${when}. Checks run about every 10 minutes from outside EVStamp's cloud.`;
  document.getElementById("notice").dataset.live = "true";
  }

  load();
  setInterval(load, 5 * 60 * 1000);
  setInterval(render, 60 * 1000);
})();
