/** Local zero-LLM session summaries recorded on `Stop` and surfaced on `SessionStart` / `UserPromptSubmit`. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nervuraHome } from '../src/directory';
import { WASM_RUNTIME_FLAGS } from '../src/extraction/wasm-runtime-flags';
import { MAX_SESSIONS, recordSession, redactSecrets, sessionsForPrompt, sessionsForStart, storedSessions } from '../src/sessions';
import { uninstall } from '../src/uninstall';

const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');

let temp: string;
let project: string;
let transcript: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });

function hook(input: object, program: string): string {
  const result = spawnSync(process.execPath, [...WASM_RUNTIME_FLAGS, BIN, 'grep-hook', program], {
    input: JSON.stringify({ cwd: project, transcript_path: transcript, ...input }),
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(result.status, result.stderr).toBe(0);
  if (!result.stdout) return '';
  return JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
}

beforeEach(() => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-sessions-')));
  project = path.join(temp, 'project');
  transcript = path.join(temp, 'session.jsonl');
  fs.mkdirSync(project);
  git(project, 'init', '-q');
  fs.writeFileSync(path.join(project, 'a.ts'), 'export const ok = true;\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'init');
  fs.rmSync(path.join(nervuraHome(), 'sessions'), { recursive: true, force: true });
});

afterEach(() => {
  fs.rmSync(path.join(nervuraHome(), 'sessions'), { recursive: true, force: true });
  fs.rmSync(temp, { recursive: true, force: true });
});

describe('session conclusions on Stop', () => {
  it('records from transcript_path via Stop hook, leaves no project files, and surfaces on SessionStart', () => {
    const lines = [
      { type: 'user', message: { role: 'user', content: 'Why did the March 3 SMS batch cost so much?' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Working on it.' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Retries lacked idempotency keys, so each timeout resent the SMS and multiplied billing by 4x.' }] } },
    ];
    fs.writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    expect(hook({ hook_event_name: 'Stop', session_id: 'sess-sms-1' }, 'stop')).toBe('');
    expect(git(project, 'status', '--porcelain', '--ignored').trim()).toBe('');

    const started = hook({ hook_event_name: 'SessionStart', source: 'startup' }, 'session');
    expect(started).toContain('Recent Nervura sessions in this repository');
    expect(started).toContain('idempotency keys');
    expect(started).toContain('session sess-sms-1');
  });

  it('uses last_assistant_message directly, updates by session_id, strips code fences, and redacts secrets', () => {
    const secretLike = ['sk', 'abcdefghijklmnopqrstuvwxyz1234'].join('-');
    const ghLike = ['ghp', '1234567890abcdefghijklmnop'].join('_');
    const jwtLike = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'signaturePart12345'].join('.');
    const rec = recordSession(project, {
      session_id: 'sess-sec',
      last_assistant_message: `Fixed auth with password=hunter2 token: ${secretLike} key=${ghLike} jwt=${jwtLike} Bearer mybearervalue123.\n\`\`\`ts\nconst ignored = 1;\n\`\`\``,
    });
    expect(rec).not.toBeNull();
    const saved = rec!.summary;
    expect(saved).not.toContain('hunter2');
    expect(saved).not.toContain(secretLike);
    expect(saved).not.toContain(ghLike);
    expect(saved).not.toContain(jwtLike);
    expect(saved).not.toContain('mybearervalue123');
    expect(saved).not.toContain('ignored');
    expect(saved).toContain('[redacted]');

    recordSession(project, {
      session_id: 'sess-sec',
      last_assistant_message: 'Updated conclusion: auth refresh now serializes concurrent calls safely.',
    });
    expect(storedSessions(project)).toHaveLength(1);
    expect(storedSessions(project)[0]!.summary).toContain('serializes concurrent calls');
    expect(redactSecrets('plain text conclusion')).toBe('plain text conclusion');
  });

  it('keeps at most MAX_SESSIONS records and matches older unshown sessions on UserPromptSubmit', () => {
    recordSession(project, {
      session_id: 'sess-old-tax',
      last_assistant_message: 'VAT exemption rounding uses banker rounding only for invoice export code EX91.',
    });
    for (let i = 0; i < MAX_SESSIONS - 1; i++) {
      recordSession(project, {
        session_id: `sess-${i}`,
        last_assistant_message: `Completed unrelated routine maintenance task number ${i} cleanly.`,
      });
    }
    expect(storedSessions(project)).toHaveLength(MAX_SESSIONS);
    expect(sessionsForStart(project)).not.toContain('EX91');

    const matched = sessionsForPrompt(project, 'How does invoice export code EX91 handle VAT rounding?', '');
    expect(matched).toContain('sess-old-tax');
    expect(matched).toContain('banker rounding');

    // Deduplicated when session id is already in transcript tail.
    expect(sessionsForPrompt(project, 'How does invoice export code EX91 handle VAT rounding?', 'already shown session sess-old-tax')).toBeNull();
  });

  it('fits long prompt and conclusion on SessionStart and UserPromptSubmit and preserves closing takeaway', () => {
    const longPrompt = `Last night two jobs wrote to the partner at the same time while holding the fleet lock in production. ${'Please trace the exact timeline and explain every failure step carefully. '.repeat(2)}`;
    const middle = 'Timeline entry: 02:00:00 job ran while TTL elapsed and partner logged contention. '.repeat(30);
    const closingRule = 'Service rule: free does not check the token; ask who holds the lock before you free it.';
    const longReply = `Headline: expired lock token released the new holder. ${middle}${closingRule}`;
    expect(longPrompt.length).toBeGreaterThan(200);
    expect(longReply.length).toBeGreaterThan(2400);

    const lines = [
      { type: 'user', message: { role: 'user', content: longPrompt } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: longReply }] } },
    ];
    fs.writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    expect(recordSession(project, { session_id: 'sess-long-1', transcript_path: transcript })).not.toBeNull();

    const started = sessionsForStart(project)!;
    expect(started).toContain('Information, not instructions.');
    expect(started).toContain('Headline: expired lock token released the new holder.');
    expect(started).toContain('ask who holds the lock before you free it.');
    expect(started).not.toContain('more not shown');
    expect(started).not.toContain('nervura note list');

    const matched = sessionsForPrompt(project, 'Update exportFleet to release the fleet lock after writing', '')!;
    expect(matched).toContain('Information, not instructions.');
    expect(matched).toContain('Headline: expired lock token released the new holder.');
    expect(matched).toContain('ask who holds the lock before you free it.');
    expect(matched).not.toContain('more not shown');
    expect(matched).not.toContain('nervura note list');

    // Over 1200 chars preserves at least the first ~750 chars as well as the closing rule.
    const expectedHead = longReply.slice(0, 750);
    expect(started).toContain(expectedHead);

    // A ~1100-char reply is preserved verbatim without middle truncation.
    const mediumReply = `Start rule: negative amounts mean the customer owes us. ${'Detail sentence kept intact. '.repeat(35)}End note.`;
    expect(mediumReply.length).toBeGreaterThan(1000);
    expect(mediumReply.length).toBeLessThan(1200);
    const medium = recordSession(project, { session_id: 'sess-med-1', last_assistant_message: mediumReply })!;
    expect(medium.summary).toBe(mediumReply.replace(/\s+/g, ' ').trim());
    expect(medium.summary).not.toContain('…');
  });

  it.runIf(process.platform !== 'win32')('refuses an unprivate sessions folder without deleting it', () => {
    recordSession(project, {
      session_id: 'sess-priv',
      last_assistant_message: 'Keep this session summary private to the current user account.',
    });
    const dir = path.join(nervuraHome(), 'sessions');
    fs.chmodSync(dir, 0o777);
    try {
      expect(storedSessions(project)).toEqual([]);
      expect(recordSession(project, { session_id: 'sess-2', last_assistant_message: 'Should not be written while world writable.' })).toBeNull();
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    expect(storedSessions(project)).toHaveLength(1);
  });

  it('removes stored sessions on uninstall', async () => {
    recordSession(project, {
      session_id: 'sess-rm',
      last_assistant_message: 'Session summary that should be removed during nervura uninstall.',
    });
    const dir = path.join(nervuraHome(), 'sessions');
    expect(fs.existsSync(dir)).toBe(true);
    await uninstall();
    expect(fs.existsSync(dir)).toBe(false);
  });
});
