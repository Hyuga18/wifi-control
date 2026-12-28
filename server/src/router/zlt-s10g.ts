import {
  MAX_MAC_FILTER_RULES,
  MAX_RATE_LIMIT_RULES,
  MAX_URL_FILTER_RULES,
  decodeSmsContent,
  normalizeMac,
  parseMacList,
  parseRateLimitRule,
  parseSmsDate,
  parseUrlFilterList,
  tryNormalizeMac,
} from "../domain/rules.js";
import type {
  AccessControlState,
  AclMode,
  ConnectedStation,
  RateLimitState,
  RouterAdapter,
  RouterCapabilities,
  RouterRateLimitRule,
  RouterTelemetry,
  SmsMessage,
  UrlFilterRule,
  WifiConfig,
} from "../domain/types.js";

export interface ZltS10gOptions {
  baseUrl: string;
  username: string;
  password: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const RATE_LIMIT_KEYS = Array.from({ length: MAX_RATE_LIMIT_RULES }, (_, i) => `RateLimitRules_${i}`);

function b64Encode(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

function b64Decode(value: string): string {
  if (!value) return "";
  try {
    return Buffer.from(value, "base64").toString("utf8");
  } catch {
    return value;
  }
}

function mapAclModeFromRouter(raw: string | undefined): AclMode {
  if (raw === "1") return "whitelist";
  if (raw === "2") return "blacklist";
  return "off";
}

function mapAclModeToRouter(mode: AclMode): string {
  if (mode === "whitelist") return "1";
  if (mode === "blacklist") return "2";
  return "0";
}

export class ZltS10gAdapter implements RouterAdapter {
  readonly routerHost: string;
  private readonly baseUrl: string;
  private readonly username: string;
  private readonly password: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  private cookies = new Map<string, string>();
  private csrfToken = "";
  private loggedIn = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ZltS10gOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.routerHost = new URL(this.baseUrl).host;
    this.username = options.username;
    this.password = options.password;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private cookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  private captureCookies(res: Response): void {
    const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
    const rawList = typeof getSetCookie === "function"
      ? getSetCookie.call(res.headers)
      : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie") as string]
        : [];

    for (const raw of rawList) {
      const firstPart = raw.split(";")[0]?.trim();
      if (!firstPart) continue;
      const eq = firstPart.indexOf("=");
      if (eq <= 0) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (val) {
        this.cookies.set(name, val);
      } else {
        this.cookies.delete(name);
      }
    }
  }

  private async requestJson(
    method: "GET" | "POST",
    path: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const search = new URLSearchParams(params);
      const url = method === "GET" ? `${this.baseUrl}${path}?${search.toString()}` : `${this.baseUrl}${path}`;
      const headers: Record<string, string> = {
        Referer: `${this.baseUrl}/index.html`,
        "X-Requested-With": "XMLHttpRequest",
      };
      const cookie = this.cookieHeader();
      if (cookie) headers.Cookie = cookie;
      if (method === "POST") {
        headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
      }

      const res = await this.fetchImpl(url, {
        method,
        headers,
        body: method === "POST" ? search.toString() : undefined,
        signal: controller.signal,
      });

      this.captureCookies(res);
      if (!res.ok) {
        throw new Error(`Router HTTP ${res.status} on ${path}`);
      }
      const text = await res.text();
      if (!text.trim()) {
        return {};
      }
      try {
        return JSON.parse(text) as Record<string, unknown>;
      } catch {
        const snippet = text.trim().slice(0, 80).replace(/\s+/g, " ");
        throw new Error(`Router returned non-JSON on ${path} (HTTP ${res.status}): ${snippet}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async refreshCsrfToken(): Promise<string> {
    const data = await this.requestJson("GET", "/goform/goform_get_cmd_process", {
      isTest: "false",
      cmd: "get_csrf_token",
    });
    const token = typeof data.token === "string" ? data.token : "";
    this.csrfToken = token;
    return token;
  }

  private async loginLocked(): Promise<void> {
    this.cookies.clear();
    await this.refreshCsrfToken();

    const data = await this.requestJson("POST", "/goform/goform_set_cmd_process", {
      isTest: "false",
      goformId: "LOGIN",
      username: b64Encode(this.username),
      password: b64Encode(this.password),
      CSRFToken: this.csrfToken,
    });

    const result = String(data.result ?? "");
    if (result === "0" || result === "4") {
      this.loggedIn = true;
      await this.refreshCsrfToken();
      return;
    }

    this.loggedIn = false;
    switch (result) {
      case "2":
        throw new Error(
          "Router reports another admin session is active (duplicateUser). Log out of http://192.168.254.254 in your browser and retry.",
        );
      case "3":
        throw new Error("Router rejected the password (badPassword). Check ROUTER_PASSWORD in .env.");
      case "5":
        throw new Error("Router username does not exist (notexistUser). Check ROUTER_USERNAME in .env.");
      default:
        throw new Error(`Router login failed (code=${result || "unknown"})`);
    }
  }

  private async ensureSession(): Promise<void> {
    if (!this.loggedIn) {
      await this.loginLocked();
    }
  }

  private async getCmd(
    cmd: string,
    multiData = true,
    allowEmptyValues = false,
  ): Promise<Record<string, unknown>> {
    await this.ensureSession();
    const params: Record<string, string> = {
      isTest: "false",
      cmd,
      CSRFToken: this.csrfToken,
    };
    if (multiData) params.multi_data = "1";

    let data = await this.requestJson("GET", "/goform/goform_get_cmd_process", params);

    // GoAhead returns all empty strings if the session expired on multi-field queries.
    const values = Object.values(data);
    const allEmpty = !allowEmptyValues && values.length > 0 && values.every((v) => v === "");
    if (allEmpty) {
      this.loggedIn = false;
      await this.loginLocked();
      params.CSRFToken = this.csrfToken;
      data = await this.requestJson("GET", "/goform/goform_get_cmd_process", params);
    }
    return data;
  }

  private async isSessionAlive(): Promise<boolean> {
    const check = await this.requestJson("GET", "/goform/goform_get_cmd_process", {
      isTest: "false",
      cmd: "loginfo",
      multi_data: "1",
      CSRFToken: this.csrfToken,
    });
    const status = String(check.loginfo ?? "").toLowerCase();
    return status === "ok" || status === "1" || status === "loggedin";
  }

  private async setCmd(goformId: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
    await this.ensureSession();
    const run = async () => {
      await this.refreshCsrfToken();
      return this.requestJson("POST", "/goform/goform_set_cmd_process", {
        isTest: "false",
        goformId,
        CSRFToken: this.csrfToken,
        ...fields,
      });
    };

    let data = await run();
    if (data.result !== "success") {
      // Only re-login if the router session actually dropped; avoid triggering duplicateUser on normal write errors.
      const alive = await this.isSessionAlive().catch(() => false);
      if (!alive) {
        this.loggedIn = false;
        await this.loginLocked();
        data = await run();
      }
    }
    if (data.result !== "success") {
      throw new Error(`Router command ${goformId} failed (result=${String(data.result ?? "unknown")})`);
    }
    return data;
  }

  async logout(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.loggedIn) return;
      try {
        await this.requestJson("POST", "/goform/goform_set_cmd_process", {
          isTest: "false",
          goformId: "LOGOUT",
          CSRFToken: this.csrfToken,
        });
      } finally {
        this.loggedIn = false;
        this.cookies.clear();
        this.csrfToken = "";
      }
    });
  }

  async getCapabilities(): Promise<RouterCapabilities> {
    return this.enqueue(async () => {
      const info = await this.getCmd("wa_inner_version,RateLimitEnable,ACL_mode", true);
      const firmware = String(info.wa_inner_version ?? "unknown");
      // If RateLimitEnable comes back as "0" or "1", the firmware exposes rate-limit state.
      const rateLimitVal = String(info.RateLimitEnable ?? "");
      const rateLimit = rateLimitVal === "0" || rateLimitVal === "1";
      return {
        firmware,
        macFilter: true,
        maxMacFilterRules: MAX_MAC_FILTER_RULES,
        rateLimit,
        maxRateLimitRules: MAX_RATE_LIMIT_RULES,
        rateLimitUnit: "KB/s",
        urlFilter: true,
        maxUrlFilterRules: MAX_URL_FILTER_RULES,
      };
    });
  }

  async getStations(): Promise<ConnectedStation[]> {
    return this.enqueue(async () => {
      // Sequential inside the lock so cold-start login cannot race between the two calls.
      const wifiData = await this.getCmd("station_list", false, true);
      const lanData = await this.getCmd("lan_station_list", false, true).catch(
        () => ({} as Record<string, unknown>),
      );

      const stations: ConnectedStation[] = [];
      const seen = new Set<string>();

      const pushList = (raw: unknown, connection: "wifi" | "lan") => {
        if (!Array.isArray(raw)) return;
        for (const item of raw) {
          if (!item || typeof item !== "object") continue;
          const entry = item as Record<string, unknown>;
          const mac = tryNormalizeMac(String(entry.mac_addr ?? ""));
          if (!mac || seen.has(mac)) continue;
          seen.add(mac);
          stations.push({
            mac,
            ip: String(entry.ip_addr ?? "").trim(),
            hostname: String(entry.hostname ?? "").trim(),
            connection,
          });
        }
      };

      pushList(wifiData.station_list, "wifi");
      pushList(lanData.lan_station_list ?? lanData.station_list, "lan");
      return stations;
    });
  }

  async getAccessControl(): Promise<AccessControlState> {
    return this.enqueue(async () => {
      const data = await this.getCmd(
        "ACL_mode,wifi_mac_black_list,wifi_mac_white_list,client_mac_address",
        true,
      );
      return {
        mode: mapAclModeFromRouter(String(data.ACL_mode ?? "0")),
        blacklist: parseMacList(String(data.wifi_mac_black_list ?? "")),
        whitelist: parseMacList(String(data.wifi_mac_white_list ?? "")),
        adminMac: tryNormalizeMac(String(data.client_mac_address ?? "")),
      };
    });
  }

  async setAccessControl(
    mode: AclMode,
    macs: string[],
    options?: { clearBlacklist?: boolean; clearWhitelist?: boolean },
  ): Promise<void> {
    return this.enqueue(async () => {
      const normalized = Array.from(new Set(macs.map(normalizeMac)));
      const fields: Record<string, string> = {
        ACL_mode: mapAclModeToRouter(mode),
      };
      if (mode === "whitelist") {
        fields.wifi_mac_white_list = normalized.join(";");
      } else if (mode === "blacklist") {
        fields.wifi_mac_black_list = normalized.join(";");
      }
      if (options?.clearBlacklist) {
        fields.wifi_mac_black_list = "";
      }
      if (options?.clearWhitelist) {
        fields.wifi_mac_white_list = "";
      }
      await this.setCmd("WIFI_MAC_FILTER", fields);
    });
  }

  async getRateLimits(): Promise<RateLimitState> {
    return this.enqueue(async () => {
      const data = await this.getCmd(["RateLimitEnable", ...RATE_LIMIT_KEYS].join(","), true);
      const rules: RouterRateLimitRule[] = [];
      for (let i = 0; i < MAX_RATE_LIMIT_RULES; i++) {
        const parsed = parseRateLimitRule(i, String(data[`RateLimitRules_${i}`] ?? ""));
        if (parsed) rules.push(parsed);
      }
      return {
        enabled: String(data.RateLimitEnable ?? "0") === "1",
        rules,
      };
    });
  }

  async setRateLimitEnabled(enabled: boolean): Promise<void> {
    return this.enqueue(async () => {
      await this.setCmd("ADD_RATE_LIMIT", {
        RateLimitEnable: enabled ? "1" : "0",
      });
    });
  }

  async addRateLimitRule(rule: {
    ipAddress: string;
    downloadKBps: number;
    uploadKBps: number;
    comment: string;
  }): Promise<void> {
    return this.enqueue(async () => {
      await this.setCmd("ADD_RATE_LIMIT", {
        ip_address: rule.ipAddress,
        download_speed: String(Math.round(rule.downloadKBps)),
        upload_speed: String(Math.round(rule.uploadKBps)),
        comment: rule.comment.slice(0, 32),
      });
    });
  }

  async deleteRateLimitRules(indexes: number[]): Promise<void> {
    if (indexes.length === 0) return;
    return this.enqueue(async () => {
      await this.setCmd("DEL_RATE_LIMIT", {
        delete_id: `${indexes.join(";")};`,
      });
    });
  }

  async getUrlFilters(): Promise<UrlFilterRule[]> {
    return this.enqueue(async () => {
      // Include wa_inner_version sentinel so an empty websURLFilters list is not mistaken for session expiry.
      const data = await this.getCmd("wa_inner_version,websURLFilters", true);
      return parseUrlFilterList(String(data.websURLFilters ?? ""));
    });
  }

  async addUrlFilter(domain: string): Promise<void> {
    return this.enqueue(async () => {
      await this.setCmd("URL_FILTER_ADD", {
        addURLFilter: domain,
      });
    });
  }

  async deleteUrlFilters(indexes: number[]): Promise<void> {
    if (indexes.length === 0) return;
    return this.enqueue(async () => {
      await this.setCmd("URL_FILTER_DELETE", {
        url_filter_delete_id: `${indexes.join(";")};`,
      });
    });
  }

  private async getWifiConfigLocked(): Promise<WifiConfig> {
    const data = await this.getCmd(
      "SSID1,WPAPSK1_encode,WPAPSK1,AuthMode,EncrypType,HideSSID,MAX_Access_num,NoForwarding,show_qrcode_flag",
      true,
    );
    const encodedPass = String(data.WPAPSK1_encode ?? "");
    const plainPass = String(data.WPAPSK1 ?? "");
    return {
      ssid: String(data.SSID1 ?? ""),
      password: encodedPass ? b64Decode(encodedPass) : plainPass,
      authMode: String(data.AuthMode ?? "WPA2PSK"),
      cipher: String(data.EncrypType ?? "CCMP"),
      broadcastSsid: String(data.HideSSID ?? "0") !== "1",
      maxStations: Number.parseInt(String(data.MAX_Access_num ?? "8"), 10) || 8,
      noForwarding: String(data.NoForwarding ?? "0"),
      showQrCode: String(data.show_qrcode_flag ?? "1"),
    };
  }

  async getWifiConfig(): Promise<WifiConfig> {
    return this.enqueue(() => this.getWifiConfigLocked());
  }

  async setWifiPassword(newPassword: string): Promise<void> {
    return this.enqueue(async () => {
      const current = await this.getWifiConfigLocked();
      if (!current.ssid) {
        throw new Error("Could not read current SSID from router; aborting password update");
      }
      const authMode = current.authMode === "OPEN" ? "WPA2PSK" : current.authMode;
      const cipher = current.cipher || "CCMP";
      await this.setCmd("SET_WIFI_SSID1_SETTINGS", {
        ssid: current.ssid,
        broadcastSsidEnabled: current.broadcastSsid ? "1" : "0",
        MAX_Access_num: String(current.maxStations),
        security_mode: authMode,
        cipher,
        security_shared_mode: cipher,
        NoForwarding: current.noForwarding,
        show_qrcode_flag: current.showQrCode,
        passphrase: b64Encode(newPassword),
      });
    });
  }

  async getTelemetry(): Promise<RouterTelemetry> {
    return this.enqueue(async () => {
      const data = await this.getCmd(
        "network_type,network_provider,signalbar,lte_rsrp,lte_band,realtime_rx_thrpt,realtime_tx_thrpt,monthly_rx_bytes,monthly_tx_bytes,sms_unread_num",
        true,
      );
      const parseNum = (v: unknown) => {
        const n = Number.parseFloat(String(v ?? ""));
        return Number.isFinite(n) ? n : 0;
      };
      const rsrpRaw = Number.parseInt(String(data.lte_rsrp ?? ""), 10);
      return {
        networkType: String(data.network_type ?? ""),
        provider: String(data.network_provider ?? ""),
        signalBars: Math.max(0, Math.min(5, Math.round(parseNum(data.signalbar)))),
        rsrpDbm: Number.isFinite(rsrpRaw) ? rsrpRaw : null,
        band: String(data.lte_band ?? ""),
        rxBytesPerSec: Math.max(0, Math.round(parseNum(data.realtime_rx_thrpt))),
        txBytesPerSec: Math.max(0, Math.round(parseNum(data.realtime_tx_thrpt))),
        monthlyRxBytes: Math.max(0, Math.round(parseNum(data.monthly_rx_bytes))),
        monthlyTxBytes: Math.max(0, Math.round(parseNum(data.monthly_tx_bytes))),
        smsUnread: Math.max(0, Math.round(parseNum(data.sms_unread_num))),
      };
    });
  }

  async getSmsInbox(limit = 15): Promise<SmsMessage[]> {
    return this.enqueue(async () => {
      await this.ensureSession();
      const clamped = Math.max(1, Math.min(50, Math.round(limit)));
      const fetchSms = () =>
        this.requestJson("GET", "/goform/goform_get_cmd_process", {
          isTest: "false",
          cmd: "sms_data_total",
          page: "0",
          data_per_page: String(clamped),
          mem_store: "1",
          tags: "12",
          order_by: "order by id desc",
          CSRFToken: this.csrfToken,
        });

      let data = await fetchSms();
      if (!Array.isArray(data.messages)) {
        const alive = await this.isSessionAlive().catch(() => false);
        if (!alive) {
          this.loggedIn = false;
          await this.loginLocked();
          data = await fetchSms();
        }
      }

      const rawList = Array.isArray(data.messages) ? data.messages : [];
      const seenIds = new Set<string>();
      const messages: SmsMessage[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const m = item as Record<string, unknown>;
        const id = String(m.id ?? "");
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        messages.push({
          id,
          sender: String(m.number ?? "Unknown"),
          body: decodeSmsContent(String(m.content ?? "")),
          date: parseSmsDate(String(m.date ?? "")),
          unread: String(m.tag ?? "") === "1",
        });
        if (messages.length >= clamped) break;
      }
      return messages;
    });
  }

  async reboot(): Promise<void> {
    return this.enqueue(async () => {
      await this.setCmd("REBOOT_DEVICE", {});
      this.loggedIn = false;
      this.cookies.clear();
      this.csrfToken = "";
    });
  }
}
