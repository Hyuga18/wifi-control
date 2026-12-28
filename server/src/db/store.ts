import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeMac } from "../domain/rules.js";
import type { ConnectedStation, DesiredSpeedLimit } from "../domain/types.js";

export interface StoredDevice {
  mac: string;
  nickname: string | null;
  lastHostname: string;
  lastIp: string;
  firstSeenAt: string;
  lastSeenAt: string;
  known: boolean;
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
        known INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS speed_limits (
        mac TEXT PRIMARY KEY,
        download_kbps INTEGER NOT NULL,
        upload_kbps INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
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
        `SELECT mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known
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
    }));
  }

  getDevice(mac: string): StoredDevice | null {
    const normalized = normalizeMac(mac);
    const r = this.db
      .prepare(
        `SELECT mac, nickname, last_hostname, last_ip, first_seen_at, last_seen_at, known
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
    };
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
        `SELECT s.mac, s.download_kbps, s.upload_kbps, COALESCE(d.nickname, d.last_hostname, s.mac) AS label
         FROM speed_limits s
         LEFT JOIN devices d ON d.mac = s.mac
         ORDER BY s.updated_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      mac: String(r.mac),
      downloadKBps: Number(r.download_kbps),
      uploadKBps: Number(r.upload_kbps),
      label: String(r.label ?? r.mac),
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
}
