/** LegitForge Developer Bridge — Local Laptop Runner
 *
 * Runs locally on the authorized business owner's Windows laptop.
 * Performs outbound polling against Supabase `settings` for queued tasks.
 *
 * Security & Isolation Guarantees:
 * 1. Zero `--dangerously-skip-permissions` — scoped CLI permissions only.
 * 2. Scrubbed environment — all production deployment secrets removed from child processes.
 * 3. Read-only by default — /dev analyze runs strictly in plan mode (--mode plan).
 * 4. Deterministic tests — /dev test executes npm test suites directly without AI tokens.
 * 5. Scoped local edits — /dev fix prepares local edits and returns git diff for review; never commits, pushes, or deploys.
 * 6. True kill switch — /dev off immediately terminates child processes via taskkill.
 * 7. Customer privacy — phone numbers and emails scrubbed before diagnostic execution.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeDiagnosticInput, type DevSession, type DevTask } from '../bot/dev-bridge';

export const PRODUCTION_SECRETS_BLACKLIST = [
  'SUPABASE_SECRET_KEY',
  'WA_APP_SECRET',
  'WA_ACCESS_TOKEN',
  'AI_ENCRYPTION_KEY',
  'GOOGLE_CLIENT_SECRET',
  'RAZORPAY_KEY_SECRET',
  'CALENDAR_ID',
  'GOOGLE_REFRESH_TOKEN',
];

export const CREDENTIAL_FILES_TO_VAULT = [
  '.env.local',
  '.dev.vars',
  '.env',
  join('gateway', '.env'),
];

const VAULT_PREFIX = 'legitforge-vault-';
const DUMP = /^backup-.*\.sql$/;                                  // production data dumps in the workspace root
const vaultName = (rel: string) => rel.replace(/[\\/]/g, '_');
/** PostgREST filter: settings.value is a text column holding the task's compact JSON (bot/supabase/schema.sql),
 *  so `value->>status` does not apply; match the status text instead. */
const QUEUED = `value=like.*${encodeURIComponent('"status":"queued"')}*`;

/** Move each vaulted file back to its original path; one that exists again is never overwritten (its
 *  copy stays in the vault, with a warning). The emptied vault directory is removed. */
function restoreVault(vaultDir: string, workspaceDir: string): void {
  let kept = 0;
  for (const name of readdirSync(vaultDir)) {
    const rel = CREDENTIAL_FILES_TO_VAULT.find((r) => vaultName(r) === name) ?? (DUMP.test(name) ? name : null);
    try {
      if (!rel) throw new Error('not one of ours');
      copyFileSync(join(vaultDir, name), join(workspaceDir, rel), constants.COPYFILE_EXCL);
      unlinkSync(join(vaultDir, name));
    } catch (e) {
      kept++;
      console.warn(`[vault] Could not restore ${name}, its copy stays in ${vaultDir}:`, e);
    }
  }
  if (!kept) rmSync(vaultDir, { recursive: true, force: true });
}

/** On start: put back what a crashed or killed runner left in TEMP (the workspace then lacks its secrets).
 *  ponytail: one runner per laptop, so every legitforge-vault-* dir is a leftover; Windows can reuse a pid. */
export function restoreLeftoverVaults(workspaceDir: string, tmpRoot: string = tmpdir()): void {
  try {
    for (const d of readdirSync(tmpRoot)) if (d.startsWith(VAULT_PREFIX)) restoreVault(join(tmpRoot, d), workspaceDir);
  } catch (e) {
    console.warn('[vault] Could not check for leftover vaults:', e);
  }
}

// Vaults locked right now, put back on any way out of the process (exit, Ctrl+C, a kill, a crash).
const locked = new Set<ShadowVault>();
let hooked = false;
function hookExit(): void {
  if (hooked) return;
  hooked = true;
  const restore = () => { for (const v of locked) v.unlock(); };
  // A signal or crash handler turns off Node's default of dying: do it ourselves unless another handler
  // (the runner's shutdown()) is in charge of exiting.
  const bye = (ev: string) => (err?: unknown) => {
    restore();
    if (process.listenerCount(ev) > 1) return;
    if (err instanceof Error) console.error(err);
    process.exit(1);
  };
  process.on('exit', restore);
  process.on('SIGINT', bye('SIGINT'));
  process.on('SIGTERM', bye('SIGTERM'));
  process.on('uncaughtException', bye('uncaughtException'));
}

/** Credential file isolation vault: moves secret files outside workspace while child process executes. */
export class ShadowVault {
  private vaultDir: string;
  private workspaceDir: string;

  constructor(workspaceDir: string, tmpRoot: string = tmpdir()) {
    this.workspaceDir = workspaceDir;
    this.vaultDir = join(tmpRoot, `${VAULT_PREFIX}${process.pid}`);
  }

  public lock(workspaceDir: string): void {
    if (!existsSync(this.vaultDir)) {
      try {
        mkdirSync(this.vaultDir, { recursive: true });
      } catch {}
    }
    this.workspaceDir = workspaceDir;
    locked.add(this);
    hookExit();

    const dumps = readdirSync(workspaceDir).filter((f) => DUMP.test(f));
    for (const rel of [...CREDENTIAL_FILES_TO_VAULT, ...dumps]) {
      const full = join(workspaceDir, rel);
      if (existsSync(full)) {
        const dest = join(this.vaultDir, vaultName(rel));
        try {
          copyFileSync(full, dest);
          unlinkSync(full);
        } catch (e) {
          if (existsSync(full)) rmSync(dest, { force: true });   // still in place: no stray copy to trip the restore
          console.warn(`[vault] Could not lock ${rel}:`, e);
        }
      }
    }
  }

  /** Restores from the vault directory itself, so a fresh instance (the runner's shutdown) works too. */
  public unlock(): void {
    locked.delete(this);
    try {
      if (existsSync(this.vaultDir)) restoreVault(this.vaultDir, this.workspaceDir);
    } catch (e) {
      console.warn('[vault] Could not unlock:', e);
    }
  }
}

/** Scrub all production secrets from child process environment. */
export function scrubEnvironment(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = { ...baseEnv };
  for (const key of PRODUCTION_SECRETS_BLACKLIST) {
    delete clean[key];
  }
  clean.LEGITFORGE_DEV_MODE = '1';
  clean.NODE_ENV = 'development';
  return clean;
}

/** Locate the installed Antigravity CLI binary on Windows. */
export function resolveAgyBinary(): string {
  const localApp = process.env.LOCALAPPDATA || 'C:\\Users\\Roshan Raj\\AppData\\Local';
  const defaultPath = join(localApp, 'agy', 'bin', 'agy.exe');
  if (existsSync(defaultPath)) return defaultPath;
  return 'agy'; // fallback to PATH
}

export interface TaskExecutionResult {
  ok: boolean;
  output: string;
  error?: string;
  exitCode?: number | null;
  durationMs: number;
}

export class DevBridgeRunner {
  private activeProcess: ChildProcess | null = null;
  private isKilled = false;
  private readonly workspaceDir: string;
  private readonly agyPath: string;
  private readonly worktreeDir?: string;
  private readonly nowFn: () => number;

  constructor(workspaceDir: string = process.cwd(), agyPath?: string, worktreeDir?: string, nowFn: () => number = () => Date.now()) {
    this.workspaceDir = workspaceDir;
    this.agyPath = agyPath || resolveAgyBinary();
    this.worktreeDir = worktreeDir;
    this.nowFn = nowFn;
  }

  /** Terminate any currently active child process tree immediately. */
  public killCurrentProcess(): void {
    this.isKilled = true;
    if (this.activeProcess && this.activeProcess.pid) {
      const pid = this.activeProcess.pid;
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(pid), '/f', '/t'], { stdio: 'ignore' });
        } else {
          this.activeProcess.kill('SIGTERM');
        }
      } catch (e) {
        console.error(`[dev-bridge-runner] Failed to kill process ${pid}:`, e);
      }
      this.activeProcess = null;
    }
  }

  /** Run a child command with environment scrubbing, timeout, credential file vaulting, and output capture. */
  public async executeCommand(
    command: string,
    args: string[],
    timeoutMs = 60_000
  ): Promise<TaskExecutionResult> {
    const t0 = Date.now();
    this.isKilled = false;

    // Secure all on-disk credential files during agent execution
    const vault = new ShadowVault(this.workspaceDir);
    vault.lock(this.workspaceDir);

    try {
      return await new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let timer: NodeJS.Timeout | null = null;

        const cleanEnv = scrubEnvironment();
        const resolvedCmd = process.platform === 'win32' && command === 'npm' ? 'npm.cmd' : command;
        const child = spawn(resolvedCmd, args, {
          cwd: this.workspaceDir,
          env: cleanEnv,
          shell: false,
        });

        this.activeProcess = child;

        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            this.killCurrentProcess();
            resolve({
              ok: false,
              output: stdout,
              error: `Execution timed out after ${timeoutMs}ms`,
              durationMs: Date.now() - t0,
            });
          }, timeoutMs);
        }

        child.stdout?.on('data', (data) => {
          stdout += data.toString();
          if (stdout.length > 50_000) stdout = stdout.slice(-50_000);
        });

        child.stderr?.on('data', (data) => {
          stderr += data.toString();
          if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
        });

        child.on('error', (err) => {
          if (timer) clearTimeout(timer);
          this.activeProcess = null;
          resolve({
            ok: false,
            output: stdout,
            error: `Process error: ${err.message}`,
            durationMs: Date.now() - t0,
          });
        });

        child.on('close', (code) => {
          if (timer) clearTimeout(timer);
          this.activeProcess = null;
          resolve({
            ok: !this.isKilled && code === 0,
            output: stdout.trim(),
            error: this.isKilled ? 'Cancelled by kill switch' : (code !== 0 ? stderr.trim() || `Process exited with code ${code}` : undefined),
            exitCode: code,
            durationMs: Date.now() - t0,
          });
        });
      });
    } finally {
      vault.unlock();
    }
  }


  /** Run deterministic test suites without AI tokens. */
  public async runTestTask(query: string = 'backend', cwd: string = this.workspaceDir): Promise<TaskExecutionResult> {
    const target = query.toLowerCase().trim();
    let script = 'test:backend';
    if (target.includes('conv') || target.includes('agent')) {
      script = 'test:conversational';
    } else if (target.includes('bridge') || target.includes('dev')) {
      return this.executeCommand('node', ['--import', './tests/runtime.mjs', '--import', 'tsx', '--test', 'tests/dev-bridge.test.ts'], 45_000);
    }
    const resolvedCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    return this.executeCommand(resolvedCmd, ['run', script], 60_000);
  }

  /** Run read-only diagnostic analysis using Antigravity CLI with official sandbox and plan mode. */
  public async runAnalyzeTask(query: string): Promise<TaskExecutionResult> {
    const sanitized = sanitizeDiagnosticInput(query);
    const prompt = `Perform read-only diagnostic investigation of this issue in LegitForge: "${sanitized}". Identify root causes and relevant files without modifying any files.`;
    const args = ['-p', prompt, '--sandbox', '--mode', 'plan', '--effort', 'low', '--print-timeout', '45s'];
    return this.executeCommand(this.agyPath, args, 60_000);
  }

  /** Run local git changes check. */
  public async runChangesTask(): Promise<TaskExecutionResult> {
    const status = await this.executeCommand('git', ['status', '--short'], 15_000);
    const diffStat = await this.executeCommand('git', ['diff', '--stat'], 15_000);
    return {
      ok: status.ok && diffStat.ok,
      output: `*Git Status:*\n${status.output || 'Clean workspace'}\n\n*Diff Summary:*\n${diffStat.output || 'No uncommitted changes'}`,
      durationMs: status.durationMs + diffStat.durationMs,
    };
  }

  /** Execute a scoped local code repair task inside an isolated worktree without pushing or deploying. */
  public async runFixTask(_query: string): Promise<TaskExecutionResult> {
    return {
      ok: false,
      output: '🔒 */dev fix is Disabled*\n\nLocal code modifications are temporarily locked by safety directive until initial read-only tests (`/dev status`, `/dev on`, `/dev analyze`) are verified and approved.',
      error: '/dev fix is locked by owner directive',
      durationMs: 0,
    };
  }

  /** Execute any given DevTask and return formatted WhatsApp result. */
  public async processTask(task: DevTask): Promise<{ status: DevTask['status']; resultText: string }> {
    let res: TaskExecutionResult;

    switch (task.type) {
      case 'test':
        res = await this.runTestTask(task.query);
        break;
      case 'analyze':
        res = await this.runAnalyzeTask(task.query || '');
        break;
      case 'changes':
        res = await this.runChangesTask();
        break;
      case 'fix':
        res = await this.runFixTask(task.query || '');
        break;
      default:
        return {
          status: 'failed',
          resultText: `❌ Unknown task type: ${(task as DevTask).type}`,
        };
    }

    if (this.isKilled) {
      return {
        status: 'cancelled',
        resultText: `🛑 Task [${task.id}] was cancelled by kill switch.`,
      };
    }

    if (res.ok) {
      return {
        status: 'completed',
        resultText: `✅ *Task Completed: [${task.id}]*\n• *Type:* ${task.type.toUpperCase()}\n• *Duration:* ${Math.round(res.durationMs / 1000)}s\n\n${res.output.slice(0, 1500)}`,
      };
    } else {
      return {
        status: 'failed',
        resultText: `❌ *Task Failed: [${task.id}]*\n• *Type:* ${task.type.toUpperCase()}\n• *Error:* ${res.error || 'Execution failure'}\n\n${(res.output || '').slice(0, 800)}`,
      };
    }
  }

  /** Emits a heartbeat to Supabase settings every 30s so Admin knows the runner is active. */
  public async writeHeartbeat(db: { post: (path: string, body: unknown, prefer?: string) => Promise<unknown[]> }): Promise<void> {
    const now = this.nowFn();
    const heartbeat = {
      at: new Date(now).toISOString(),
      hostname: process.env.COMPUTERNAME || process.env.HOSTNAME || 'Windows Laptop',
      pid: process.pid,
      status: this.activeProcess ? 'busy' : 'idle',
    };
    await db.post('settings?on_conflict=key', {
      key: 'dev_runner_heartbeat',
      value: JSON.stringify(heartbeat),
      updated_at: new Date(now).toISOString(),
    }, 'resolution=merge-duplicates,return=minimal').catch(() => {});
  }

  /** Atomic task claim: transitions status from 'queued' to 'investigating'. The PATCH only matches a
   *  row that is still queued, so a task /dev off cancelled meanwhile is not claimed (0 rows). */
  public async claimTask(
    db: { patch: (path: string, body: unknown, prefer?: string) => Promise<unknown[]> },
    task: DevTask
  ): Promise<boolean> {
    const now = this.nowFn();
    const updated = {
      ...task,
      status: 'investigating',
      started_at: new Date(now).toISOString(),
    };
    const res = await db.patch(
      `settings?key=eq.dev_task_${task.id}&${QUEUED}`,
      { value: JSON.stringify(updated), updated_at: new Date(now).toISOString() },
      'return=representation'
    ).catch(() => []);
    return res.length > 0;
  }

  /** Single polling cycle with adaptive backoff and task expiration checks. */
  public async pollOnce(
    db: {
      get: (path: string) => Promise<{ key: string; value: string }[]>;
      post: (path: string, body: unknown, prefer?: string) => Promise<unknown[]>;
      patch: (path: string, body: unknown, prefer?: string) => Promise<unknown[]>;
    },
    onNotifyWhatsApp?: (to: string, text: string) => Promise<void>
  ): Promise<{ hadWork: boolean; sessionActive: boolean }> {
    const now = this.nowFn();
    await this.writeHeartbeat(db);

    // 1. Check session state
    const [sessRow] = await db.get('settings?key=eq.dev_session&select=value').catch(() => []);
    let sessionActive = false;
    if (sessRow?.value) {
      try {
        const sess: DevSession = typeof sessRow.value === 'string' ? JSON.parse(sessRow.value) : sessRow.value;
        sessionActive = sess.status === 'on' && new Date(sess.expires_at).getTime() > now;
      } catch {}
    }

    if (!sessionActive) {
      return { hadWork: false, sessionActive: false };
    }

    // 2. Query queued tasks
    const taskRows = await db.get(`settings?key=like.dev_task_%&${QUEUED}&select=key,value&order=updated_at.asc&limit=10`).catch(() => []);
    let hadWork = false;

    for (const row of taskRows) {
      let task: DevTask;
      try {
        task = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
      } catch {
        continue;
      }

      // Check task expiration (older than 10 minutes)
      const taskAgeMs = now - new Date(task.created_at).getTime();
      if (task.status === 'queued' && taskAgeMs > 10 * 60 * 1000) {
        task.status = 'failed';
        task.error = 'Task expired after 10 minutes in queue';
        await db.post('settings?on_conflict=key', {
          key: row.key,
          value: JSON.stringify(task),
          updated_at: new Date(now).toISOString(),
        }, 'resolution=merge-duplicates,return=minimal').catch(() => {});
        continue;
      }

      if (task.status === 'queued') {
        const claimed = await this.claimTask(db, task);
        if (!claimed) continue;

        hadWork = true;

        // Active kill switch watcher: checks if session was turned OFF while command executes
        let killWatcher: NodeJS.Timeout | null = null;
        killWatcher = setInterval(async () => {
          try {
            const [sessRow] = await db.get('settings?key=eq.dev_session&select=value').catch(() => []);
            if (sessRow?.value) {
              const sess: DevSession = typeof sessRow.value === 'string' ? JSON.parse(sessRow.value) : sessRow.value;
              if (sess.status === 'off') {
                this.killCurrentProcess();
              }
            }
          } catch {}
        }, 1000);

        let result: { status: DevTask['status']; resultText: string };
        try {
          result = await this.processTask(task);
        } finally {
          if (killWatcher) clearInterval(killWatcher);
        }

        task.status = result.status;
        task.result = result.resultText;
        task.completed_at = new Date(now).toISOString();

        await db.post('settings?on_conflict=key', {
          key: row.key,
          value: JSON.stringify(task),
          updated_at: new Date(now).toISOString(),
        }, 'resolution=merge-duplicates,return=minimal').catch(() => {});

        if (onNotifyWhatsApp && task.requested_by) {
          await onNotifyWhatsApp(task.requested_by, result.resultText).catch(() => {});
        }
        break; // Process one task per turn to maintain order and concurrency limit
      }
    }

    return { hadWork, sessionActive: true };
  }
}
