export type AclMode = "off" | "whitelist" | "blacklist";

export interface ConnectedStation {
  mac: string;
  ip: string;
  hostname: string;
  connection: "wifi" | "lan";
}

export interface AccessControlState {
  mode: AclMode;
  blacklist: string[];
  whitelist: string[];
  adminMac: string | null;
}

export interface RouterRateLimitRule {
  index: number;
  ipAddress: string;
  downloadKBps: number;
  uploadKBps: number;
  comment: string;
}

export interface RateLimitState {
  enabled: boolean;
  rules: RouterRateLimitRule[];
}

export interface DesiredSpeedLimit {
  mac: string;
  downloadKBps: number;
  uploadKBps: number;
}

export interface WifiConfig {
  ssid: string;
  password: string;
  authMode: string;
  cipher: string;
  broadcastSsid: boolean;
  maxStations: number;
  noForwarding: string;
  showQrCode: string;
}

export interface UrlFilterRule {
  index: number;
  domain: string;
}

export interface RouterCapabilities {
  firmware: string;
  macFilter: boolean;
  maxMacFilterRules: number;
  rateLimit: boolean;
  maxRateLimitRules: number;
  rateLimitUnit: "KB/s";
  urlFilter: boolean;
  maxUrlFilterRules: number;
}

export interface RouterAdapter {
  readonly routerHost?: string;
  getCapabilities(): Promise<RouterCapabilities>;
  getStations(): Promise<ConnectedStation[]>;
  getAccessControl(): Promise<AccessControlState>;
  setAccessControl(
    mode: AclMode,
    macs: string[],
    options?: { clearBlacklist?: boolean; clearWhitelist?: boolean },
  ): Promise<void>;
  getRateLimits(): Promise<RateLimitState>;
  setRateLimitEnabled(enabled: boolean): Promise<void>;
  addRateLimitRule(rule: {
    ipAddress: string;
    downloadKBps: number;
    uploadKBps: number;
    comment: string;
  }): Promise<void>;
  deleteRateLimitRules(indexes: number[]): Promise<void>;
  getUrlFilters(): Promise<UrlFilterRule[]>;
  addUrlFilter(domain: string): Promise<void>;
  deleteUrlFilters(indexes: number[]): Promise<void>;
  getWifiConfig(): Promise<WifiConfig>;
  setWifiPassword(newPassword: string): Promise<void>;
}
