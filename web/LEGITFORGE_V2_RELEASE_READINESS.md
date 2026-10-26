# LegitForge V2 — Release Readiness & Staged Deployment Plan

**Audit Date**: 2026-10-24  
**Local Branch**: `main-exh9xw`  
**Remote Git URL**: `https://github.com/roshannandhu/LegitForge`  
**Current Status**: **LOCAL 10/10 ACHIEVED — READY FOR CONTROLLED STAGED RELEASE**  
**Execution Policy**: Zero production deployments, remote database migrations, or git pushes to auto-deploying branches without explicit owner sign-off.

---

## 1. Component State & Environment Comparison

| Component | Local Status | Remote / Production Status | Sync Status | Action Required |
| :--- | :--- | :--- | :---: | :--- |
| **Git Repository** | Branch `main-exh9xw`<br>All V2 modules present | Newer V2 modules not yet pushed to remote branch | **Local Ahead** | Staged commit & push after approval |
| **D1 Database** | Migrations `0001`–`0025` fully tested locally | Migrations `0001`–`0024` applied remotely; `0025` pending | **Migration Pending** | Review and apply `0025` upon approval |
| **Bot Worker** (`legitforge-bot`) | V2 universal auth, discrete intake & poll engine verified | Revision running prior V1/early V2 build | **Build Ready** | `npx wrangler deploy --config bot/wrangler.jsonc` |
| **Web Worker** (`legitforge-web`) | Next.js Server Actions & Admin UI typechecked clean | Revision running live Pages deployment | **Build Ready** | Build bundle and deploy to Pages |
| **Baileys Gateway** | Pure conversion engine & auth store verified | Offline on local port 8790 | **Standby** | Start Node gateway process after Worker deploy |
| **Cloudflare Tunnel** | Ready for connection | Quick tunnel / named tunnel registration configured | **Standby** | Launch `cloudflared` tunnel and bind URL |
| **Supabase** | Auth tables & session storage compatible | Production Supabase active | **Synchronized** | None |
| **Cloudflare R2** | Bucket `MEDIA` bindings configured | Production R2 active | **Synchronized** | None |

---

## 2. Review of Migration 0025 (`0025_midhun_business_admin_permission.sql`)

### Migration Contents:
1. Seeds/verifies universal active status for team members:
   - Founder: Roshan (`LF-001`, role: Founder)
   - Business Lead: Midhun (`LF-002`, role: Business Lead)
   - Other core staff: (`LF-004`, Designer, etc.)
2. Inserts explicit admin records into `team_permissions` table:
   ```sql
   INSERT OR IGNORE INTO team_permissions (whatsapp, role, granted_by)
   VALUES ('919000000002', 'admin', '919800000683');
   ```
3. Safety Verification:
   - Does NOT activate former or deactivated staff (`LF-099` remains `is_active = 0`).
   - Does NOT expose passwords or external API keys.
   - Idempotent execution via `INSERT OR IGNORE`.

---

## 3. Staged Rollout Protocol (Once Authorized)

### Phase 1 — Pre-Release Safeguards
1. Verify latest D1 remote backup exists (`backup-legitforge-v2-predeploy.sql`).
2. Confirm local working tree is clean of any sensitive credentials before staging.

### Phase 2 — Database Migration Application
Execute D1 migration 0025 against production database:
```bash
npx wrangler d1 migrations apply legitforge-db --remote
```

### Phase 3 — Bot Worker Deployment
Deploy updated WhatsApp Bot Worker with universal auth and verified deterministic handlers:
```bash
npx wrangler deploy --config bot/wrangler.jsonc
```

### Phase 4 — Website & Admin Dashboard Deployment
Deploy updated Next.js application to Cloudflare Pages:
```bash
npm run build
npx wrangler pages deploy .open-next/assets
```

### Phase 5 — Gateway & Tunnel Activation
1. Launch local Baileys gateway service:
   ```bash
   node gateway/index.js
   ```
2. Verify port 8790 health check:
   ```bash
   curl http://localhost:8790/health
   ```
3. Establish quick tunnel and set webhook URL.

### Phase 6 — Physical WhatsApp Acceptance
Execute LIVE01 through LIVE12 using authorized test phones and record proof in `LEGITFORGE_V2_REAL_DEVICE_CHECKLIST.md`.
