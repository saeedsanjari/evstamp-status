# Production checks for status.evstamp.com

`.github/workflows/monitor.yml` runs every 10 minutes on GitHub Actions (free for this public repo,
outside Google Cloud). `monitor/check.mjs` probes public, read-only endpoints, writes `status.json`
on a state change or as an hourly heartbeat, and posts state changes to Telegram. The page reads
`status.json`; data older than 90 minutes shows as Unknown, never as Operational.

| Component | Check |
|---|---|
| Public certificate verification | `https://verify.evstamp.com/` answers 200; plus `GET https://api.evstamp.com/v1/verify/<slug>` when the repository variable `VERIFY_FIXTURE_SLUG` names a public synthetic certificate |
| EVStamp API | `GET https://api.evstamp.com/v1/legal-documents?market=US&locale=en` answers 200 with a `data` list (api.evstamp.com only forwards `/v1/*` to the API, so `/health` is not reachable from outside) |
| Tesla Fleet API | Not monitored unless the repository variable `TESLA_STATUS_URL` is set to an independent public check |

A failed probe is retried once after 5 seconds. All probes failing is Outage; some failing, or a
response slower than 5 seconds, is Degraded.

## Setup (repository owner)
1. Settings > Secrets and variables > Actions > Secrets: add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`
   (the EVstamp on-call group). Without them the monitor runs and skips alerts.
2. Optional variables: `VERIFY_FIXTURE_SLUG`, `TESLA_STATUS_URL`.
3. Actions > Production checks > Run workflow with "Send a labeled TEST alert" ticked; confirm the
   message arrives in the group.

GitHub may delay scheduled runs by several minutes, so this is a status signal, not a paging
guarantee for the on-call response time.
