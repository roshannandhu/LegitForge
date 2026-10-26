# LegitForge V2 — Real-Device Physical WhatsApp Acceptance Checklist

> [!IMPORTANT]
> **SAFETY GATE NOTICE**: Real physical WhatsApp testing involves external network transmissions to physical phones.
> In accordance with non-negotiable project instructions, **NO LIVE MESSAGES MAY BE TRANSMITTED WITHOUT EXPLICIT OWNER AUTHORIZATION**.
> Automated integration tests are 100% PASS locally. This checklist defines the exact protocol to execute once live pilot testing is explicitly authorized.

---

## 1. Prerequisites Before Real-Device Pilot
1. **Baileys Gateway State**: Verify gateway process is online on port 8790 (`curl -I http://localhost:8790/health`).
2. **Cloudflare Tunnel**: Verify tunnel URL matches Worker `GATEWAY_URL` secret.
3. **Database Migration 0025**: Must be reviewed and applied to remote D1 before multi-staff admin tests.
4. **Authorized Numbers**:
   - Customer Test Phone: Explicitly designated non-staff phone.
   - Founder Test Phone: `919800000683` (Roshan).
   - Staff Test Phone: `919000000002` (Midhun).
   - Staff Test Phone 2: `919000000003` (Anjali).

---

## 2. Live Acceptance Test Protocols (LIVE01 – LIVE12)

### LIVE01 — Customer Greeting and Native Poll
- **Step 1**: From Customer Test Phone, send: `"Hi"`.
- **Expected Verification**:
  - Response arrives on WhatsApp within 3 seconds.
  - Native WhatsApp Poll appears on device screen with 8 numbered service options.
  - Tap option 1 (`"1. Website"`).
  - State advances; follow-up prompt arrives asking business type.
- **Evidence Fields**:
  - `Customer Phone`: ___________________
  - `Sent WAMID`: ___________________
  - `Poll WAMID`: ___________________
  - `Received Timestamp`: ___________________
  - `D1 Lead ID`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE02 — Structured Requirement Capture
- **Step 1**: Send: `"I run a travel agency. We need a 5-page static website with basic SEO and no online payment."`
- **Expected Verification**:
  - Bot acknowledges requirements in conversational tone.
  - Asks timeline or website references without asking for facts already stated.
  - Admin Dashboard (`/admin/leads`) shows new lead with all 5 captured fields.
- **Evidence Fields**:
  - `D1 lead.message`: ___________________
  - `D1 lead.score`: ___________________
  - `Admin Dashboard UI Screenshot`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE03 — Returning Conversation & Requirement Correction
- **Step 1**: Send: `"Actually make it 7 pages."`
- **Expected Verification**:
  - Bot acknowledges update: `"Got it! I have updated your project requirements..."`.
  - D1 lead updates page count from 5 to 7. Zero duplicate lead records created.
- **Evidence Fields**:
  - `Updated D1 lead`: ___________________
  - `Duplicate Check (Count)`: Expected 1, Actual: ______
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE04 — Audio and Multilingual Handling
- **Step 1**: Send a 10-second voice note in Manglish: `"Njangalkku oru travel agency website venam, 7 pages mathi."`
- **Expected Verification**:
  - Gateway receives audio file and passes to Groq Whisper.
  - Transcription accurately extracts travel agency and 7 pages.
  - Bot responds in Manglish.
- **Evidence Fields**:
  - `Whisper Transcription`: ___________________
  - `Response Language`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE05 — Pricing Accuracy & Consultation
- **Step 1**: Send: `"How much will this cost?"`
- **Expected Verification**:
  - Bot responds: `"Every project gets a fixed written quote after a short call..."`.
  - Interactive buttons appear: `[Yes, arrange a call]` and `[Keep chatting]`.
  - Zero hallucinated prices (₹15,000 / ₹25,000 never appear).
- **Evidence Fields**:
  - `Bot Response Body`: ___________________
  - `Button Message ID`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE06 — Team Notification Dispatch
- **Step 1**: Send: `"Can you send this to your team?"`
- **Expected Verification**:
  - Customer receives: `"I have notified our on-duty team. A team member will reach out to you shortly."`.
  - Staff phone receives alert with `#CODE`, lead summary, and direct link.
- **Evidence Fields**:
  - `Staff Phone Alert Timestamp`: ___________________
  - `Alerted Member WhatsApp`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE07 — Staff Takeover & Reply
- **Step 1**: From Staff Phone, reply: `"#CODE take"`.
- **Step 2**: From Staff Phone, send: `"#CODE Hello, this is Midhun from LegitForge. I saw your brief for the travel agency website."`.
- **Expected Verification**:
  - Customer phone receives Midhun's exact message.
  - Bot suppresses automated answers while human chat is active.
- **Evidence Fields**:
  - `Customer Received Message`: ___________________
  - `Lead Mode in Supabase`: Expected 'human', Actual: ______
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE08 — Urgent Meeting Coordination
- **Step 1**: Customer sends: `"Can we have a meeting today within 1 hour?"`.
- **Expected Verification**:
  - Staff phone receives urgent callback request with interactive buttons: `[I will call now]` `[Busy]`.
  - Staff taps `[I will call now]`.
  - Customer receives verified staff acceptance notification.
- **Evidence Fields**:
  - `Reservation ID`: ___________________
  - `Staff Action WAMID`: ___________________
  - `Customer Notification WAMID`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE09 — Universal Admin AI (Multiple Staff Accounts)
- **Step 1**: From Midhun's phone (`919000000002`), send: `"Hi"`.
- **Step 2**: From Anjali's phone (`919000000003`, hidden from public website), send: `"Hi"`.
- **Expected Verification**:
  - Both staff members receive the full Admin AI operational interface.
  - Access is NOT blocked by job title or `is_published=0`.
- **Evidence Fields**:
  - `Midhun Admin Greeting`: ___________________
  - `Anjali Admin Greeting`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE10 — Confirmed Business-Data Mutation
- **Step 1**: From Staff Phone, send: `"Update company working hours to Mon-Sat 9 AM to 8 PM"`.
- **Step 2**: Bot responds with diff and asks `"confirm"`.
- **Step 3**: Send: `"confirm"`.
- **Expected Verification**:
  - Bot confirms database update.
  - Querying working hours from Customer chat subsequently reports the new hours.
  - `audit_events` table contains mutation record with actor's WhatsApp number.
- **Evidence Fields**:
  - `audit_events row ID`: ___________________
  - `Updated working_hours value`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE11 — Developer Bridge Security & Execution
- **Step 1**: From Founder phone, send: `"/dev status"`.
- **Step 2**: From non-owner staff phone, send: `"/dev status"`.
- **Expected Verification**:
  - Founder receives runner diagnostics with scrubbed environment secrets.
  - Non-owner staff member is rejected with ⛔.
- **Evidence Fields**:
  - `Founder Diagnostic Output`: ___________________
  - `Non-Owner Rejection Message`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL

### LIVE12 — Gateway Offline Truthfulness
- **Step 1**: Safely stop gateway process on local port 8790.
- **Step 2**: Trigger team dispatch.
- **Expected Verification**:
  - Bot Worker logs gateway offline status.
  - Client is told truthfully: `"Your callback request has been logged with our team..."`.
  - ZERO false claims of instant delivery.
- **Evidence Fields**:
  - `Gateway Error Log`: ___________________
  - `Customer Truthful Fallback`: ___________________
  - `Result`: [ ] PASS  [ ] FAIL
