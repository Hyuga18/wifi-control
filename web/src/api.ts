export type ControlMode = "normal" | "work" | "gaming";

export interface RouterTelemetry {
  networkType: string;
  provider: string;
  signalBars: number;
  rsrpDbm: number | null;
  band: string;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  monthlyRxBytes: number;
  monthlyTxBytes: number;
  smsUnread: number;
}

export interface SmsMessage {
  id: string;
  sender: string;
  body: string;
  date: string;
  unread: boolean;
}

export interface DeviceView {
  mac: string;
  name: string;
  nickname: string | null;
  hostname: string;
  ip: string;
  connection: "wifi" | "lan" | "offline";
  online: boolean;
  known: boolean;
  isAdmin: boolean;
  isHost: boolean;
  blocked: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  speedLimit: {
    downloadMbps: number;
    uploadMbps: number;
    downloadKBps: number;
    uploadKBps: number;
    enforced: boolean;
  } | null;
  timer: {
    kind: "block" | "limit";
    expiresAt: string;
    remainingMinutes: number;
  } | null;
  schedule: {
    kind: "block" | "limit";
    startTime: string;
    endTime: string;
    downloadKBps: number | null;
    uploadKBps: number | null;
    enabled: boolean;
    activeNow: boolean;
  } | null;
}

export interface DashboardView {
  routerReachable: boolean;
  routerHost: string;
  error: string | null;
  firmware: string;
  mode: ControlMode;
  telemetry: RouterTelemetry | null;
  capabilities: {
    firmware: string;
    macFilter: boolean;
    maxMacFilterRules: number;
    rateLimit: boolean;
    maxRateLimitRules: number;
    rateLimitUnit: "KB/s";
    urlFilter: boolean;
    maxUrlFilterRules: number;
  };
  aclMode: "off" | "whitelist" | "blacklist";
  wifiLocked: boolean;
  adminMac: string | null;
  slots: {
    macFilterUsed: number;
    macFilterMax: number;
    rateLimitUsed: number;
    rateLimitMax: number;
    urlFilterUsed: number;
    urlFilterMax: number;
  };
  online: DeviceView[];
  offline: DeviceView[];
  newDeviceCount: number;
  syncedAt: string;
}

export interface BlockedAppItem {
  id: string;
  name: string;
  blocked: boolean;
}

export interface BlockedSitesView {
  provider: "nextdns" | "router";
  profileId: string | null;
  maxSlots: number | null;
  sites: Array<{ id: string; domain: string }>;
  apps: BlockedAppItem[];
}

export interface WifiSettingsView {
  ssid: string;
  password: string;
  authMode: string;
  broadcastSsid: boolean;
  maxStations: number;
}

export interface AuthStatusView {
  pinRequired: boolean;
  authorized: boolean;
}

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 && path !== "/api/auth/login" && path !== "/api/auth/status") {
    onUnauthorized?.();
  }
  if (!res.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  authStatus: () => request<AuthStatusView>("/api/auth/status"),
  login: (pin: string) => request<{ ok: true }>("/api/auth/login", { method: "POST", body: JSON.stringify({ pin }) }),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST" }),

  getDashboard: () => request<DashboardView>("/api/dashboard"),
  renameDevice: (mac: string, nickname: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}`, {
      method: "PATCH",
      body: JSON.stringify({ nickname }),
    }),
  acknowledgeDevice: (mac: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}`, {
      method: "PATCH",
      body: JSON.stringify({ known: true }),
    }),
  setDeviceAdmin: (mac: string, isAdmin: boolean) =>
    request(`/api/devices/${encodeURIComponent(mac)}`, {
      method: "PATCH",
      body: JSON.stringify({ isAdmin }),
    }),
  blockDevice: (mac: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}/block`, { method: "POST" }),
  unblockDevice: (mac: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}/unblock`, { method: "POST" }),
  setSpeedLimit: (
    mac: string,
    payload: { downloadKBps: number; uploadKBps: number } | { downloadMbps: number; uploadMbps: number },
  ) =>
    request<{ ok: true; overflowMacs: string[] }>(`/api/devices/${encodeURIComponent(mac)}/speed-limit`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  clearSpeedLimit: (mac: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}/speed-limit`, { method: "DELETE" }),
  batchBlockDevices: (macs: string[], durationMinutes?: number) =>
    request<{ ok: true; count: number }>("/api/devices/batch/block", {
      method: "POST",
      body: JSON.stringify(durationMinutes ? { macs, durationMinutes } : { macs }),
    }),
  batchUnblockDevices: (macs: string[]) =>
    request<{ ok: true; count: number }>("/api/devices/batch/unblock", {
      method: "POST",
      body: JSON.stringify({ macs }),
    }),
  batchSetSpeedLimit: (
    macs: string[],
    payload:
      | { downloadKBps: number; uploadKBps: number; durationMinutes?: number }
      | { downloadMbps: number; uploadMbps: number; durationMinutes?: number },
  ) =>
    request<{ ok: true; count: number; overflowMacs: string[] }>("/api/devices/batch/speed-limit", {
      method: "PUT",
      body: JSON.stringify({ macs, ...payload }),
    }),
  batchClearSpeedLimit: (macs: string[]) =>
    request<{ ok: true; count: number }>("/api/devices/batch/clear-speed-limit", {
      method: "POST",
      body: JSON.stringify({ macs }),
    }),
  setWifiLock: (locked: boolean) =>
    request("/api/access-control/lock", {
      method: "PUT",
      body: JSON.stringify({ locked }),
    }),

  getBlockedSites: () => request<BlockedSitesView>("/api/blocked-sites"),
  addBlockedSite: (domain: string) =>
    request<BlockedSitesView>("/api/blocked-sites", {
      method: "POST",
      body: JSON.stringify({ domain }),
    }),
  batchAddBlockedSites: (domains: string[]) =>
    request<BlockedSitesView & { added: string[]; skipped: string[] }>("/api/blocked-sites/batch", {
      method: "POST",
      body: JSON.stringify({ domains }),
    }),
  removeBlockedSite: (id: string) =>
    request<BlockedSitesView>(`/api/blocked-sites/${encodeURIComponent(id)}`, { method: "DELETE" }),
  batchRemoveBlockedSites: (ids: string[]) =>
    request<BlockedSitesView>("/api/blocked-sites/batch/delete", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  setBlockedApp: (appId: string, blocked: boolean) =>
    request<BlockedSitesView>(`/api/blocked-apps/${encodeURIComponent(appId)}`, {
      method: "PUT",
      body: JSON.stringify({ blocked }),
    }),

  getWifi: () => request<WifiSettingsView>("/api/wifi"),
  updateWifiPassword: (password: string) =>
    request("/api/wifi/password", {
      method: "PUT",
      body: JSON.stringify({ password }),
    }),

  setMode: (mode: ControlMode) =>
    request<{ ok: true; mode: ControlMode; affectedDevices: number; overflowMacs: string[] }>("/api/mode", {
      method: "PUT",
      body: JSON.stringify({ mode }),
    }),
  setDeviceTimer: (
    mac: string,
    payload: { kind: "block" | "limit"; durationMinutes: number; downloadKBps?: number; uploadKBps?: number },
  ) =>
    request(`/api/devices/${encodeURIComponent(mac)}/timer`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  clearDeviceTimer: (mac: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}/timer`, { method: "DELETE" }),
  setDeviceSchedule: (
    mac: string,
    payload: {
      kind: "block" | "limit";
      startTime: string;
      endTime: string;
      downloadKBps?: number;
      uploadKBps?: number;
      enabled?: boolean;
    },
  ) =>
    request(`/api/devices/${encodeURIComponent(mac)}/schedule`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  clearDeviceSchedule: (mac: string) =>
    request(`/api/devices/${encodeURIComponent(mac)}/schedule`, { method: "DELETE" }),
  getSmsInbox: (limit = 12) => request<{ messages: SmsMessage[] }>(`/api/sms?limit=${limit}`),
  rebootRouter: () => request<{ ok: true }>("/api/router/reboot", { method: "POST" }),
};
