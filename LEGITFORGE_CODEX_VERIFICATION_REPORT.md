# LegitForge Codex verification report

Local repair and verification on 22 October 2026. Workspace: `E:\IMP PROJECT 2\legit forge\web`; branch `main-exh9xw`, baseline HEAD `5337c08`. The worktree already contained extensive uncommitted implementation when this repair began. Nothing was reset, committed, pushed, deployed, restarted, booked, paid, or sent to a live WhatsApp number.

## Result

The assistant has substantial locally working functionality. Controlled production rollout is **not yet authorized or proven safe for real clients**: the verified local code is not the deployed bundle, D1 migration `0023_privacy_erasure.sql` is pending, the local Baileys listener was unavailable at the last check, and no non-team real-phone acceptance test has established outbound delivery. HTTP 200 from the webhook is an acknowledgement, not a customer delivery receipt.

The local execution path is WhatsApp → Baileys gateway → signed Worker `/webhook` → Supabase inbound persistence → owner/team or customer identity router → deterministic and AI conversation → Supabase/D1/R2 → outbound gateway send → team alerts/Admin. The Worker acknowledges storage before asynchronous processing completes. Polls from the Cloud API-shaped interface are converted to native Baileys polls, and decoded votes return through the signed webhook. Tests exercise this with mocked transport; phone delivery is unverified.

| Feature | Implemented | Local Test | Deployed | Live Verified | Status | Remaining Action |
|---|---|---|---|---|---|---|
| Welcome, service detection and multi-turn intake | Yes | Miniflare/mock scenarios pass | Exact version unknown | No | Local pass | Non-team phone enquiry from first message |
| Nine configured language modes and switching | Yes | Static text, routing and dialect scenarios pass | Unknown | No | Local pass, output quality partial | Real examples in every mode, including script and memory |
| Voice-note download/transcription/text reply | Yes | Fake media, Groq-key and error tests pass | Unknown | No | Local pass | Real customer audio in supported languages |
| Spoken audio replies | No (`synthesizeSpeech` returns null) | N/A | No evidence | No | Not implemented | Separate design/approval if wanted; no paid TTS enabled |
| Polls, lists, buttons and typed fallback | Yes | Conversion, vote and state tests pass | Gateway version unknown | No | Local pass | Real poll tap through recipient delivery, restart/retry |
| Grounded answers and team-approved knowledge | Yes | Mock AI/knowledge tests pass | Unknown | No | Local pass, knowledge coverage unknown | Review approved facts and production answers |
| Customers, multiple projects and requirements | Yes | D1 isolation/correction tests pass | Migration status for earlier schema requires release review | No | Local pass | Check actual production data/schema before rollout |
| Lead persistence, team alerts and takeover | Yes | Bot/team tests pass | Unknown | No | Local pass | Real alert, take, customer relay, return-to-bot |
| Meeting reservations and Google Calendar | Yes | Mock booking/conflict/cancellation tests pass | Configuration unknown | No | Local pass, integration unknown | Verify OAuth/configuration and authorize one controlled booking |
| Reviewed quotes/PDF and dispatch safeguards | Yes | D1/R2/mock transport tests pass | Unknown | No | Local pass | Apply schema and perform authorized delivery check |
| Admin, owner permissions and AI vault | Yes | Build and focused auth/vault tests pass | Public site exists; exact build unknown | No | Partial | Verify persisted admin actions and deployed permissions |
| Developer Bridge | Yes | Owner isolation/replay/kill-switch tests pass | Unknown | No | Local pass, runner unavailable | Verify runner and owner-only live commands; `/dev fix` locked |
| STOP, DELETE MY DATA, consent and retention | Yes after local repair | Failure/retry/multi-project tests pass | New repair absent | No | Local pass | Apply migration before Worker; controlled privacy rehearsal |
| Follow-ups, campaigns and cost caps | Yes | Mock scheduling/consent/fallback tests pass | Unknown | No | Partial | Verify production schedules, key eligibility and billing |
| Website enquiry, chat and admin visibility | Yes | Mock integration/build pass | Public homepage responds | No | Partial | Trace authorized test enquiry end to end |

## Bugs repaired locally

1. Corrected the voice-media test fixture to provide a `Uint8Array` rather than the wrong `ArrayBuffer` type.
2. The earlier four team-command assertions now pass without weakening the assertions. They were observed during an intermediate uncommitted state; the final policy keeps owner/admin quotation approval separate from sales and publishes only explicitly approved effective rates.
3. Narrowed direct language switching to actual language commands. “Can you make it in Malayalam?” now remains a project question and enters the training review path, rather than silently switching the chat language.
4. Closed a web-admin privilege path: only an owner may edit the `LF-001` founder record and its WhatsApp number; public team order cannot select the owner; founder ID reassignment/deletion is blocked. Added database uniqueness for normalized team WhatsApp numbers.
5. Extended customer erasure across D1 customer/projects/requirements/quotations/meetings, personal audit snapshots, legacy lead audit references, consent evidence, and private quote PDFs. Issued financial totals are retained without customer identity. D1 deletion is transactional; quote-file keys are queued in D1 and retried if R2 fails. Calendar cancellation failure leaves the customer data for retry. A minimal suppression record remains to prevent later marketing re-enrolment. Existing Supabase contact/messages/questions and legacy lead/file erasure remain in the Worker flow.
6. Repaired legacy bot-test isolation: reset now clears Business OS D1 fixture rows between scenarios. Added tests for partial D1/R2/calendar failures, multi-project isolation, owner-edit rules, duplicate phone enforcement, and decrypted Groq vault-key transcription. Unsupported audio MIME types are rejected before provider calls.

## Verification and evidence

- `npx tsc --noEmit`: exit 0.
- `npm run build`: exit 0; 50 static pages generated. OpenNext printed its documented local `DOQueueHandler` warning.
- `npx wrangler deploy --dry-run --outdir .wrangler-dry-run-legitforge --config bot/wrangler.jsonc`: exit 0, approximately 1,414 KiB upload / 360 KiB gzip. No deploy occurred.
- Bot-only recheck: 105 tests, 105 pass, 0 fail/skip, exit 0.
- Final complete `npm run test:backend`: exit 0; **306 tests, 306 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo**; duration 407,055.5302 ms. The sequential run is recorded in `web/audit-evidence/final-backend-sequential.log`.
- An earlier overlapping run had 306 total, 304 pass and 2 reported failures (one parent plus a media test). The underlying failure was a Miniflare `EADDRINUSE` collision with a simultaneous bot run. The clean sequential run above is the final result.
- Remote read-only D1 query found zero missing and zero duplicate team WhatsApp numbers. Wrangler listed only migration `0023_privacy_erasure.sql` as pending. No production D1 write occurred.
- Cloudflare lists Worker deployment `de312ab3-f412-4f87-a633-8ca50d3c45e8`, version `6b659227-7275-4697-b4fb-b24b4ac6a595`, created 22 October 2026 10:35:49 UTC (100% traffic). Metadata does not prove source equality. The current local edits are uncommitted and not in that bundle.
- The local gateway returned `connected: true` earlier in the audit, but port 8790 later refused connections. Its currently running source version and WhatsApp connection cannot be established without a permitted restart/readable process.
- Worker secret names visible remotely: `AI_ENCRYPTION_KEY`, `SUPABASE_SECRET_KEY`, `WA_APP_SECRET`. Vault entries and secret values were not read. Voice transcription can use an active decrypted Groq vault key after an invalid environment key in an isolated test. Calendar OAuth and production AI/provider health remain unverified. The prior report of an exposed legacy Supabase credential remains an unresolved allegation requiring credential-owner review; no value was copied or changed here.

## Source files changed in this local repair

`web/tests/customer-voice-language-polls.test.ts`, `web/tests/bot.test.ts`, `web/tests/privacy-erasure.test.ts`, `web/tests/team-owner-identity.test.ts`, `web/tests/voice-vault.test.ts`, `web/bot/text.ts`, `web/bot/io.ts`, `web/bot/worker.ts`, `web/lib/privacy-erasure.ts`, `web/lib/admin/team-identity.ts`, `web/lib/admin/db.ts`, `web/app/admin/actions.ts`, `web/app/admin/team/[id]/page.tsx`, `web/app/admin/team/page.tsx`, `web/migrations/0023_privacy_erasure.sql`.

Other modified and untracked files in this workspace predated this final repair or were produced during the earlier authorized local audit. All were preserved. A pre-existing `git diff --check` blank-line warning remains in `web/gateway/store.ts`; it did not block TypeScript, build, or Worker bundling.

## Smallest controlled rollout and rollback

No rollout was performed. Before authorizing one, back up D1 and verify the pending migrations and deployed build inventory; review the legacy credential exposure with the credential owner; restore/verify gateway connectivity. Apply the additive D1 migration **before** deploying the matching bot Worker, then publish the matching web/Admin build and gateway only if its changed code is part of the release. Keep a copy of the currently deployed Worker version and gateway revision. On failure, route traffic back to the prior Worker version and restore the prior gateway build; retain the additive schema, and restore D1 from the backup only through a separately reviewed data-recovery procedure. Do not roll back by deleting customer records or reversing migration blindly.

## Real-phone acceptance gate

Use a separate, non-team test number. Confirm a full first-message enquiry, service recognition, all nine language choices and a mid-chat switch with preserved brief; a real voice note and text reply; one native poll tap followed by the correct received reply, including a duplicate/stale tap and gateway reconnect; a second project with isolated memory; approved fact and unknown-price escalation; lead visibility in Admin and team alert; `#CODE take`/reply/`#CODE bot`; a meeting request with a safe unconfigured fallback. A controlled real calendar booking, quote dispatch, payment, and deletion rehearsal each require their own explicit authorization. Inspect sender and recipient evidence, stored state, and delivery outcomes rather than relying on webhook HTTP 200.
