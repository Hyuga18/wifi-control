import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeMac } from "../domain/rules.js";
import type {
  ConnectedStation,
  ControlMode,
  DesiredSpeedLimit,
  DeviceSchedule,
  DeviceTimer,
} from "../domain/types.js";

export interface StoredDevice {
  mac: string;
  nickname: string | null;
  lastHostname: string;
  lastIp: string;
  firstSeenAt: string;
  lastSeenAt: string;
  known: boolean;
  isAdmin: boolean;
}

export class DeviceStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS devices (
        mac TEXT PRIMARY KEY,
        nickname TEXT,
        last_hostname TEXT NOT NULL DEFAULT '',
        last_ip TEXT NOT NULL DEFAULT '',
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        known INTEGER NOT NULL DEFAULT 0,
        is_admin INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS speed_limits (
        mac TEXT PRIMARY KEY,
        download_kbps INTEGER NOT NULL,
        upload_kbps INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS device_timers (
        mac TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        download_kbps INTEGER,
        upload_kbps INTEGER,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS device_schedules (
        mac TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        download_kbps INTEGER,
        upload_kbps INTEGER,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        enforced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // Idempotent upgrades for existing SQLite files.
    const deviceCols = this.db.prepare(`PRAGMA table_info(devices)`).all() as Array<{ name?: string }>;
    if (!deviceCols.some((c) => c.name === "is_admin")) {
      this.db.exec(`ALTER TABLE devices ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0`);
    }
    const schedCols = this.db.prepare(`PRAGMA table_info(device_schedules)`).all() as Array<{ name?: string }>;
    if (!schedCols.some((c) => c.name === "enforced")) {
      this.db.exec(`ALTER TABLE device_schedules ADD COLUMN enforced INTEGER NOT NULL DEFAULT 0`);
    }
  }

  close(): void {
    this.db.close();
  }

  upsertSeenStations(stations: ConnectedStation[], adminMac: string | null): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO devices (mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known)
      VALUES (?, NULL, ?, ?, ?, ?, ?)
      ON CONFLICT(mac) DO UPDATE SET
        last_hostname = CASE WHEN excluded.last_hostname != '' THEN excluded.last_hostname ELSE devices.last_hostname END,
        last_ip = CASE WHEN excluded.last_ip != '' THEN excluded.last_ip ELSE devices.last_ip END,
        last_seen_at = excluded.last_seen_at,
        known = CASE WHEN excluded.known = 1 THEN 1 ELSE devices.known END
    `);

    for (const s of stations) {
      const mac = normalizeMac(s.mac);
      const isAdmin = adminMac ? mac === normalizeMac(adminMac) : false;
      stmt.run(mac, s.hostname, s.ip, now, now, isAdmin ? 1 : 0);
    }
  }

  listDevices(): StoredDevice[] {
    const rows = this.db
      .prepare(
        `SELECT mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known, is_admin
         FROM devices
         ORDER BY last_seen_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      mac: String(r.mac),
      nickname: r.nickname ? String(r.nickname) : null,
      lastHostname: String(r.last_hostname ?? ""),
      lastIp: String(r.last_ip ?? ""),
      firstSeenAt: String(r.first_seen_at),
      lastSeenAt: String(r.last_seen_at),
      known: Number(r.known) === 1,
      isAdmin: Number(r.is_admin) === 1,
    }));
  }

  getDevice(mac: string): StoredDevice | null {
    const normalized = normalizeMac(mac);
    const r = this.db
      .prepare(
        `SELECT mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known, is_admin
         FROM devices WHERE mac = ?`,
      )
      .get(normalized) as Record<string, unknown> | undefined;

    if (!r) return null;
    return {
      mac: String(r.mac),
      nickname: r.nickname ? String(r.nickname) : null,
      lastHostname: String(r.last_hostname ?? ""),
      lastIp: String(r.last_ip ?? ""),
      firstSeenAt: String(r.first_seen_at),
      lastSeenAt: String(r.last_seen_at),
      known: Number(r.known) === 1,
      isAdmin: Number(r.is_admin) === 1,
    };
  }

  listAdminMacs(): string[] {
    const rows = this.db
      .prepare(`SELECT mac FROM devices WHERE is_admin = 1`)
      .all() as Array<{ mac?: unknown }>;
    return rows.map((r) => String(r.mac));
  }

  setAdmin(mac: string, isAdmin: boolean): StoredDevice {
    const normalized = normalizeMac(mac);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO devices (mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known, is_admin)
         VALUES (?, NULL, '', '', ?, ?, ?, ?)
         ON CONFLICT(mac) DO UPDATE SET
           is_admin = excluded.is_admin,
           known = CASE WHEN excluded.is_admin = 1 THEN 1 ELSE devices.known END`,
      )
      .run(normalized, now, now, isAdmin ? 1 : 0, isAdmin ? 1 : 0);
    return this.getDevice(normalized)!;
  }

  setNickname(mac: string, nickname: string | null): StoredDevice {
    const normalized = normalizeMac(mac);
    const cleaned = nickname?.trim() ? nickname.trim().slice(0, 64) : null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO devices (mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known)
         VALUES (?, ?, '', '', ?, ?, 1)
         ON CONFLICT(mac) DO UPDATE SET
           nickname = excluded.nickname,
           known = 1`,
      )
      .run(normalized, cleaned, now, now);
    return this.getDevice(normalized)!;
  }

  markKnown(mac: string, known = true): void {
    const normalized = normalizeMac(mac);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO devices (mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known)
         VALUES (?, NULL, '', '', ?, ?, ?)
         ON CONFLICT(mac) DO UPDATE SET known = excluded.known`,
      )
      .run(normalized, now, now, known ? 1 : 0);
  }

  listSpeedLimits(): DesiredSpeedLimit[] {
    const rows = this.db
      .prepare(
        `SELECT mac, download_kbps, upload_kbps
         FROM speed_limits
         ORDER BY updated_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      mac: String(r.mac),
      downloadKBps: Number(r.download_kbps),
      uploadKBps: Number(r.upload_kbps),
    }));
  }

  setSpeedLimit(mac: string, downloadKBps: number, uploadKBps: number): void {
    const normalized = normalizeMac(mac);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO speed_limits (mac, download_kbps, upload_kbps, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(mac) DO UPDATE SET
           download_kbps = excluded.download_kbps,
           upload_kbps = excluded.upload_kbps,
           updated_at = excluded.updated_at`,
      )
      .run(normalized, Math.round(downloadKBps), Math.round(uploadKBps), now);
  }

  removeSpeedLimit(mac: string): void {
    const normalized = normalizeMac(mac);
    this.db.prepare(`DELETE FROM speed_limits WHERE mac = ?`).run(normalized);
  }

  listTimers(): DeviceTimer[] {
    const rows = this.db
      .prepare(`SELECT mac, kind, download_kbps, upload_kbps, expires_at FROM device_timers`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      mac: String(r.mac),
      kind: r.kind === "block" ? "block" : "limit",
      downloadKBps: r.download_kbps === null ? null : Number(r.download_kbps),
      uploadKBps: r.upload_kbps === null ? null : Number(r.upload_kbps),
      expiresAt: String(r.expires_at),
    }));
  }

  setTimer(timer: DeviceTimer): void {
    const mac = normalizeMac(timer.mac);
    this.db
      .prepare(
        `INSERT INTO device_timers (mac, kind, download_kbps, upload_kbps, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(mac) DO UPDATE SET
           kind = excluded.kind,
           download_kbps = excluded.download_kbps,
           upload_kbps = excluded.upload_kbps,
           expires_at = excluded.expires_at`,
      )
      .run(mac, timer.kind, timer.downloadKBps, timer.uploadKBps, timer.expiresAt);
  }

  removeTimer(mac: string): void {
    this.db.prepare(`DELETE FROM device_timers WHERE mac = ?`).run(normalizeMac(mac));
  }

  listSchedules(): DeviceSchedule[] {
    const rows = this.db
      .prepare(
        `SELECT mac, kind, download_kbps, upload_kbps, start_time, end_time, enabled, enforced FROM device_schedules`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      mac: String(r.mac),
      kind: r.kind === "block" ? "block" : "limit",
      downloadKBps: r.download_kbps === null ? null : Number(r.download_kbps),
      uploadKBps: r.upload_kbps === null ? null : Number(r.upload_kbps),
      startTime: String(r.start_time),
      endTime: String(r.end_time),
      enabled: Number(r.enabled) === 1,
      enforced: Number(r.enforced) === 1,
    }));
  }

  setSchedule(schedule: DeviceSchedule): void {
    const mac = normalizeMac(schedule.mac);
    this.db
      .prepare(
        `INSERT INTO device_schedules (mac, kind, download_kbps, upload_kbps, start_time, end_time, enabled, enforced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(mac) DO UPDATE SET
           kind = excluded.kind,
           download_kbps = excluded.download_kbps,
           upload_kbps = excluded.upload_kbps,
           start_time = excluded.start_time,
           end_time = excluded.end_time,
           enabled = excluded.enabled,
           enforced = excluded.enforced`,
      )
      .run(
        mac,
        schedule.kind,
        schedule.downloadKBps,
        schedule.uploadKBps,
        schedule.startTime,
        schedule.endTime,
        schedule.enabled ? 1 : 0,
        schedule.enforced ? 1 : 0,
      );
  }

  setScheduleEnforced(mac: string, enforced: boolean): void {
    this.db
      .prepare(`UPDATE device_schedules SET enforced = ? WHERE mac = ?`)
      .run(enforced ? 1 : 0, normalizeMac(mac));
  }

  removeSchedule(mac: string): void {
    this.db.prepare(`DELETE FROM device_schedules WHERE mac = ?`).run(normalizeMac(mac));
  }

  getMode(): ControlMode {
    const row = this.db
      .prepare(`SELECT value FROM app_state WHERE key = 'control_mode'`)
      .get() as { value?: unknown } | undefined;
    const val = String(row?.value ?? "normal");
    return val === "work" || val === "gaming" ? val : "normal";
  }

  setMode(mode: ControlMode): void {
    this.db
      .prepare(
        `INSERT INTO app_state (key, value) VALUES ('control_mode', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(mode);
  }
}
