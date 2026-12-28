import type {
  ConnectedStation,
  DesiredSpeedLimit,
  RouterRateLimitRule,
  UrlFilterRule,
} from "./types.js";

export const MAX_MAC_FILTER_RULES = 10;
export const MAX_RATE_LIMIT_RULES = 10;
export const MAX_URL_FILTER_RULES = 10;
export const MAX_BATCH_DOMAINS = 50;
export const MIN_SPEED_KBPS = 1;
export const MAX_SPEED_KBPS = 1_000_000;
export const MANAGED_COMMENT_PREFIX = "wc:";

const MAC_REGEX = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function isValidIpv4(ip: string): boolean {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number.parseInt(part, 10);
    return n >= 0 && n <= 255;
  });
}

export function normalizeMac(raw: string): string {
  const cleaned = raw.trim().replace(/-/g, ":").toUpperCase();
  if (!MAC_REGEX.test(cleaned)) {
    throw new Error(`Invalid MAC address: "${raw}"`);
  }
  return cleaned;
}

export function tryNormalizeMac(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return normalizeMac(raw);
  } catch {
    return null;
  }
}

export function macTag(mac: string): string {
  return `${MANAGED_COMMENT_PREFIX}${normalizeMac(mac).replace(/:/g, "")}`;
}

export function isManagedRule(rule: RouterRateLimitRule): boolean {
  return rule.comment.startsWith(MANAGED_COMMENT_PREFIX);
}

export function parseMacList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(";")) {
    const normalized = tryNormalizeMac(part);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function mbpsToKBps(mbps: number): number {
  if (!Number.isFinite(mbps) || mbps <= 0) {
    throw new Error("Speed limit must be a positive number");
  }
  const kbps = Math.round(mbps * 125);
  return Math.min(MAX_SPEED_KBPS, Math.max(MIN_SPEED_KBPS, kbps));
}

export function validateSpeedKBps(kbps: number): number {
  if (!Number.isFinite(kbps) || kbps < MIN_SPEED_KBPS || kbps > MAX_SPEED_KBPS) {
    throw new Error(`Speed limit must be between ${MIN_SPEED_KBPS} and ${MAX_SPEED_KBPS} KB/s`);
  }
  return Math.round(kbps);
}

export function kbpsToMbps(kbps: number): number {
  if (!Number.isFinite(kbps) || kbps <= 0) return 0;
  return Math.round((kbps / 125) * 100) / 100;
}

export function parseRateLimitRule(index: number, raw: string | null | undefined): RouterRateLimitRule | null {
  if (!raw || !raw.trim()) return null;
  const parts = raw.split(",");
  if (parts.length < 3) return null;
  const ipAddress = (parts[0] ?? "").trim();
  const downloadKBps = Number.parseInt((parts[1] ?? "").trim(), 10);
  const uploadKBps = Number.parseInt((parts[2] ?? "").trim(), 10);
  const comment = parts.slice(3).join(",").trim();

  if (!isValidIpv4(ipAddress)) return null;
  if (!Number.isFinite(downloadKBps) || downloadKBps < MIN_SPEED_KBPS) return null;
  if (!Number.isFinite(uploadKBps) || uploadKBps < MIN_SPEED_KBPS) return null;

  return { index, ipAddress, downloadKBps, uploadKBps, comment };
}

export function validateBlockDevice(
  targetMac: string,
  currentBlacklist: string[],
  adminMac: string | null,
): string[] {
  return validateBlockDevices([targetMac], currentBlacklist, adminMac);
}

export function validateBlockDevices(
  targetMacs: string[],
  currentBlacklist: string[],
  adminMac: string | null,
): string[] {
  if (targetMacs.length === 0) {
    throw new Error("Select at least one device to block");
  }
  const normalizedAdmin = tryNormalizeMac(adminMac);
  const next = new Set(currentBlacklist.map(normalizeMac));

  for (const raw of targetMacs) {
    const normalizedTarget = normalizeMac(raw);
    if (normalizedAdmin && normalizedTarget === normalizedAdmin) {
      throw new Error("Refusing to block your own device so you don't lock yourself out");
    }
    next.add(normalizedTarget);
  }

  if (next.size > MAX_MAC_FILTER_RULES) {
    throw new Error(`Router blacklist limit exceeded (${next.size}/${MAX_MAC_FILTER_RULES} max)`);
  }
  return Array.from(next);
}

export function removeFromMacList(targetMac: string, currentList: string[]): string[] {
  return removeManyFromMacList([targetMac], currentList);
}

export function removeManyFromMacList(targetMacs: string[], currentList: string[]): string[] {
  const drop = new Set(targetMacs.map(normalizeMac));
  return currentList.map(normalizeMac).filter((m) => !drop.has(m));
}

export function buildWhitelistForLock(
  approvedMacs: string[],
  onlineMacs: string[],
  adminMac: string | null,
): string[] {
  const normalizedAdmin = tryNormalizeMac(adminMac);
  if (!normalizedAdmin) {
    throw new Error("Cannot lock Wi-Fi because your admin device MAC could not be verified");
  }
  const set = new Set<string>([normalizedAdmin]);
  for (const m of approvedMacs) {
    const n = tryNormalizeMac(m);
    if (n) set.add(n);
  }
  for (const m of onlineMacs) {
    const n = tryNormalizeMac(m);
    if (n) set.add(n);
  }
  if (set.size > MAX_MAC_FILTER_RULES) {
    throw new Error(
      `Cannot lock Wi-Fi: ${set.size} allowed devices exceeds the router's ${MAX_MAC_FILTER_RULES}-device whitelist limit`,
    );
  }
  return Array.from(set);
}

export interface RateLimitReconciliationPlan {
  toDeleteIndexes: number[];
  toAdd: Array<{
    ipAddress: string;
    downloadKBps: number;
    uploadKBps: number;
    comment: string;
  }>;
  shouldEnable: boolean;
  overflowMacs: string[];
}

export function reconcileRateLimits(
  desired: DesiredSpeedLimit[],
  onlineStations: ConnectedStation[],
  activeRouterRules: RouterRateLimitRule[],
): RateLimitReconciliationPlan {
  const ipByMac = new Map<string, string>();
  for (const station of onlineStations) {
    const mac = tryNormalizeMac(station.mac);
    if (mac && isValidIpv4(station.ip)) {
      ipByMac.set(mac, station.ip.trim());
    }
  }

  const desiredTargets = new Map<
    string,
    { mac: string; ipAddress: string; downloadKBps: number; uploadKBps: number; comment: string }
  >();
  for (const item of desired) {
    const mac = normalizeMac(item.mac);
    const ip = ipByMac.get(mac);
    if (!ip) continue;
    const tag = macTag(mac);
    desiredTargets.set(tag, {
      mac,
      ipAddress: ip,
      downloadKBps: item.downloadKBps,
      uploadKBps: item.uploadKBps,
      comment: tag,
    });
  }

  const toDeleteIndexes: number[] = [];
  const satisfiedTags = new Set<string>();
  let keptCount = 0;

  for (const rule of activeRouterRules) {
    if (!isManagedRule(rule)) {
      keptCount++;
      continue;
    }
    const target = desiredTargets.get(rule.comment);
    const matchesTarget =
      target &&
      !satisfiedTags.has(rule.comment) &&
      rule.ipAddress === target.ipAddress &&
      rule.downloadKBps === target.downloadKBps &&
      rule.uploadKBps === target.uploadKBps;

    if (matchesTarget) {
      satisfiedTags.add(rule.comment);
      keptCount++;
    } else {
      toDeleteIndexes.push(rule.index);
    }
  }

  const toAdd: RateLimitReconciliationPlan["toAdd"] = [];
  const overflowMacs: string[] = [];
  let availableSlots = Math.max(0, MAX_RATE_LIMIT_RULES - keptCount);

  for (const [tag, target] of desiredTargets.entries()) {
    if (satisfiedTags.has(tag)) continue;
    if (availableSlots > 0) {
      toAdd.push({
        ipAddress: target.ipAddress,
        downloadKBps: target.downloadKBps,
        uploadKBps: target.uploadKBps,
        comment: target.comment,
      });
      availableSlots--;
    } else {
      overflowMacs.push(target.mac);
    }
  }

  return {
    toDeleteIndexes,
    toAdd,
    shouldEnable: keptCount + toAdd.length > 0,
    overflowMacs,
  };
}

export function normalizeBlockedDomain(raw: string): string {
  let cleaned = raw.trim().toLowerCase();
  cleaned = cleaned.replace(/^https?:\/\//, "");
  cleaned = cleaned.split(/[/?#]/)[0] ?? "";
  cleaned = cleaned.replace(/:\d+$/, "");
  cleaned = cleaned.replace(/^www\./, "");
  if (!cleaned || cleaned.length > 128 || !DOMAIN_REGEX.test(cleaned)) {
    throw new Error(`Invalid website domain: "${raw}"`);
  }
  return cleaned;
}

export function parseUrlFilterList(raw: string | null | undefined): UrlFilterRule[] {
  if (!raw || !raw.trim()) return [];
  const rules: UrlFilterRule[] = [];
  const parts = raw.split(";");
  for (let i = 0; i < parts.length; i++) {
    const val = (parts[i] ?? "").trim();
    if (val) {
      rules.push({ index: i, domain: val });
    }
  }
  return rules;
}

export function validateAddBlockedDomain(raw: string, existing: UrlFilterRule[]): string {
  const domain = normalizeBlockedDomain(raw);
  if (existing.some((r) => r.domain.toLowerCase() === domain)) {
    throw new Error(`${domain} is already blocked`);
  }
  if (existing.length >= MAX_URL_FILTER_RULES) {
    throw new Error(`Website blocklist is full (${MAX_URL_FILTER_RULES} sites max)`);
  }
  return domain;
}

export function parseBatchDomains(rawList: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of rawList) {
    for (const token of entry.split(/[\s,;]+/)) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      const domain = normalizeBlockedDomain(trimmed);
      if (!seen.has(domain)) {
        seen.add(domain);
        result.push(domain);
        if (result.length > MAX_BATCH_DOMAINS) {
          throw new Error(`Too many domains in one batch (${MAX_BATCH_DOMAINS} max)`);
        }
      }
    }
  }
  if (result.length === 0) {
    throw new Error("Enter at least one valid website domain");
  }
  return result;
}
