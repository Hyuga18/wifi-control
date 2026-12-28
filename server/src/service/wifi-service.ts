import {
  MAX_MAC_FILTER_RULES,
  MAX_RATE_LIMIT_RULES,
  MAX_URL_FILTER_RULES,
  buildWhitelistForLock,
  kbpsToMbps,
  macTag,
  mbpsToKBps,
  normalizeBlockedDomain,
  normalizeMac,
  parseBatchDomains,
  reconcileRateLimits,
  removeManyFromMacList,
  validateAddBlockedDomain,
  validateBlockDevices,
  validateSpeedKBps,
} from "../domain/rules.js";
import type {
  AclMode,
  ConnectedStation,
  RouterAdapter,
  RouterCapabilities,
  WifiConfig,
} from "../domain/types.js";
import type { DeviceStore } from "../db/store.js";
import type { BlockedAppItem, NextDnsClient } from "../router/nextdns.js";

export interface BlockedSitesResponse {
  provider: "nextdns" | "router";
  profileId: string | null;
  maxSlots: number | null;
  sites: Array<{ id: string; domain: string }>;
  apps: BlockedAppItem[];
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
}

export interface DashboardView {
  routerReachable: boolean;
  routerHost: string;
  error: string | null;
  firmware: string;
  capabilities: RouterCapabilities;
  aclMode: AclMode;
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

const NEXTDNS_CACHE_TTL_MS = 60_000;

export class WifiService {
  private cachedCapabilities: RouterCapabilities | null = null;
  private cachedNextDnsSites: { data: BlockedSitesResponse; fetchedAt: number } | null = null;
  private nextDnsRefreshInFlight: Promise<BlockedSitesResponse> | null = null;
  private activeReconcile: Promise<{ overflowMacs: string[] }> | null = null;
  private pendingReconcile = false;

  constructor(
    private readonly router: RouterAdapter,
    private readonly store: DeviceStore,
    private readonly nextdns: NextDnsClient | null = null,
  ) {}

  async getCapabilities(forceRefresh = false): Promise<RouterCapabilities> {
    if (!this.cachedCapabilities || forceRefresh) {
      this.cachedCapabilities = await this.router.getCapabilities();
    }
    return this.cachedCapabilities;
  }

  async getDashboard(): Promise<DashboardView> {
    const syncedAt = new Date().toISOString();
    try {
      const [capabilities, stations, acl, rateLimits, blockedSites] = await Promise.all([
        this.getCapabilities(),
        this.router.getStations(),
        this.router.getAccessControl(),
        this.router.getRateLimits(),
        this.getBlockedSitesForDashboard(),
      ]);

      this.store.upsertSeenStations(stations, acl.adminMac);

      const storedDevices = this.store.listDevices();
      const storedMacs = new Set(storedDevices.map((d) => d.mac));
      // Surface pre-existing router blacklist entries even if not yet seen in SQLite.
      for (const blockedMac of acl.blacklist) {
        if (!storedMacs.has(blockedMac)) {
          storedDevices.push({
            mac: blockedMac,
            nickname: null,
            lastHostname: "",
            lastIp: "",
            firstSeenAt: syncedAt,
            lastSeenAt: syncedAt,
            known: true,
          });
          storedMacs.add(blockedMac);
        }
      }

      const desiredLimits = this.store.listSpeedLimits();
      const limitByMac = new Map(desiredLimits.map((l) => [l.mac, l]));
      const stationByMac = new Map<string, ConnectedStation>(
        stations.map((s) => [normalizeMac(s.mac), s]),
      );
      const blacklistSet = new Set(acl.blacklist);
      const whitelistSet = new Set(acl.whitelist);
      const ruleByComment = new Map(rateLimits.rules.map((r) => [r.comment, r]));

      const online: DeviceView[] = [];
      const offline: DeviceView[] = [];
      let newDeviceCount = 0;

      for (const dev of storedDevices) {
        const station = stationByMac.get(dev.mac);
        const isOnline = Boolean(station);
        const isAdmin = acl.adminMac === dev.mac;
        const blocked =
          acl.mode === "blacklist"
            ? blacklistSet.has(dev.mac)
            : acl.mode === "whitelist"
              ? !whitelistSet.has(dev.mac)
              : false;
        const limit = limitByMac.get(dev.mac);
        const ip = station?.ip || dev.lastIp;
        const matchedRule = limit ? ruleByComment.get(macTag(dev.mac)) : undefined;
        const enforced = Boolean(
          limit &&
            isOnline &&
            rateLimits.enabled &&
            matchedRule &&
            matchedRule.ipAddress === ip &&
            matchedRule.downloadKBps === limit.downloadKBps &&
            matchedRule.uploadKBps === limit.uploadKBps,
        );

        if (!dev.known && isOnline) {
          newDeviceCount++;
        }

        const view: DeviceView = {
          mac: dev.mac,
          name: dev.nickname || dev.lastHostname || dev.mac,
          nickname: dev.nickname,
          hostname: dev.lastHostname,
          ip,
          connection: station ? station.connection : "offline",
          online: isOnline,
          known: dev.known,
          isAdmin,
          blocked,
          firstSeenAt: dev.firstSeenAt,
          lastSeenAt: dev.lastSeenAt,
          speedLimit: limit
            ? {
                downloadMbps: kbpsToMbps(limit.downloadKBps),
                uploadMbps: kbpsToMbps(limit.uploadKBps),
                downloadKBps: limit.downloadKBps,
                uploadKBps: limit.uploadKBps,
                enforced,
              }
            : null,
        };

        if (isOnline) {
          online.push(view);
        } else {
          offline.push(view);
        }
      }

      // Sort online: unknown new devices first, then admin device, then alphabetical.
      online.sort((a, b) => {
        if (a.known !== b.known) return a.known ? 1 : -1;
        if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      const macFilterUsed =
        acl.mode === "whitelist"
          ? acl.whitelist.length
          : acl.mode === "blacklist"
            ? acl.blacklist.length
            : 0;

      return {
        routerReachable: true,
        routerHost: this.router.routerHost ?? "192.168.254.254",
        error: null,
        firmware: capabilities.firmware,
        capabilities,
        aclMode: acl.mode,
        wifiLocked: acl.mode === "whitelist",
        adminMac: acl.adminMac,
        slots: {
          macFilterUsed,
          macFilterMax: MAX_MAC_FILTER_RULES,
          rateLimitUsed: rateLimits.rules.length,
          rateLimitMax: MAX_RATE_LIMIT_RULES,
          urlFilterUsed: blockedSites
            ? blockedSites.sites.length + blockedSites.apps.filter((a) => a.blocked).length
            : 0,
          urlFilterMax: this.nextdns ? 0 : MAX_URL_FILTER_RULES,
        },
        online,
        offline,
        newDeviceCount,
        syncedAt,
      };
    } catch (err) {
      return {
        routerReachable: false,
        routerHost: this.router.routerHost ?? "192.168.254.254",
        error: err instanceof Error ? err.message : "Unable to reach router",
        firmware: this.cachedCapabilities?.firmware ?? "unknown",
        capabilities: this.cachedCapabilities ?? {
          firmware: "unknown",
          macFilter: true,
          maxMacFilterRules: MAX_MAC_FILTER_RULES,
          rateLimit: false,
          maxRateLimitRules: MAX_RATE_LIMIT_RULES,
          rateLimitUnit: "KB/s",
          urlFilter: true,
          maxUrlFilterRules: MAX_URL_FILTER_RULES,
        },
        aclMode: "off",
        wifiLocked: false,
        adminMac: null,
        slots: {
          macFilterUsed: 0,
          macFilterMax: MAX_MAC_FILTER_RULES,
          rateLimitUsed: 0,
          rateLimitMax: MAX_RATE_LIMIT_RULES,
          urlFilterUsed: this.cachedNextDnsSites
            ? this.cachedNextDnsSites.data.sites.length +
              this.cachedNextDnsSites.data.apps.filter((a) => a.blocked).length
            : 0,
          urlFilterMax: this.nextdns ? 0 : MAX_URL_FILTER_RULES,
        },
        online: [],
        offline: [],
        newDeviceCount: 0,
        syncedAt,
      };
    }
  }

  renameDevice(mac: string, nickname: string | null) {
    return this.store.setNickname(mac, nickname);
  }

  acknowledgeDevice(mac: string) {
    this.store.markKnown(mac, true);
  }

  async blockDevice(mac: string): Promise<void> {
    return this.blockDevices([mac]);
  }

  async blockDevices(macs: string[]): Promise<void> {
    const normalized = Array.from(new Set(macs.map(normalizeMac)));
    const acl = await this.router.getAccessControl();
    const nextBlacklist = validateBlockDevices(normalized, acl.blacklist, acl.adminMac);

    if (acl.mode === "whitelist") {
      const nextWhitelist = removeManyFromMacList(normalized, acl.whitelist);
      if (nextWhitelist.length === 0) {
        throw new Error("Cannot leave whitelist empty while Wi-Fi is locked");
      }
      // Keep blacklist in sync so unlocking later does not silently unblock these devices.
      await this.router.setAccessControl("blacklist", nextBlacklist);
      await this.router.setAccessControl("whitelist", nextWhitelist);
      return;
    }

    await this.router.setAccessControl("blacklist", nextBlacklist);
  }

  async unblockDevice(mac: string): Promise<void> {
    return this.unblockDevices([mac]);
  }

  async unblockDevices(macs: string[]): Promise<void> {
    if (macs.length === 0) {
      throw new Error("Select at least one device to unblock");
    }
    const normalized = Array.from(new Set(macs.map(normalizeMac)));
    const acl = await this.router.getAccessControl();
    const nextBlacklist = removeManyFromMacList(normalized, acl.blacklist);

    if (acl.mode === "whitelist") {
      const nextWhitelist = buildWhitelistForLock(acl.whitelist, normalized, acl.adminMac);
      const hadAnyBlacklisted = normalized.some((m) => acl.blacklist.includes(m));
      if (hadAnyBlacklisted) {
        if (nextBlacklist.length === 0) {
          await this.router.setAccessControl("off", [], { clearBlacklist: true });
        } else {
          await this.router.setAccessControl("blacklist", nextBlacklist);
        }
      }
      await this.router.setAccessControl("whitelist", nextWhitelist);
      for (const m of normalized) {
        this.store.markKnown(m, true);
      }
      return;
    }

    if (nextBlacklist.length === 0) {
      await this.router.setAccessControl("off", [], { clearBlacklist: true });
    } else {
      await this.router.setAccessControl("blacklist", nextBlacklist);
    }
  }

  async setWifiLock(locked: boolean): Promise<void> {
    const [acl, stations] = await Promise.all([
      this.router.getAccessControl(),
      this.router.getStations(),
    ]);

    if (!locked) {
      if (acl.blacklist.length > 0) {
        await this.router.setAccessControl("blacklist", acl.blacklist);
      } else {
        await this.router.setAccessControl("off", []);
      }
      return;
    }

    const blacklistSet = new Set(acl.blacklist);
    const onlineAllowed = stations
      .map((s) => normalizeMac(s.mac))
      .filter((m) => !blacklistSet.has(m));
    const knownAllowed = this.store
      .listDevices()
      .filter((d) => d.known && !blacklistSet.has(d.mac))
      .map((d) => d.mac);

    const whitelist = buildWhitelistForLock(knownAllowed, onlineAllowed, acl.adminMac);
    await this.router.setAccessControl("whitelist", whitelist);
  }

  async setDeviceSpeedLimit(
    mac: string,
    input:
      | { downloadKBps: number; uploadKBps: number }
      | { downloadMbps: number; uploadMbps: number },
  ): Promise<{ overflowMacs: string[] }> {
    return this.setDevicesSpeedLimit([mac], input);
  }

  async setDevicesSpeedLimit(
    macs: string[],
    input:
      | { downloadKBps: number; uploadKBps: number }
      | { downloadMbps: number; uploadMbps: number },
  ): Promise<{ overflowMacs: string[] }> {
    if (macs.length === 0) {
      throw new Error("Select at least one device to limit");
    }
    const caps = await this.getCapabilities();
    if (!caps.rateLimit) {
      throw new Error("Rate limiting is not supported by your current router firmware or account level");
    }

    const normalized = Array.from(new Set(macs.map(normalizeMac)));
    const downloadKBps =
      "downloadKBps" in input ? validateSpeedKBps(input.downloadKBps) : mbpsToKBps(input.downloadMbps);
    const uploadKBps =
      "uploadKBps" in input ? validateSpeedKBps(input.uploadKBps) : mbpsToKBps(input.uploadMbps);

    for (const mac of normalized) {
      this.store.setSpeedLimit(mac, downloadKBps, uploadKBps);
      this.store.markKnown(mac, true);
    }
    return this.reconcileSpeedLimits();
  }

  async clearDeviceSpeedLimit(mac: string): Promise<void> {
    return this.clearDevicesSpeedLimit([mac]);
  }

  async clearDevicesSpeedLimit(macs: string[]): Promise<void> {
    if (macs.length === 0) {
      throw new Error("Select at least one device");
    }
    const normalized = Array.from(new Set(macs.map(normalizeMac)));
    for (const mac of normalized) {
      this.store.removeSpeedLimit(mac);
    }
    const caps = await this.getCapabilities();
    if (caps.rateLimit) {
      await this.reconcileSpeedLimits();
    }
  }

  async reconcileSpeedLimits(): Promise<{ overflowMacs: string[] }> {
    if (this.activeReconcile) {
      // Queue one follow-up pass so user writes arriving mid-reconcile are never dropped.
      this.pendingReconcile = true;
      await this.activeReconcile;
      if (this.pendingReconcile) {
        return this.reconcileSpeedLimits();
      }
      return { overflowMacs: [] };
    }

    const run = (async () => {
      let lastResult: { overflowMacs: string[] } = { overflowMacs: [] };
      do {
        this.pendingReconcile = false;
        const caps = await this.getCapabilities();
        if (!caps.rateLimit) return { overflowMacs: [] };

        const [stations, current] = await Promise.all([
          this.router.getStations(),
          this.router.getRateLimits(),
        ]);
        const desired = this.store.listSpeedLimits();
        const plan = reconcileRateLimits(desired, stations, current.rules);

        if (plan.toDeleteIndexes.length > 0) {
          await this.router.deleteRateLimitRules(plan.toDeleteIndexes);
        }
        if (plan.shouldEnable && !current.enabled) {
          await this.router.setRateLimitEnabled(true);
        }
        for (const rule of plan.toAdd) {
          await this.router.addRateLimitRule(rule);
        }
        if (!plan.shouldEnable && current.enabled) {
          await this.router.setRateLimitEnabled(false);
        }

        lastResult = { overflowMacs: plan.overflowMacs };
      } while (this.pendingReconcile);
      return lastResult;
    })();

    this.activeReconcile = run;
    try {
      return await run;
    } finally {
      this.activeReconcile = null;
    }
  }

  async getWifiSettings(): Promise<Pick<WifiConfig, "ssid" | "password" | "authMode" | "broadcastSsid" | "maxStations">> {
    const cfg = await this.router.getWifiConfig();
    return {
      ssid: cfg.ssid,
      password: cfg.password,
      authMode: cfg.authMode,
      broadcastSsid: cfg.broadcastSsid,
      maxStations: cfg.maxStations,
    };
  }

  async updateWifiPassword(newPassword: string): Promise<void> {
    if (newPassword.length < 8 || newPassword.length > 63 || !/^[\x20-\x7e]+$/.test(newPassword)) {
      throw new Error("Wi-Fi password must be 8 to 63 printable ASCII characters");
    }
    await this.router.setWifiPassword(newPassword);
  }

  private async getBlockedSitesForDashboard(): Promise<BlockedSitesResponse | null> {
    if (!this.nextdns) {
      return this.listBlockedSites().catch(() => null);
    }
    const now = Date.now();
    if (this.cachedNextDnsSites) {
      if (now - this.cachedNextDnsSites.fetchedAt > NEXTDNS_CACHE_TTL_MS) {
        // Refresh in background so local LAN dashboard polls never stall on WAN/NextDNS latency.
        void this.listBlockedSites(true).catch(() => {});
      }
      return this.cachedNextDnsSites.data;
    }
    // Warm cache asynchronously on first dashboard poll without blocking local device view.
    void this.listBlockedSites(true).catch(() => {});
    return null;
  }

  async listBlockedSites(forceRefresh = false): Promise<BlockedSitesResponse> {
    if (this.nextdns) {
      const now = Date.now();
      if (
        !forceRefresh &&
        this.cachedNextDnsSites &&
        now - this.cachedNextDnsSites.fetchedAt <= NEXTDNS_CACHE_TTL_MS
      ) {
        return this.cachedNextDnsSites.data;
      }
      if (!this.nextDnsRefreshInFlight) {
        this.nextDnsRefreshInFlight = (async () => {
          const [domains, apps] = await Promise.all([
            this.nextdns!.listDenylist(),
            this.nextdns!.listBlockedApps(),
          ]);
          const data: BlockedSitesResponse = {
            provider: "nextdns",
            profileId: this.nextdns!.profileId,
            maxSlots: null,
            sites: domains.map((domain) => ({ id: domain, domain })),
            apps,
          };
          this.cachedNextDnsSites = { data, fetchedAt: Date.now() };
          return data;
        })().finally(() => {
          this.nextDnsRefreshInFlight = null;
        });
      }
      return this.nextDnsRefreshInFlight;
    }

    const sites = await this.router.getUrlFilters();
    return {
      provider: "router",
      profileId: null,
      maxSlots: MAX_URL_FILTER_RULES,
      sites: sites.map((s) => ({ id: String(s.index), domain: s.domain })),
      apps: [],
    };
  }

  async addBlockedSite(rawDomain: string): Promise<BlockedSitesResponse> {
    if (this.nextdns) {
      const domain = normalizeBlockedDomain(rawDomain);
      const existing = await this.nextdns.listDenylist();
      if (existing.includes(domain)) {
        throw new Error(`${domain} is already blocked`);
      }
      await this.nextdns.addToDenylist(domain);
      this.cachedNextDnsSites = null;
      this.nextDnsRefreshInFlight = null;
      return this.listBlockedSites(true);
    }

    const existing = await this.router.getUrlFilters();
    const domain = validateAddBlockedDomain(rawDomain, existing);
    await this.router.addUrlFilter(domain);
    return this.listBlockedSites();
  }

  async addBlockedSites(
    rawDomains: string[],
  ): Promise<BlockedSitesResponse & { added: string[]; skipped: string[] }> {
    const parsed = parseBatchDomains(rawDomains);

    if (this.nextdns) {
      const existingSet = new Set(await this.nextdns.listDenylist());
      const added: string[] = [];
      const skipped: string[] = [];
      let mutated = false;
      try {
        for (const domain of parsed) {
          if (existingSet.has(domain)) {
            skipped.push(domain);
            continue;
          }
          mutated = true;
          await this.nextdns.addToDenylist(domain);
          existingSet.add(domain);
          added.push(domain);
        }
      } finally {
        if (mutated) {
          this.cachedNextDnsSites = null;
          this.nextDnsRefreshInFlight = null;
        }
      }
      const state = await this.listBlockedSites(true);
      return { ...state, added, skipped };
    }

    const existing = await this.router.getUrlFilters();
    const existingSet = new Set(existing.map((r) => r.domain.toLowerCase()));
    const toAdd = parsed.filter((d) => !existingSet.has(d));
    const skipped = parsed.filter((d) => existingSet.has(d));

    if (existing.length + toAdd.length > MAX_URL_FILTER_RULES) {
      throw new Error(
        `Cannot add ${toAdd.length} sites: only ${MAX_URL_FILTER_RULES - existing.length} of ${MAX_URL_FILTER_RULES} router slots left`,
      );
    }
    for (const domain of toAdd) {
      await this.router.addUrlFilter(domain);
    }
    const state = await this.listBlockedSites();
    return { ...state, added: toAdd, skipped };
  }

  async removeBlockedSite(id: string): Promise<BlockedSitesResponse> {
    return this.removeBlockedSites([id]);
  }

  async removeBlockedSites(ids: string[]): Promise<BlockedSitesResponse> {
    if (ids.length === 0) {
      throw new Error("Select at least one site to remove");
    }

    if (this.nextdns) {
      const unique = Array.from(
        new Set(
          ids.map((raw) => {
            const cleaned = raw.trim();
            if (!cleaned || cleaned.length > 253 || /[\s/\\\x00-\x1f]/.test(cleaned)) {
              throw new Error(`Invalid NextDNS domain entry: "${raw}"`);
            }
            return cleaned;
          }),
        ),
      );
      let mutated = false;
      try {
        for (const domain of unique) {
          mutated = true;
          await this.nextdns.removeFromDenylist(domain);
        }
      } finally {
        if (mutated) {
          this.cachedNextDnsSites = null;
          this.nextDnsRefreshInFlight = null;
        }
      }
      return this.listBlockedSites(true);
    }

    const indexes = Array.from(
      new Set(
        ids.map((raw) => {
          if (!/^\d+$/.test(raw)) {
            throw new Error(`Invalid blocked site index: "${raw}"`);
          }
          const idx = Number.parseInt(raw, 10);
          if (idx < 0 || idx >= MAX_URL_FILTER_RULES) {
            throw new Error(`Invalid blocked site index: "${raw}"`);
          }
          return idx;
        }),
      ),
    );
    await this.router.deleteUrlFilters(indexes);
    return this.listBlockedSites();
  }

  async setBlockedApp(appId: string, blocked: boolean): Promise<BlockedSitesResponse> {
    if (!this.nextdns) {
      throw new Error("App blocking requires NextDNS (set NEXTDNS_API_KEY and NEXTDNS_PROFILE_ID in .env)");
    }
    await this.nextdns.setAppBlocked(appId, blocked);
    this.cachedNextDnsSites = null;
    this.nextDnsRefreshInFlight = null;
    return this.listBlockedSites(true);
  }
}
