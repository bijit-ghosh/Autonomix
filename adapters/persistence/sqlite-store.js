// SQLite persistence adapter: identities, sessions, API keys, per-organization workspace
// snapshots, an append-only hash-chained journal and audit log, and schema migrations.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { createEngine, DomainError } from '../../core/engine.js';
import { ROLES } from '../../core/permissions.js';
import { canonical, rebuildBalances } from '../../core/ledger.js';
import { newSecret, verifyTotp, otpauthUri } from '../identity/totp.js';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const GENESIS = '0'.repeat(64);
const sha256 = text => createHash('sha256').update(text).digest('hex');
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

export function hashPassword(password) {
  const salt = randomBytes(16).toString('base64url');
  const hash = scryptSync(password, salt, 64).toString('base64url');
  return `scrypt$${salt}$${hash}`;
}
export function checkPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(expected, actual);
}
function validPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new DomainError('Password must contain 10–200 characters.');
  return password;
}
function validEmail(email) {
  const v = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL.test(v)) throw new DomainError('A valid email address is required.');
  return v;
}

export const MIGRATIONS = [
  // v1 is the original single-row snapshot table; kept so older databases open.
  db => db.exec('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL)'),
  db => db.exec(`
    CREATE TABLE orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE users (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id), email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE api_keys (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id), name TEXT NOT NULL, role TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE workspaces (org_id TEXT PRIMARY KEY REFERENCES orgs(id), body TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE journal (org_id TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, agent_id TEXT, body TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (org_id, seq));
    CREATE UNIQUE INDEX journal_id ON journal(org_id, id);
    CREATE TABLE audit (org_id TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, type TEXT NOT NULL, actor TEXT, body TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (org_id, seq));
    CREATE TRIGGER journal_append_only_u BEFORE UPDATE ON journal BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
    CREATE TRIGGER journal_append_only_d BEFORE DELETE ON journal BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
    CREATE TRIGGER audit_append_only_u BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
    CREATE TRIGGER audit_append_only_d BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
  `),
  // v3 (1.2): two-factor sign-in, and durable provider results so a finished external call survives a restart.
  db => db.exec(`
    ALTER TABLE users ADD COLUMN totp_secret TEXT;
    ALTER TABLE users ADD COLUMN totp_pending TEXT;
    ALTER TABLE users ADD COLUMN totp_last INTEGER NOT NULL DEFAULT -1;
    CREATE TABLE provider_results (org_id TEXT NOT NULL, intent_id TEXT NOT NULL, adapter TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (org_id, intent_id));
    CREATE TABLE webhook_events (provider TEXT NOT NULL, event_id TEXT NOT NULL, org_id TEXT, received_at TEXT NOT NULL, PRIMARY KEY (provider, event_id));
  `),
  // v4 (1.4): signed audit checkpoints (append-only) and their publication, and the alert log.
  db => db.exec(`
    CREATE TABLE checkpoints (org_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL, signature TEXT, key_id TEXT, PRIMARY KEY (org_id, seq));
    CREATE TRIGGER checkpoints_append_only_u BEFORE UPDATE ON checkpoints BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;
    CREATE TRIGGER checkpoints_append_only_d BEFORE DELETE ON checkpoints BEGIN SELECT RAISE(ABORT, 'checkpoints are append-only'); END;
    CREATE TABLE checkpoint_publications (org_id TEXT NOT NULL, seq INTEGER NOT NULL, target TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (org_id, seq, target));
    CREATE TABLE alert_log (org_id TEXT NOT NULL, key TEXT NOT NULL, severity TEXT NOT NULL, area TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL,
      opened_at TEXT NOT NULL, resolved_at TEXT, open_sent_at TEXT, resolved_sent_at TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, PRIMARY KEY (org_id, key));
  `),
  // v5 (1.5): two-factor recovery codes (stored as hashes) and session details so people can see and end their sign-ins.
  db => db.exec(`
    ALTER TABLE users ADD COLUMN recovery_codes TEXT;
    ALTER TABLE sessions ADD COLUMN user_agent TEXT;
    ALTER TABLE sessions ADD COLUMN ip TEXT;
    ALTER TABLE sessions ADD COLUMN last_seen INTEGER;
  `),
  // v6 (1.6): password reset by email. Only a hash of each single-use link is stored.
  db => db.exec(`
    CREATE TABLE password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX password_resets_user ON password_resets(user_id);
  `),
];

const RECOVERY_CODES = 10;
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** 16 characters from a 31-letter alphabet (about 79 bits), shown as four groups of four. */
function recoveryCode() {
  const bytes = randomBytes(32);
  let out = '';
  for (const b of bytes) { if (b >= 248) continue; out += RECOVERY_ALPHABET[b % 31]; if (out.length === 16) break; }
  return out.length === 16 ? out.match(/.{4}/g).join('-') : recoveryCode();
}
const normalizeRecovery = code => String(code ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const SESSION_TOUCH_MS = 5 * 60 * 1000;
const RESET_TTL_MS = 30 * 60_000;

export function createStore(path = 'data/autonomix.sqlite', { now = () => new Date().toISOString(), id = randomUUID } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version));
  MIGRATIONS.forEach((migrate, index) => {
    const version = index + 1;
    if (applied.has(version)) return;
    db.exec('BEGIN IMMEDIATE');
    try { migrate(db); db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(version, now()); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  });

  const engine = createEngine({ now, id });
  const q = {
    userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    usersByOrg: db.prepare('SELECT id, email, name, role, disabled, created_at, totp_secret IS NOT NULL AS two_factor FROM users WHERE org_id = ? ORDER BY created_at'),
    insertOrg: db.prepare('INSERT INTO orgs (id, name, created_at) VALUES (?, ?, ?)'),
    orgById: db.prepare('SELECT * FROM orgs WHERE id = ?'),
    orgIds: db.prepare('SELECT org_id FROM workspaces'),
    insertUser: db.prepare('INSERT INTO users (id, org_id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    setRole: db.prepare('UPDATE users SET role = ? WHERE id = ? AND org_id = ?'),
    setDisabled: db.prepare('UPDATE users SET disabled = ? WHERE id = ? AND org_id = ?'),
    setPassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent, ip, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    sessionsByUser: db.prepare('SELECT token_hash, created_at, user_agent, ip, last_seen, expires_at FROM sessions WHERE user_id = ? AND expires_at >= ? ORDER BY created_at DESC'),
    touchSession: db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?'),
    deleteOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?'),
    deleteUserSession: db.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ? AND token_hash <> ?'),
    setRecovery: db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?'),
    useRecovery: db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ? AND recovery_codes = ?'),
    session: db.prepare('SELECT s.expires_at, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    insertReset: db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'),
    resetByHash: db.prepare('SELECT r.*, u.email, u.org_id, u.disabled FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?'),
    deleteUserResets: db.prepare('DELETE FROM password_resets WHERE user_id = ?'),
    purgeResets: db.prepare('DELETE FROM password_resets WHERE expires_at < ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
    insertKey: db.prepare('INSERT INTO api_keys (id, org_id, name, role, key_hash, prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    keyByHash: db.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL'),
    keysByOrg: db.prepare('SELECT id, name, role, prefix, created_by, created_at, revoked_at FROM api_keys WHERE org_id = ? ORDER BY created_at DESC'),
    revokeKey: db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL'),
    workspace: db.prepare('SELECT body FROM workspaces WHERE org_id = ?'),
    insertWorkspace: db.prepare('INSERT INTO workspaces (org_id, body, updated_at) VALUES (?, ?, ?)'),
    updateWorkspace: db.prepare('UPDATE workspaces SET body = ?, updated_at = ? WHERE org_id = ?'),
    journalHead: db.prepare('SELECT hash FROM journal WHERE org_id = ? ORDER BY seq DESC LIMIT 1'),
    auditHead: db.prepare('SELECT hash FROM audit WHERE org_id = ? ORDER BY seq DESC LIMIT 1'),
    insertJournal: db.prepare('INSERT INTO journal (org_id, seq, id, at, kind, agent_id, body, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    insertAudit: db.prepare('INSERT INTO audit (org_id, seq, id, at, type, actor, body, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    journalPage: db.prepare('SELECT body, hash FROM journal WHERE org_id = ? ORDER BY seq DESC LIMIT ? OFFSET ?'),
    journalAgentPage: db.prepare('SELECT body, hash FROM journal WHERE org_id = ? AND agent_id = ? ORDER BY seq DESC LIMIT ? OFFSET ?'),
    journalById: db.prepare('SELECT body FROM journal WHERE org_id = ? AND id = ?'),
    journalAll: db.prepare('SELECT body, prev_hash, hash FROM journal WHERE org_id = ? ORDER BY seq'),
    auditPage: db.prepare('SELECT body, hash FROM audit WHERE org_id = ? ORDER BY seq DESC LIMIT ? OFFSET ?'),
    auditAll: db.prepare('SELECT body, prev_hash, hash FROM audit WHERE org_id = ? ORDER BY seq'),
    legacy: db.prepare('SELECT body FROM state WHERE id = 1'),
    setTotpPending: db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?'),
    enableTotp: db.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last = ? WHERE id = ?'),
    disableTotp: db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last = -1, recovery_codes = NULL WHERE id = ?'),
    setTotpLast: db.prepare('UPDATE users SET totp_last = ? WHERE id = ? AND totp_last < ?'),
    ownersWithTotp: db.prepare("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'owner' AND disabled = 0 AND totp_secret IS NOT NULL"),
    saveResult: db.prepare('INSERT OR IGNORE INTO provider_results (org_id, intent_id, adapter, body, created_at) VALUES (?, ?, ?, ?, ?)'),
    result: db.prepare('SELECT body FROM provider_results WHERE org_id = ? AND intent_id = ?'),
    lastCheckpoint: db.prepare('SELECT body, hash, signature, key_id FROM checkpoints WHERE org_id = ? ORDER BY seq DESC LIMIT 1'),
    insertCheckpoint: db.prepare('INSERT INTO checkpoints (org_id, seq, at, body, hash, signature, key_id) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    checkpointPage: db.prepare('SELECT c.body, c.hash, c.signature, c.key_id, (SELECT MIN(sent_at) FROM checkpoint_publications p WHERE p.org_id = c.org_id AND p.seq = c.seq) AS published_at FROM checkpoints c WHERE c.org_id = ? ORDER BY c.seq DESC LIMIT ?'),
    unpublished: db.prepare('SELECT c.body, c.hash, c.signature, c.key_id FROM checkpoints c WHERE c.org_id = ? AND NOT EXISTS (SELECT 1 FROM checkpoint_publications p WHERE p.org_id = c.org_id AND p.seq = c.seq AND p.target = ?) ORDER BY c.seq LIMIT 10'),
    publish: db.prepare('INSERT OR IGNORE INTO checkpoint_publications (org_id, seq, target, sent_at) VALUES (?, ?, ?, ?)'),
    openAlerts: db.prepare('SELECT * FROM alert_log WHERE org_id = ? AND resolved_at IS NULL'),
    alertByKey: db.prepare('SELECT * FROM alert_log WHERE org_id = ? AND key = ?'),
    insertAlert: db.prepare('INSERT INTO alert_log (org_id, key, severity, area, title, detail, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    reopenAlert: db.prepare('UPDATE alert_log SET severity = ?, area = ?, title = ?, detail = ?, opened_at = ?, resolved_at = NULL, open_sent_at = NULL, resolved_sent_at = NULL, attempts = 0, last_error = NULL WHERE org_id = ? AND key = ?'),
    resolveAlert: db.prepare('UPDATE alert_log SET resolved_at = ? WHERE org_id = ? AND key = ? AND resolved_at IS NULL'),
    alertDeliveries: db.prepare('SELECT * FROM alert_log WHERE org_id = ? AND attempts < 8 AND ((open_sent_at IS NULL AND resolved_at IS NULL) OR (open_sent_at IS NOT NULL AND resolved_at IS NOT NULL AND resolved_sent_at IS NULL)) ORDER BY opened_at LIMIT 20'),
    alertSentOpen: db.prepare('UPDATE alert_log SET open_sent_at = ?, last_error = NULL WHERE org_id = ? AND key = ?'),
    alertSentResolved: db.prepare('UPDATE alert_log SET resolved_sent_at = ?, last_error = NULL WHERE org_id = ? AND key = ?'),
    alertFailed: db.prepare('UPDATE alert_log SET attempts = attempts + 1, last_error = ? WHERE org_id = ? AND key = ?'),
    alertHistory: db.prepare('SELECT key, severity, area, title, detail, opened_at, resolved_at, open_sent_at, resolved_sent_at, attempts, last_error FROM alert_log WHERE org_id = ? ORDER BY opened_at DESC LIMIT ?'),
    insertWebhook: db.prepare('INSERT OR IGNORE INTO webhook_events (provider, event_id, org_id, received_at) VALUES (?, ?, ?, ?)'),
  };

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function appendRecords(orgId, journal, audit) {
    let head = q.journalHead.get(orgId)?.hash || GENESIS;
    for (const entry of journal) {
      const hash = sha256(head + canonical(entry));
      q.insertJournal.run(orgId, entry.seq, entry.id, entry.at, entry.kind, entry.agentId, JSON.stringify(entry), head, hash);
      head = hash;
    }
    let ahead = q.auditHead.get(orgId)?.hash || GENESIS;
    for (const record of audit) {
      const hash = sha256(ahead + canonical(record));
      q.insertAudit.run(orgId, record.seq, record.id, record.createdAt, record.type, record.actor || null, JSON.stringify(record), ahead, hash);
      ahead = hash;
    }
  }

  function readState(orgId) {
    const row = q.workspace.get(orgId);
    if (!row) throw new DomainError('Workspace not found.', 404);
    return JSON.parse(row.body);
  }

  /** Writes a sign-in or membership change to the organization's audit chain, inside the caller's transaction. */
  function accessRecord(orgId, by, event, detail = {}) {
    const result = engine.mutate(readState(orgId), 'recordAccess', { event, ...detail }, { kind: 'identity', label: by || 'identity' });
    q.updateWorkspace.run(JSON.stringify(result.state), now(), orgId);
    appendRecords(orgId, result.journal, result.audit);
  }
  const recoveryLeft = u => { try { return u?.recovery_codes ? JSON.parse(u.recovery_codes).length : 0; } catch { return 0; } };

  function publicUser(u) { return u && { id: u.id, orgId: u.org_id, email: u.email, name: u.name, role: u.role, disabled: !!u.disabled, twoFactor: Boolean(u.totp_secret), recoveryCodesLeft: u.totp_secret ? recoveryLeft(u) : 0 }; }

  // A v1 single-snapshot sandbox is preserved untouched in its legacy table; the first
  // organization starts from a fresh journaled workspace and records that the archive exists.
  function legacyInitialization(workspaceName) {
    const init = engine.initialize({ workspaceName });
    let legacy = null;
    try { legacy = q.legacy.get(); } catch { /* table absent */ }
    if (legacy) {
      const last = init.audit.at(-1);
      init.audit.push({ id: id(), seq: last.seq + 1, type: 'system', message: 'A v1 sandbox snapshot was found and archived unchanged in the legacy state table; it was not imported because it has no double-entry journal.', actor: 'migration', createdAt: now() });
      init.state.chain.audit = last.seq + 1;
    }
    return init;
  }

  const store = {
    engine,
    // ---- identity -----------------------------------------------------------
    needsSetup: () => q.userCount.get().n === 0,
    setupOwner({ email, password, name, orgName }) {
      const e = validEmail(email); validPassword(password);
      const displayName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : e.split('@')[0];
      const org = typeof orgName === 'string' && orgName.trim() ? orgName.trim().slice(0, 80) : 'Autonomix workspace';
      return tx(() => {
        if (q.userCount.get().n !== 0) throw new DomainError('Setup has already been completed.', 409);
        const orgId = id(), userId = id(), at = now();
        q.insertOrg.run(orgId, org, at);
        q.insertUser.run(userId, orgId, e, displayName, 'owner', hashPassword(password), at);
        const init = legacyInitialization(org);
        q.insertWorkspace.run(orgId, JSON.stringify(init.state), at);
        appendRecords(orgId, init.journal, init.audit);
        return publicUser(q.userById.get(userId));
      });
    },
    createOrganization({ orgName, email, password, name }) {
      const e = validEmail(email); validPassword(password);
      return tx(() => {
        if (q.userByEmail.get(e)) throw new DomainError('That email is already registered.', 409);
        const orgId = id(), userId = id(), at = now();
        const org = typeof orgName === 'string' && orgName.trim() ? orgName.trim().slice(0, 80) : 'Workspace';
        q.insertOrg.run(orgId, org, at);
        q.insertUser.run(userId, orgId, e, typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : e.split('@')[0], 'owner', hashPassword(password), at);
        const init = engine.initialize({ workspaceName: org });
        q.insertWorkspace.run(orgId, JSON.stringify(init.state), at);
        appendRecords(orgId, init.journal, init.audit);
        return publicUser(q.userById.get(userId));
      });
    },
    /**
     * Password check, then the second factor when the user has one. Returns { user } on success,
     * { needsCode } when the password was right but a valid one-time code is still required, or null.
     */
    authenticate(email, password, code) {
      const u = typeof email === 'string' ? q.userByEmail.get(email.trim().toLowerCase()) : null;
      // Hash even for unknown users to keep response timing uniform.
      const ok = checkPassword(typeof password === 'string' ? password : '', u?.password_hash || 'scrypt$c2FsdHNhbHRzYWx0$' + 'A'.repeat(86));
      if (!u || !ok || u.disabled) return null;
      if (u.totp_secret) {
        if (code === undefined || code === '') return { needsCode: true };
        // A recovery code works once, in place of an authenticator code. It is recognised only by matching
        // one of the stored hashes, never by its shape, so no client-chosen format can pick a weaker path.
        const stored = u.recovery_codes ? JSON.parse(u.recovery_codes) : [];
        const match = stored.indexOf(sha256(normalizeRecovery(code)));
        if (match !== -1) {
          const left = stored.filter((_, i) => i !== match);
          return tx(() => {
            if (!q.useRecovery.run(JSON.stringify(left), u.id, u.recovery_codes).changes) return { needsCode: true, invalid: true };
            accessRecord(u.org_id, u.email, 'recovery-code-used', { target: u.email, remaining: left.length });
            return { user: publicUser(q.userById.get(u.id)), usedRecoveryCode: true };
          });
        }
        const counter = verifyTotp(u.totp_secret, String(code), { lastCounter: u.totp_last });
        // A code is accepted once: the update only succeeds if no newer code was used in between.
        if (counter === null || !q.setTotpLast.run(counter, u.id, counter).changes) return { needsCode: true, invalid: true };
      }
      return { user: publicUser(u) };
    },
    beginTwoFactor(userId) {
      const u = q.userById.get(userId);
      if (!u) throw new DomainError('User not found.', 404);
      if (u.totp_secret) throw new DomainError('Two-factor sign-in is already on. Turn it off first to replace it.', 409);
      const secret = newSecret();
      q.setTotpPending.run(secret, userId);
      return { secret, uri: otpauthUri(secret, u.email) };
    },
    enableTwoFactor(userId, code) {
      const u = q.userById.get(userId);
      if (!u?.totp_pending) throw new DomainError('Start two-factor setup first.', 409);
      const counter = verifyTotp(u.totp_pending, String(code ?? ''));
      if (counter === null) throw new DomainError('That code is not valid. Check the time on your device and try the current code.', 400);
      const codes = Array.from({ length: RECOVERY_CODES }, recoveryCode);
      return tx(() => {
        q.enableTotp.run(counter, userId);
        q.setRecovery.run(JSON.stringify(codes.map(c => sha256(normalizeRecovery(c)))), userId);
        accessRecord(u.org_id, u.email, 'two-factor-on', { target: u.email });
        return { user: publicUser(q.userById.get(userId)), recoveryCodes: codes };
      });
    },
    /** Replaces the recovery codes. Needs the password, so a borrowed session alone cannot do it. */
    newRecoveryCodes(userId, password) {
      const u = q.userById.get(userId);
      if (!u?.totp_secret) throw new DomainError('Turn on two-factor sign-in first.', 409);
      if (!checkPassword(typeof password === 'string' ? password : '', u.password_hash)) throw new DomainError('Current password is incorrect.', 403);
      const codes = Array.from({ length: RECOVERY_CODES }, recoveryCode);
      return tx(() => {
        q.setRecovery.run(JSON.stringify(codes.map(c => sha256(normalizeRecovery(c)))), userId);
        accessRecord(u.org_id, u.email, 'recovery-codes-created', { target: u.email, count: codes.length });
        return { recoveryCodes: codes, user: publicUser(q.userById.get(userId)) };
      });
    },
    disableTwoFactor(userId, password, code) {
      const u = q.userById.get(userId);
      if (!u?.totp_secret) throw new DomainError('Two-factor sign-in is not on.', 409);
      if (!checkPassword(typeof password === 'string' ? password : '', u.password_hash)) throw new DomainError('Current password is incorrect.', 403);
      if (verifyTotp(u.totp_secret, String(code ?? ''), { lastCounter: u.totp_last }) === null) throw new DomainError('That code is not valid.', 400);
      return tx(() => {
        q.disableTotp.run(userId);
        accessRecord(u.org_id, u.email, 'two-factor-off', { target: u.email });
        return publicUser(q.userById.get(userId));
      });
    },
    ownersWithTwoFactor: orgId => q.ownersWithTotp.get(orgId).n,
    /** Saved before the result is recorded, so a crash in between does not lose a finished external call. */
    saveProviderResult(orgId, intentId, adapter, result) { q.saveResult.run(orgId, intentId, adapter, JSON.stringify(result), now()); },
    providerResult(orgId, intentId) { const row = q.result.get(orgId, intentId); return row ? JSON.parse(row.body) : null; },
    /** Records a webhook event id; returns false if it was already seen (a provider retry). */
    firstWebhookDelivery(provider, eventId, orgId) { return q.insertWebhook.run(provider, eventId, orgId, now()).changes === 1; },
    createSession(userId, { userAgent = null, ip = null } = {}) {
      const token = randomBytes(32).toString('base64url');
      q.purgeSessions.run(Date.now());
      q.insertSession.run(sha256(token), userId, Date.now() + SESSION_TTL_MS, now(), typeof userAgent === 'string' ? userAgent.slice(0, 200) : null, typeof ip === 'string' ? ip.slice(0, 64) : null, Date.now());
      return { token, expiresAt: Date.now() + SESSION_TTL_MS };
    },
    sessionUser(token) {
      if (typeof token !== 'string' || !token) return null;
      const hash = sha256(token);
      const row = q.session.get(hash);
      if (!row || row.expires_at < Date.now() || row.disabled) return null;
      if (!row.last_seen || Date.now() - row.last_seen > SESSION_TOUCH_MS) q.touchSession.run(Date.now(), hash);
      return publicUser(row);
    },
    /** A person's own active sessions. The id is a prefix of the token's hash: it identifies, but cannot rebuild, the token. */
    listSessions(userId, currentToken) {
      const current = typeof currentToken === 'string' && currentToken ? sha256(currentToken) : null;
      return q.sessionsByUser.all(userId, Date.now()).map(r => ({ id: r.token_hash.slice(0, 16), current: r.token_hash === current, createdAt: r.created_at,
        lastSeenAt: r.last_seen ? new Date(r.last_seen).toISOString() : null, expiresAt: new Date(r.expires_at).toISOString(), userAgent: r.user_agent, ip: r.ip }));
    },
    /** Ends one of the person's other sessions, or all of them (sessionId omitted). The current session is never ended here. */
    endSessions(userId, currentToken, sessionId) {
      const u = q.userById.get(userId);
      if (!u) throw new DomainError('User not found.', 404);
      const current = typeof currentToken === 'string' && currentToken ? sha256(currentToken) : '';
      if (sessionId !== undefined && !/^[0-9a-f]{16}$/.test(String(sessionId))) throw new DomainError('Session not found.', 404);
      return tx(() => {
        const ended = sessionId === undefined ? q.deleteOtherSessions.run(userId, current).changes : q.deleteUserSession.run(userId, sessionId, current).changes;
        if (sessionId !== undefined && !ended) throw new DomainError('Session not found, or it is the one you are using.', 404);
        if (ended) accessRecord(u.org_id, u.email, 'sessions-revoked', { target: u.email, count: ended });
        return { ended };
      });
    },
    deleteSession(token) { if (token) q.deleteSession.run(sha256(token)); },
    listUsers: orgId => q.usersByOrg.all(orgId).map(u => ({ id: u.id, email: u.email, name: u.name, role: u.role, disabled: !!u.disabled, twoFactor: !!u.two_factor, createdAt: u.created_at })),
    createUser(orgId, { email, name, role }, by) {
      const e = validEmail(email);
      if (!ROLES.includes(role)) throw new DomainError(`Role must be one of: ${ROLES.join(', ')}.`);
      if (q.userByEmail.get(e)) throw new DomainError('That email is already registered.', 409);
      const temporaryPassword = randomBytes(12).toString('base64url');
      const userId = id();
      return tx(() => {
        q.insertUser.run(userId, orgId, e, typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : e.split('@')[0], role, hashPassword(temporaryPassword), now());
        accessRecord(orgId, by, 'member-added', { target: e, role });
        return { user: publicUser(q.userById.get(userId)), temporaryPassword };
      });
    },
    updateUser(orgId, userId, { role, disabled }, actingUserId, by) {
      const u = q.userById.get(userId);
      if (!u || u.org_id !== orgId) throw new DomainError('User not found.', 404);
      if (userId === actingUserId) throw new DomainError('You cannot change your own role or access.', 409);
      return tx(() => {
        if (role !== undefined) {
          if (!ROLES.includes(role)) throw new DomainError(`Role must be one of: ${ROLES.join(', ')}.`);
          q.setRole.run(role, userId, orgId);
          if (role !== u.role) accessRecord(orgId, by, 'role-changed', { target: u.email, from: u.role, to: role });
        }
        if (disabled !== undefined) {
          q.setDisabled.run(disabled ? 1 : 0, userId, orgId);
          if (disabled) { q.deleteUserSessions.run(userId); q.deleteUserResets.run(userId); }
          if (Boolean(disabled) !== Boolean(u.disabled)) accessRecord(orgId, by, disabled ? 'member-disabled' : 'member-enabled', { target: u.email });
        }
        const owners = q.usersByOrg.all(orgId).filter(x => x.role === 'owner' && !x.disabled).length;
        if (!owners) throw new DomainError('An organization must keep at least one active owner.', 409);
        return publicUser(q.userById.get(userId));
      });
    },
    /** An owner's recovery path for a member who forgot their password: a new temporary password, all sessions ended. */
    resetPassword(orgId, userId, actingUserId, by) {
      const u = q.userById.get(userId);
      if (!u || u.org_id !== orgId) throw new DomainError('User not found.', 404);
      if (userId === actingUserId) throw new DomainError('Use "Change password" for your own account.', 409);
      const temporaryPassword = randomBytes(12).toString('base64url');
      return tx(() => {
        q.setPassword.run(hashPassword(temporaryPassword), userId);
        q.deleteUserSessions.run(userId);
        q.deleteUserResets.run(userId);
        accessRecord(orgId, by, 'password-reset', { target: u.email });
        return { user: publicUser(q.userById.get(userId)), temporaryPassword };
      });
    },
    /** An owner's recovery path for a member who lost their authenticator and recovery codes. Ends their sessions. */
    resetTwoFactor(orgId, userId, actingUserId, by) {
      const u = q.userById.get(userId);
      if (!u || u.org_id !== orgId) throw new DomainError('User not found.', 404);
      if (userId === actingUserId) throw new DomainError('Another owner must reset your two-factor sign-in.', 409);
      if (!u.totp_secret) throw new DomainError('Two-factor sign-in is not on for this person.', 409);
      return tx(() => {
        q.disableTotp.run(userId);
        q.deleteUserSessions.run(userId);
        accessRecord(orgId, by, 'two-factor-reset', { target: u.email });
        return publicUser(q.userById.get(userId));
      });
    },
    /**
     * Starts a password reset by email. Returns { token, email } to send, or null when there is nothing to
     * send (unknown or disabled account). Callers must answer both cases the same way. A new request
     * replaces any earlier link for that person. Links work once and expire after RESET_TTL_MS.
     */
    requestPasswordReset(email) {
      const u = typeof email === 'string' ? q.userByEmail.get(email.trim().toLowerCase()) : null;
      if (!u || u.disabled) return null;
      const token = randomBytes(32).toString('base64url');
      tx(() => {
        q.purgeResets.run(Date.now());
        q.deleteUserResets.run(u.id);
        q.insertReset.run(sha256(token), u.id, Date.now() + RESET_TTL_MS, now());
        accessRecord(u.org_id, u.email, 'password-reset-requested', { target: u.email });
      });
      return { token, email: u.email, name: u.name || '' };
    },
    /** Completes a reset: sets the password, ends every session and retires the link. Two-factor sign-in stays on. */
    completePasswordReset(token, next) {
      const row = typeof token === 'string' && token.length <= 100 ? q.resetByHash.get(sha256(token)) : null;
      if (!row || row.expires_at < Date.now() || row.disabled) throw new DomainError('This reset link is not valid or has expired. Ask for a new one.', 400);
      const hash = hashPassword(validPassword(next));
      return tx(() => {
        // Consume first: a link that was used meanwhile cannot set a second password.
        if (!q.deleteUserResets.run(row.user_id).changes) throw new DomainError('This reset link is not valid or has expired. Ask for a new one.', 400);
        q.setPassword.run(hash, row.user_id);
        q.deleteUserSessions.run(row.user_id);
        accessRecord(row.org_id, row.email, 'password-reset-by-email', { target: row.email });
        return publicUser(q.userById.get(row.user_id));
      });
    },
    changePassword(userId, current, next) {
      const u = q.userById.get(userId);
      if (!u || !checkPassword(typeof current === 'string' ? current : '', u.password_hash)) throw new DomainError('Current password is incorrect.', 403);
      const hash = hashPassword(validPassword(next));
      tx(() => {
        q.setPassword.run(hash, userId);
        q.deleteUserSessions.run(userId);
        q.deleteUserResets.run(userId);
        accessRecord(u.org_id, u.email, 'password-changed', { target: u.email });
      });
    },
    createApiKey(orgId, { name, role }, createdBy) {
      const label = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : '';
      if (!label) throw new DomainError('API key name is required.');
      if (!['viewer', 'auditor', 'operator'].includes(role)) throw new DomainError('API keys may be viewer, auditor or operator; owner authority requires an interactive user.');
      const key = `axk_${randomBytes(24).toString('base64url')}`;
      const keyId = id();
      return tx(() => {
        q.insertKey.run(keyId, orgId, label, role, sha256(key), key.slice(0, 10), createdBy, now());
        accessRecord(orgId, createdBy, 'api-key-created', { name: label, role });
        return { key, id: keyId, name: label, role };
      });
    },
    apiKeyPrincipal(key) {
      const row = typeof key === 'string' && key.startsWith('axk_') ? q.keyByHash.get(sha256(key)) : null;
      return row ? { id: `key:${row.id}`, orgId: row.org_id, email: null, name: `API key ${row.name}`, role: row.role, apiKey: true } : null;
    },
    listApiKeys: orgId => q.keysByOrg.all(orgId),
    revokeApiKey(orgId, keyId, by) {
      tx(() => {
        if (!q.revokeKey.run(now(), keyId, orgId).changes) throw new DomainError('API key not found or already revoked.', 404);
        const row = q.keysByOrg.all(orgId).find(k => k.id === keyId);
        accessRecord(orgId, by, 'api-key-revoked', { name: row?.name || keyId });
      });
    },
    org: orgId => q.orgById.get(orgId),

    // ---- workspace ----------------------------------------------------------
    orgIds: () => q.orgIds.all().map(r => r.org_id),
    raw: orgId => readState(orgId),
    get: orgId => engine.present(readState(orgId)),
    dispatch(orgId, action, payload = {}, actor) {
      return tx(() => {
        let input = payload;
        if (action === 'reverse') {
          const row = q.journalById.get(orgId, payload?.entryId);
          input = { entry: row ? JSON.parse(row.body) : null };
        }
        const result = engine.mutate(readState(orgId), action, input, actor);
        q.updateWorkspace.run(JSON.stringify(result.state), now(), orgId);
        appendRecords(orgId, result.journal, result.audit);
        return result.state;
      });
    },
    journal(orgId, { limit = 100, offset = 0, agentId } = {}) {
      const rows = agentId ? q.journalAgentPage.all(orgId, agentId, limit, offset) : q.journalPage.all(orgId, limit, offset);
      return rows.map(r => ({ ...JSON.parse(r.body), hash: r.hash }));
    },
    journalAll: orgId => q.journalAll.all(orgId).map(r => ({ ...JSON.parse(r.body), hash: r.hash })),
    audit(orgId, { limit = 100, offset = 0 } = {}) { return q.auditPage.all(orgId, limit, offset).map(r => ({ ...JSON.parse(r.body), hash: r.hash })); },
    auditAll: orgId => q.auditAll.all(orgId).map(r => ({ ...JSON.parse(r.body), hash: r.hash })),
    verify(orgId) {
      const check = rows => {
        let head = GENESIS, count = 0;
        for (const row of rows) {
          count++;
          const body = JSON.parse(row.body);
          if (row.prev_hash !== head || sha256(head + canonical(body)) !== row.hash) return { ok: false, count, brokenAtSeq: body.seq, head };
          head = row.hash;
        }
        return { ok: true, count, head };
      };
      const journalRows = q.journalAll.all(orgId);
      const journal = check(journalRows);
      const audit = check(q.auditAll.all(orgId));
      const state = readState(orgId);
      let balances = { ok: false };
      try {
        const rebuilt = rebuildBalances(journalRows.map(r => JSON.parse(r.body)));
        balances = { ok: canonical(rebuilt) === canonical(state.balances), accounts: Object.keys(rebuilt).length };
      } catch (error) { balances = { ok: false, error: error.message }; }
      const sequence = { ok: journal.count === state.chain.journal && audit.count === state.chain.audit };
      return { ok: journal.ok && audit.ok && balances.ok && sequence.ok, journal, audit, balances, sequence, checkedAt: now(), note: 'Hash chains detect modification relative to this database. Signed checkpoints, kept or published outside it, detect a wholesale rewrite.' };
    },
    // ---- signed checkpoints ---------------------------------------------------
    /**
     * Records the current heads of both hash chains, the balances and the previous checkpoint, signed with
     * the server's key. Refused unless the chains verify. Skipped when nothing changed since the last one.
     */
    createCheckpoint(orgId, signer = null, { force = false } = {}) {
      return tx(() => {
        const v = store.verify(orgId);
        if (!v.ok) throw new DomainError('The hash chains do not verify; no checkpoint was written. Investigate before continuing.', 409);
        const last = q.lastCheckpoint.get(orgId);
        const prev = last ? JSON.parse(last.body) : null;
        if (!force && prev && prev.journal.head === v.journal.head && prev.audit.head === v.audit.head) return null;
        const body = { version: 1, orgId, seq: (prev?.seq || 0) + 1, at: now(), journal: { count: v.journal.count, head: v.journal.head }, audit: { count: v.audit.count, head: v.audit.head },
          balancesHash: sha256(canonical(readState(orgId).balances)), previous: last?.hash || GENESIS, keyId: signer?.keyId || null, algorithm: signer ? signer.algorithm : null };
        const text = canonical(body);
        const hash = sha256(text);
        const signature = signer ? signer.sign(text) : null;
        q.insertCheckpoint.run(orgId, body.seq, body.at, JSON.stringify(body), hash, signature, body.keyId);
        return { ...body, hash, signature };
      });
    },
    checkpoints: (orgId, limit = 50) => q.checkpointPage.all(orgId, limit).map(r => ({ ...JSON.parse(r.body), hash: r.hash, signature: r.signature, publishedAt: r.published_at || null })),
    unpublishedCheckpoints: (orgId, target) => q.unpublished.all(orgId, target).map(r => ({ ...JSON.parse(r.body), hash: r.hash, signature: r.signature })),
    markCheckpointPublished(orgId, seq, target) { q.publish.run(orgId, seq, target, now()); },

    // ---- alert log -------------------------------------------------------------
    /** Opens alerts that are new, reopens cleared ones that came back, and closes those no longer present. */
    syncAlerts(orgId, current) {
      return tx(() => {
        const open = new Map(q.openAlerts.all(orgId).map(r => [r.key, r]));
        let opened = 0, resolved = 0;
        for (const a of current) {
          if (open.has(a.key)) { open.delete(a.key); continue; }
          const existing = q.alertByKey.get(orgId, a.key);
          if (existing) q.reopenAlert.run(a.severity, a.area, a.title, a.detail, now(), orgId, a.key); else q.insertAlert.run(orgId, a.key, a.severity, a.area, a.title, a.detail, now());
          opened++;
        }
        for (const key of open.keys()) { q.resolveAlert.run(now(), orgId, key); resolved++; }
        return { opened, resolved };
      });
    },
    alertDeliveries: orgId => q.alertDeliveries.all(orgId),
    markAlertSent(orgId, key, kind) { (kind === 'resolved' ? q.alertSentResolved : q.alertSentOpen).run(now(), orgId, key); },
    markAlertFailed(orgId, key, error) { q.alertFailed.run(String(error).slice(0, 200), orgId, key); },
    alertHistory: (orgId, limit = 50) => q.alertHistory.all(orgId, limit).map(r => ({ key: r.key, severity: r.severity, area: r.area, title: r.title, detail: r.detail, openedAt: r.opened_at, resolvedAt: r.resolved_at, sentAt: r.open_sent_at, resolvedSentAt: r.resolved_sent_at, attempts: r.attempts, lastError: r.last_error })),

    backup(destination) { db.exec(`VACUUM INTO '${String(destination).replaceAll("'", "''")}'`); },
    ping() { return db.prepare('SELECT 1 AS ok').get().ok === 1; },
    close: () => db.close(),
  };
  return store;
}
