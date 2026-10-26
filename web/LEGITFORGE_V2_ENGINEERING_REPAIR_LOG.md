# LegitForge V2 — Engineering Repair Log

**Date**: 2026-10-24  
**Project**: LegitForge V2  
**Engineering Standard**: ASD-STE100 technical precision; minimal safe interventions; zero regression policy.

---

### Defect 1 — Universal Team Authorization & Role Decoupling
- **Symptom**: Business Admin AI access was restricted to hardcoded `LF-002` (Midhun) or founder, while active verified staff with other titles (Designer, Sales, Developer) were rejected.
- **Reproduction**: Synthetic staff accounts for Designer (`LF-004`) and Business Lead sent operational commands; rejected with ⛔.
- **Root Cause**: Hardcoded phone and ID checks in `bot/team-commands.ts` and `bot/owner-assistant.ts` coupled with website visibility (`is_published`).
- **Changed Files**:
  - `bot/team-commands.ts`
  - `bot/team-identity.ts`
  - `bot/owner-assistant.ts`
  - `bot/dev-bridge.ts`
  - `app/admin/team/page.tsx`
  - `app/admin/actions.ts`
- **Verification**: `tests/v2-acceptance-matrix.test.ts` (Part 8), `tests/team-owner-identity.test.ts`.
- **Regression Result**: 20/20 AUTH tests passing. Universal staff access active regardless of job title or public website card visibility.

---

### Defect 2 — Business Data Mutations Lacked Confirmed Persistence
- **Symptom**: Admin AI replied with success messages for working hours and package status updates without transactionally mutating D1 database records or logging audit trails.
- **Reproduction**: Admin sent `"Update company working hours to Mon-Sat 9 AM to 8 PM"`; DB was not updated.
- **Root Cause**: Missing parameterized transactional handlers and pending action confirmation states in `lib/business-admin.ts` and `bot/owner-assistant.ts`.
- **Changed Files**:
  - `lib/business-admin.ts` (Added `updateCompanyWorkingHours`, `updateCompanyDescription`, `publishServicePackage`, `unpublishServicePackage`, `createDraftServicePackage`, `assignLeadToStaff` with `audit_events` logging).
  - `bot/owner-assistant.ts` (Expanded `pending_action` confirmation handler and command parsing).
- **Verification**: `tests/master-acceptance-evaluation.test.ts` (ADMIN01–ADMIN20 and DATA01–DATA35).
- **Regression Result**: 35/35 DATA mutation tests passing with read-back verification.

---

### Defect 3 — Meeting Request Regex Collision with Pending Query
- **Symptom**: Customer sending `"Can we have a meeting today within 1 hour?"` received a list of existing pending meetings instead of triggering urgent callback creation.
- **Reproduction**: Inbound urgent meeting creation prompt matched `PENDING_MEETINGS_RE`.
- **Root Cause**: Regex `/\b(?:pending|upcoming|today's)?\s*(?:meetings?|appointments?)\b/i` had an optional modifier, allowing bare keyword `"meeting"` to trigger the query handler.
- **Changed Files**:
  - `bot/owner-assistant.ts`
- **Verification**: Required explicit query verbs (`show|list|what are|pending|upcoming`).
- **Regression Result**: Urgent meeting creation and pending meeting query now cleanly separated without collision.

---

### Defect 4 — Standalone Negation Swallowing Feature Exclusions
- **Symptom**: Customer sending `"No online payment."` received `"Sure, let us continue here."`, and the payment gateway exclusion was never stored.
- **Reproduction**: Turn 6 in multi-turn customer session; requirements recap omitted payment gateway status.
- **Root Cause**: `NEGATE_RE = /^(no|nah|nope|illa|nahi|na|beda|vendam)\b/i` matched any string starting with `"No"`, returning early before requirements extraction.
- **Changed Files**:
  - `bot/worker.ts`
- **Verification**: Guarded `NEGATE_RE` with `!/\b(?:payment|gateway|online|domain|hosting|seo|pages?|ecommerce)\b/i`.
- **Regression Result**: `"No online payment."` correctly resolves to `payment_gateway = 'false'`, while standalone `"No"` triggers conversational acknowledgment.

---

### Defect 5 — Early Onboarding Price Inquiry Dropped when AI Unavailable
- **Symptom**: If Groq or Gemini returned an HTTP error or quota limit, asking `"How much?"` mid-intake was stored as the client's timeline.
- **Reproduction**: Simulated AI 500 during step `timeline`; customer asked `"How much?"`.
- **Root Cause**: `PRICE_ASK` check was situated after `this.ai()` extraction and only checked under `step === 'done'`.
- **Changed Files**:
  - `bot/worker.ts` (Added deterministic `PRICE_ASK` fast-path check in `field(text)`).
- **Verification**: `master-acceptance-evaluation.test.ts` Turn 7.
- **Regression Result**: Promptly escalates and offers short call / fixed written quote with call buttons (`t(lang, 'price')`) with zero data corruption.

---

### Defect 6 — Requirement Keywords Stored as Customer Name
- **Symptom**: In multi-turn sessions where customer sent `"Basic SEO."` while at step `name`, `"Basic SEO."` was stored in `c.fields.name`.
- **Reproduction**: Turn 5 in Customer Journey 1.
- **Root Cause**: `field(text)` assigned `c.fields[step] = text` without checking if `step === 'name'` contained technical requirement keywords or if `c.profile_name` was already available.
- **Changed Files**:
  - `bot/worker.ts`
- **Verification**: Initialized `c.fields.name` from `c.profile_name` and guarded `step === 'name'` from saving messages with requirement terms.
- **Regression Result**: Customer name preserved cleanly as `"Ramesh"`; SEO preserved as `seo_scope = 'basic'`.

---

### Defect 7 — Discrete Requirements Dropped when AI Offline
- **Symptom**: `page_count`, `site_goal`, `seo_scope`, and `payment_gateway` were only assigned inside `if (x) { ... }`, failing to persist if AI call failed.
- **Reproduction**: Offline test with `x === null`; fields remained undefined.
- **Root Cause**: Dependency on AI extraction object `x` for deterministic short inputs.
- **Changed Files**:
  - `bot/worker.ts` (Assigned short inputs directly to `c.fields` inside the deterministic `shortInputs` loop in `runClient`).
- **Verification**: All 6 facts verified in `formatProjectMemory`.
- **Regression Result**: 100% deterministic requirement capture without AI provider dependency.

---

### Defect 8 — Next.js Server Action Return Type Mismatch
- **Symptom**: `tsc --noEmit` failed with TS2322 in `app/admin/team/page.tsx`: `Type '() => Promise<FormState>' is not assignable to type 'void | Promise<void>'`.
- **Reproduction**: `npx tsc --noEmit` on `app/admin/team/page.tsx`.
- **Root Cause**: `activateMemberAction` returned `Promise<FormState>` while bound directly to `<form action={...}>`.
- **Changed Files**:
  - `app/admin/actions.ts`
- **Verification**: Updated return type to `Promise<void>`, matching `publishMemberAction`.
- **Regression Result**: TypeScript build clean with zero errors.

---

### Defect 9 — Missing Properties on Worker Fields Interface
- **Symptom**: `tsc --noEmit` failed with TS2339: `Property 'page_count' does not exist on type 'Fields'`.
- **Reproduction**: `npx tsc --noEmit` on `bot/worker.ts`.
- **Root Cause**: `page_count`, `site_goal`, `seo_scope`, and `payment_gateway` were missing from `interface Fields`.
- **Changed Files**:
  - `bot/worker.ts`
- **Verification**: Declared optional string properties on `interface Fields`.
- **Regression Result**: Clean type check across all worker modules.

---

### Defect 10 — Tamil vs Malayalam Script Detection Ordering
- **Symptom**: `detectDialectSwitch` misclassified pure Tamil text as Malayalam.
- **Reproduction**: Sample `"தமிழில் பேசுங்கள்"` matched Malayalam script regex first.
- **Root Cause**: Malayalam script block was evaluated before Tamil script block.
- **Changed Files**:
  - `bot/conversation.ts`
- **Verification**: Re-ordered Tamil script check (`[\u0B80-\u0BFF]`) before Malayalam script check.
- **Regression Result**: All 9 dialect triggers resolve to their exact corresponding language codes.
