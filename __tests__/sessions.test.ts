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
  it.each([
    ['Google API key', ['AIza', 'SyA1234567890abcdefghijklmnopqrstuv'].join('')],
    ['GitLab token', ['glpat', 'abcdefghij0123456789'].join('-')],
    ['npm token', ['npm', 'abcdefghij0123456789ABCDEFGHIJ012345'].join('_')],
    ['Hugging Face token', ['hf', 'abcdefghijklmnopqrstuvwxyzABCDEFGH'].join('_')],
    ['Slack app token', ['xapp', '1-A012345-678901-abcdef0123456789'].join('-')],
    ['SendGrid key', ['SG', 'abcdefghij0123456789AB', 'abcdefghij0123456789ABCDEFGHIJ0123456789abc'].join('.')],
  ])('redacts a bare %s', (_name, token) => {
    expect(redactSecrets(`we used ${token} there`)).toBe('we used [redacted] there');
  });

  it('redacts passwords passed as command arguments and keeps look-alikes', () => {
    expect(redactSecrets('curl -s -u admin:hunter2pass https://x.test')).toBe('curl -s -u admin:[redacted] https://x.test');
    expect(redactSecrets("curl --user 'admin:hunter2 pass' https://x.test")).toBe("curl --user 'admin:[redacted]' https://x.test");
    expect(redactSecrets('mysql -uroot -phunter2pass shop')).toBe('mysql -uroot -p[redacted] shop');
    expect(redactSecrets('sshpass -p hunter2pass ssh host')).toBe('sshpass -p [redacted] ssh host');
    for (const kept of ['docker run -u 1000:1000 node', 'mkdir -parents a', 'mysql -p shop', 'npm_config_cache is set', 'curl https://x.test:8080/a'])
      expect(redactSecrets(kept)).toBe(kept);
    const start = Date.now();
    redactSecrets('curl -a '.repeat(100_000) + 'mysql -a '.repeat(100_000));
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it.each([
    "curl 'https://x.test/a?b=1&c=2' -u admin:hunter2pass",
    "curl -H 'Accept: text/html; q=1' -u admin:hunter2pass https://x",
    "curl -d '{\n  \"a\": 1\n}' -u admin:hunter2pass https://x",
    'curl -X POST \\\n  -u admin:hunter2pass \\\n  https://x',
    'mysql -h db \\\n  -uroot \\\n  -phunter2pass shop',
    'curl -u admin:"hunter2pass" https://x',
    "curl -u admin:'hunter2pass' https://x",
  ])('redacts the password in %j', (command) => {
    const redacted = redactSecrets(command);
    expect(redacted).not.toContain('hunter2pass');
    expect(redacted).toContain('[redacted]');
  });

  it('keeps names and commands that only look like they hold a password', () => {
    for (const kept of ['install xapp-symbolic-icons now', 'curl x; sort -u a:b', 'curl x | docker run -u 1000:1000 node'])
      expect(redactSecrets(kept)).toBe(kept);
    const start = Date.now();
    redactSecrets('curl "a\' -a '.repeat(20_000) + 'curl \\\n '.repeat(20_000) + 'mysql "a" '.repeat(20_000));
    expect(Date.now() - start).toBeLessThan(5000);
  });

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
    const savedId = storedSessions(project)[0]!.id;
    expect(started).toContain('Recent Nervura sessions in this repository');
    expect(started).toContain('idempotency keys');
    expect(started).toContain(`session ${savedId})`);
    expect(started).not.toContain('sess-sms-1');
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

    // Prefixed env vars, Basic auth, URL userinfo creds, and additional token formats.
    const ghPat = ['github', 'pat', '11ABCDEFG_0123456789abcd'].join('_');
    const stripeLive = ['rk', 'live', '1234567890abcdef'].join('_');
    const stsLike = ['ASIA', '1234567890ABCDEF'].join('');
    const slackLike = ['xoxb', '123456-789012-abcd'].join('-');
    const redacted = redactSecrets(
      `DB_PASSWORD=supersecretval AUTH_TOKEN=my_real_token_123 STRIPE_SECRET=${stripeLive} OPENAI_API_KEY=proj_not_sk_123456 `
      + `AWS_SECRET_ACCESS_KEY=myawssecret123 Authorization: Basic dXNlcjpwYXNzMTIz `
      + `postgres://admin:s3cr3t@db.local:5432/prod redis://:myredispass@cache.local:6379/0 `
      + `${ghPat} ${stsLike} ${slackLike}`,
    );
    for (const leaked of ['supersecretval', 'my_real_token_123', stripeLive, 'proj_not_sk_123456', 'myawssecret123', 'dXNlcjpwYXNzMTIz', 's3cr3t', 'myredispass', ghPat, stsLike, slackLike]) {
      expect(redacted).not.toContain(leaked);
    }
    expect(redacted).toContain('postgres://admin:[redacted]@db.local:5432/prod');
    expect(redacted).toContain('redis://:[redacted]@cache.local:6379/0');
    expect(redacted).toContain('Basic [redacted]');
    expect(redactSecrets('Basic authentication is enabled for admin endpoints.')).toBe('Basic authentication is enabled for admin endpoints.');

    // Quoted secrets with spaces, suffixed credential keys, and quoted Basic auth.
    const extra = redactSecrets(
      `password: "my secret pass" secret='another secret value' `
      + `ACCESS_TOKEN_VALUE=tok_val_123 API_KEY_V2=key_v2_456 DB_PASSWORD_ALT=pw_alt_789 `
      + `Authorization: "Basic dXNlcjpwYXNzMTIz"`,
    );
    for (const leaked of ['my secret pass', 'another secret value', 'tok_val_123', 'key_v2_456', 'pw_alt_789', 'dXNlcjpwYXNzMTIz']) {
      expect(extra).not.toContain(leaked);
    }
    expect(extra).toContain('password: "[redacted]"');
    expect(extra).toContain("secret='[redacted]'");
    expect(extra).toContain('Basic [redacted]');
    expect(redactSecrets('Authorization: "Basic authentication is enabled"')).toBe('Authorization: "Basic authentication is enabled"');

    // Escaped quotes, unclosed quotes, multiline quoted secrets, and ReDoS resistance.
    const tricky = redactSecrets(
      `password="abc\\"def real_secret_part"\n`
      + `token: "unclosed secret value\n`
      + `private_key = "line1\nline2"`,
    );
    expect(tricky).not.toContain('real_secret_part');
    expect(tricky).not.toContain('unclosed secret value');
    expect(tricky).not.toContain('line1');
    expect(tricky).toContain('password="[redacted]"');
    expect(tricky).toContain('token: "[redacted]');
    expect(tricky).toContain('private_key = "[redacted]\nline2"');

    const start = Date.now();
    const longIdent = `${'secret_'.repeat(10_000)}x`;
    expect(redactSecrets(longIdent)).toBe(longIdent);
    expect(Date.now() - start).toBeLessThan(200);
  });

  it('keeps distinct hashed IDs for shared prefixes, derives deterministic fallback, skips corrupt lines, and keeps unmatched fences', () => {
    const a = recordSession(project, { session_id: 'shared-prefix-aaa', last_assistant_message: 'First session conclusion about payment retries.' })!;
    const b = recordSession(project, { session_id: 'shared-prefix-bbb', last_assistant_message: 'Second session conclusion about invoice rounding.' })!;
    expect(a.id).not.toBe(b.id);
    expect(storedSessions(project)).toHaveLength(2);

    // Missing session_id falls back deterministically to transcript_path; missing both returns null.
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Check cache' } })}\n`);
    const f1 = recordSession(project, { transcript_path: transcript, last_assistant_message: 'Cache TTL is sixty seconds across workers.' })!;
    const f2 = recordSession(project, { transcript_path: transcript, last_assistant_message: 'Cache TTL updated to ninety seconds across workers.' })!;
    expect(f1.id).toBe(f2.id);
    expect(storedSessions(project)).toHaveLength(3);
    expect(recordSession(project, { last_assistant_message: 'No id, no path, no prompt at all here.' })).toBeNull();

    // Unmatched triple backtick does not swallow closing takeaway.
    const fenced = recordSession(project, {
      session_id: 'sess-unmatched-fence',
      last_assistant_message: 'Opening summary. ```stray marker\nClosing takeaway must survive.',
    })!;
    expect(fenced.summary).toContain('Closing takeaway must survive.');

    // Corrupt JSONL line missing prompt/date is skipped on read.
    const storeDir = path.join(nervuraHome(), 'sessions');
    const storeFile = path.join(storeDir, fs.readdirSync(storeDir).find((f) => f.endsWith('.jsonl'))!);
    fs.appendFileSync(storeFile, `${JSON.stringify({ id: 'bad1', summary: 'Missing prompt and date fields.' })}\n`);
    expect(storedSessions(project).some((rec) => rec.id === 'bad1')).toBe(false);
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

    const oldTaxId = storedSessions(project).find((rec) => rec.summary.includes('EX91'))!.id;
    const matched = sessionsForPrompt(project, 'How does invoice export code EX91 handle VAT rounding?', '');
    expect(matched).toContain(`session ${oldTaxId})`);
    expect(matched).toContain('banker rounding');

    // End-to-end CLI UserPromptSubmit hook surfaces the matching past session.
    const cliMatched = hook({ hook_event_name: 'UserPromptSubmit', prompt: 'How does invoice export code EX91 handle VAT rounding?' }, 'prompt');
    expect(cliMatched).toContain(`session ${oldTaxId})`);
    expect(cliMatched).toContain('banker rounding');

    // Deduplicated when session id is already in transcript tail.
    expect(sessionsForPrompt(project, 'How does invoice export code EX91 handle VAT rounding?', `already shown session ${oldTaxId})`)).toBeNull();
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

    // Group/world-writable store file and symlink store file are ignored/refused.
    const storeFile = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.jsonl'))!);
    fs.chmodSync(storeFile, 0o666);
    try {
      expect(storedSessions(project)).toEqual([]);
      expect(recordSession(project, { session_id: 'sess-3', last_assistant_message: 'Should not write through writable file.' })).toBeNull();
    } finally {
      fs.chmodSync(storeFile, 0o600);
    }
    const backup = path.join(temp, 'sessions-backup.jsonl');
    fs.renameSync(storeFile, backup);
    fs.symlinkSync(backup, storeFile);
    try {
      expect(storedSessions(project)).toEqual([]);
      expect(recordSession(project, { session_id: 'sess-4', last_assistant_message: 'Should not follow symlink.' })).toBeNull();
    } finally {
      fs.unlinkSync(storeFile);
      fs.renameSync(backup, storeFile);
    }
    expect(storedSessions(project)).toHaveLength(1);

    // Pre-existing 0o755 sessions dir owned by this user is tightened to 0o700 on write.
    fs.chmodSync(dir, 0o755);
    expect(recordSession(project, { session_id: 'sess-5', last_assistant_message: 'Tightens sessions dir mode safely on write.' })).not.toBeNull();
    expect(fs.statSync(dir).mode & 0o077).toBe(0);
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

it('captures Codex rollout messages, ignores reasoning and recalls the conclusion in Claude', () => {
  fs.writeFileSync(transcript, [
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{type: 'input_text', text: 'Which export failed?'}]} },
    { type: 'response_item', payload: { type: 'reasoning', text: 'never expose' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'The invoice export failed because of a missing region.'}]} },
  ].map(row => JSON.stringify(row)).join('\n'));
  expect(hook({ hook_event_name: 'Stop', session_id: 'codex-rollout', turn_id: 't1' }, 'stop')).toBe('');
  const context = hook({ hook_event_name: 'SessionStart' }, 'session');
  expect(context).toContain('Which export failed?');
  expect(context).toContain('invoice export failed');
  expect(context).not.toContain('never expose');
});

it('respects disabled capture and reads Codex events with a direct reply', () => {
  fs.writeFileSync(transcript, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Find the failing export' } }));
  const input = { hook_event_name: 'Stop', session_id: 'codex-event', turn_id: 't2',
    last_assistant_message: 'Export now works after setting --token sensitivevalue for the client.' };
  const old = process.env.NERVURA_NO_CAPTURE;
  try {
    process.env.NERVURA_NO_CAPTURE = '1';
    hook(input, 'stop');
    expect(hook({ hook_event_name: 'SessionStart' }, 'session')).not.toContain('failing export');
    delete process.env.NERVURA_NO_CAPTURE;
    hook(input, 'stop');
    const context = hook({ hook_event_name: 'SessionStart' }, 'session');
    expect(context).toContain('Find the failing export');
    expect(context).not.toContain('sensitivevalue');
  } finally {
    if (old === undefined) delete process.env.NERVURA_NO_CAPTURE;
    else process.env.NERVURA_NO_CAPTURE = old;
  }
});
