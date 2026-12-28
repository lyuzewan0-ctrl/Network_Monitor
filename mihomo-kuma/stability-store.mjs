import {monitorWindow} from './monitor-time.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const DB_FILE = new URL('./runtime/stability.sqlite', import.meta.url);
export const RETENTION_MS = 15 * 86400000;
export const VALID_TYPES = new Set(['success', 'timeout', 'connection_failure', 'http_status']);
export const BREAK_TYPES = new Set(['collection_error', 'config_change', 'paused', 'monitor_resume', 'service_start', 'service_stop']);

// The status returned by Kuma is deliberately never an input to this function.
// In pinned Mihomo v1.19.29, /delay returns 504 for its deadline and 503 for
// dial/TLS/request failure (including the unclassifiable zero-delay case).
export function classify(result) {
  if (result.provenance === 'acceptance') return 'acceptance';
  if (result.code === 'HTTP_204_VERIFIED' && result.phase === 'evidence') return 'success';
  if (result.code === 'EXPECTED_STATUS_FAILED' && result.phase === 'evidence') return 'http_status';
  if (result.phase === 'delay' && result.code === 'API_HTTP_504') return 'timeout';
  if (result.phase === 'delay' && result.code === 'API_HTTP_503') return 'connection_failure';
  return 'collection_error';
}

export class StabilityStore {
  constructor(file = DB_FILE, { readOnly = false } = {}) {
    if (!readOnly && file !== ':memory:') mkdirSync(path.dirname(file instanceof URL ? fileURLToPath(file) : file), { recursive: true });
    this.db = new DatabaseSync(file, { readOnly, timeout: 5000 });
    this.db.exec('PRAGMA busy_timeout=5000;');
    if (readOnly) return;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS nodes (
        key TEXT PRIMARY KEY, profile TEXT NOT NULL, name TEXT NOT NULL, region TEXT,
        monitor_id INTEGER, first_seen INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY, node_key TEXT NOT NULL, profile TEXT NOT NULL,
        session TEXT NOT NULL, round_id TEXT NOT NULL, started_at INTEGER NOT NULL,
        detected_at INTEGER NOT NULL, completed_at INTEGER, evidence_time TEXT,
        kind TEXT NOT NULL, raw_code TEXT NOT NULL, phase TEXT, latency REAL,
        admitted INTEGER NOT NULL DEFAULT 0, provenance TEXT NOT NULL DEFAULT 'production',
        exclusion TEXT, runtime_id TEXT, recorded_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS records_node_time ON records(node_key, detected_at, id);
      CREATE INDEX IF NOT EXISTS records_round ON records(round_id);
      CREATE TABLE IF NOT EXISTS schedule_delays (
        id TEXT PRIMARY KEY, ended INTEGER NOT NULL, delay INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS schedule_time ON schedule_delays(ended);
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, node_key TEXT, at INTEGER NOT NULL, kind TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_time ON events(at);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS record_versions (id TEXT PRIMARY KEY,source_id TEXT NOT NULL,config_version TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS record_versions_config ON record_versions(config_version,id);
      PRAGMA user_version=1;`);
  }
  transaction(fn) {
    const nested = this.db.isTransaction;
    const savepoint = 'store_' + (this.transactionSequence = (this.transactionSequence ?? 0) + 1);
    this.db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT'); return result; }
    catch (e) { this.db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK'); throw e; }
  }
  meta(key, value) {
    if (value !== undefined) this.db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run(key, JSON.stringify(value));
    const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get(key);
    return row ? JSON.parse(row.value) : null;
  }
  event(kind, at = Date.now(), key = null, id = randomUUID()) {
    this.db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)').run(id, key, at, kind);
  }
  start(now = Date.now()) {
    this.session = randomUUID();
    this.transaction(() => {
      this.db.prepare("UPDATE records SET kind='collection_error',raw_code='INTERRUPTED',exclusion='INTERRUPTED',completed_at=? WHERE kind='in_progress'").run(now);
      this.db.prepare("UPDATE records SET exclusion='UNCONFIRMED_ROUND' WHERE admitted=0 AND exclusion IS NULL").run();
      this.event('service_start', now);
      if (!this.meta('historyStart')) this.meta('historyStart', now);
      this.touch(now);
    });
    this.prune(now);
  }
  touch(now = Date.now()) { this.meta('producer', { session: this.session, pid: process.pid, heartbeat: now, state: 'running' }); }
  stop(now = Date.now()) {
    this.transaction(() => { this.event('service_stop', now); this.meta('producer', { session: this.session, heartbeat: now, state: 'stopped' }); });
  }
  syncNodes(profile, nodes, now = Date.now()) {
    this.transaction(() => {
      const previous = this.meta('profile');
      if (previous && previous !== profile) this.event('config_change', now);
      this.meta('profile', profile);
      const keys = new Set(nodes.map(n => n.key));
      for (const n of this.db.prepare('SELECT key FROM nodes WHERE active=1').all()) {
        if (!keys.has(n.key)) { this.event('paused', now, n.key); this.db.prepare('UPDATE nodes SET active=0 WHERE key=?').run(n.key); }
      }
      const existing=this.db.prepare('SELECT active,name,region,monitor_id FROM nodes WHERE key=?');
      for (const n of nodes) {
        const old=existing.get(n.key);
        if(old?.active&&old.name===n.name&&old.region===(n.region??null)&&
          (n.monitorId==null||n.monitorId===old.monitor_id))continue;
        if (old && !old.active) this.event('config_change', now, n.key);
        this.db.prepare(`INSERT INTO nodes VALUES (?,?,?,?,?,?,1) ON CONFLICT(key) DO UPDATE SET
          name=excluded.name,region=excluded.region,monitor_id=COALESCE(excluded.monitor_id,nodes.monitor_id),active=1`)
          .run(n.key, profile, n.name, n.region, n.monitorId ?? null, now);
      }
    });
  }
  begin(node, profile, roundId, now = Date.now(), id = randomUUID()) {
    if(node.configVersion)this.db.prepare('INSERT OR IGNORE INTO record_versions VALUES (?,?,?)').run(id,node.sourceId,node.configVersion);
    this.db.prepare(`INSERT OR IGNORE INTO records
      (id,node_key,profile,session,round_id,started_at,detected_at,kind,raw_code,runtime_id,recorded_at)
      VALUES (?,?,?,?,?,?,?,'in_progress','IN_PROGRESS',?,?)`)
      .run(id, node.key, profile, this.session, roundId, now, now, node.id, now);
    return id;
  }
  complete(id, result) {
    const kind = classify(result);
    const time = result.detectedAt ?? result.completedAt;
    if (!Number.isFinite(time)) throw new Error('DETECTION_TIME_REQUIRED');
    // First completion wins: retries of the same observation cannot add samples.
    this.db.prepare(`UPDATE records SET started_at=?,detected_at=?,completed_at=?,evidence_time=?,
      kind=?,raw_code=?,phase=?,latency=?,provenance=?,exclusion=? WHERE id=? AND kind='in_progress'`)
      .run(result.startedAt ?? time, time, result.completedAt ?? time, result.evidenceTime ?? null,
        kind, /^[A-Z0-9_]+$/.test(result.code) ? result.code : 'INTERNAL_ERROR', result.phase ?? null,
        Number.isFinite(result.ping) ? result.ping : null, result.provenance === 'acceptance' ? 'acceptance' : 'production',
        VALID_TYPES.has(kind) ? null : kind, id);
  }
  // A late, completed sampling round is one opportunity per member.
  // No credit for sleep, downtime, abandoned rounds or missing samples.
  scheduleDelays(start,end){
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='schedule_delays'").get())return new Map();
    return new Map(this.db.prepare('SELECT id,delay FROM schedule_delays WHERE ended>? AND ended<=?')
      .all(start,end).map(r=>[r.id,r.delay]));
  }
  confirm(roundId, invalidKeys = [], started, ended=Date.now()) {
    this.transaction(() => {
      this.db.prepare("UPDATE records SET admitted=1 WHERE round_id=? AND kind!='in_progress'").run(roundId);
      if(ended-started>60000)this.db.prepare('INSERT OR IGNORE INTO schedule_delays VALUES (?,?,?)')
        .run(roundId,ended,ended-started-60000);
      for (const key of invalidKeys) {
        this.db.prepare("UPDATE records SET admitted=0,exclusion='CONFIG_CHANGED' WHERE round_id=? AND node_key=?").run(roundId, key);
        this.event('config_change', Date.now(), key);
      }
    });
  }
  abandon(roundId, kind = 'collection_error') {
    this.transaction(() => {
      this.db.prepare("UPDATE records SET exclusion='ROUND_UNCONFIRMED' WHERE round_id=? AND admitted=0").run(roundId);
      this.event(kind);
    });
  }
  prune(now = Date.now()) {
    this.transaction(() => {
      // Keep the weekly window through confirmed breaks, bounded to 45 days.
      const cutoff=Math.min(now-RETENTION_MS,monitorWindow(this,now,7*86400000).start);
      this.db.prepare('DELETE FROM schedule_delays WHERE ended < ?').run(cutoff);
      this.db.prepare('DELETE FROM record_versions WHERE id IN (SELECT id FROM records WHERE detected_at < ?)').run(cutoff);
      this.db.prepare('DELETE FROM records WHERE detected_at < ?').run(cutoff);
      this.db.prepare('DELETE FROM events WHERE at < ?').run(cutoff);
    });
  }
  close() { this.db.close(); }
}
