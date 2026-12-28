import { LogOut } from "lucide-react";
import type { DashboardView } from "../api";

interface Props {
  dashboard: DashboardView;
  pinRequired: boolean;
  onLogout: () => Promise<void>;
}

export function StatusView({ dashboard, pinRequired, onLogout }: Props) {
  const macPct = Math.min(100, (dashboard.slots.macFilterUsed / dashboard.slots.macFilterMax) * 100);
  const ratePct = Math.min(100, (dashboard.slots.rateLimitUsed / dashboard.slots.rateLimitMax) * 100);
  const urlPct =
    dashboard.slots.urlFilterMax > 0
      ? Math.min(100, (dashboard.slots.urlFilterUsed / dashboard.slots.urlFilterMax) * 100)
      : 0;

  return (
    <>
      <div className="surface-block">
        <div className="section-head" style={{ marginTop: 0 }}>
          <h2>Modem and bridge status</h2>
          <span className="section-note">Globe At Home ZLT S10G</span>
        </div>

        <div className="kv-list" style={{ marginTop: 14 }}>
          <div className="kv-row">
            <span>Connection</span>
            <span
              style={{
                fontWeight: 600,
                color: dashboard.routerReachable ? "var(--ok)" : "var(--danger)",
              }}
            >
              {dashboard.routerReachable ? `Reachable (${dashboard.routerHost})` : "Unreachable"}
            </span>
          </div>

          <div className="kv-row">
            <span>Firmware</span>
            <span className="mono">{dashboard.firmware}</span>
          </div>

          <div className="kv-row">
            <span>Per-device rate limiting</span>
            <span
              style={{
                fontWeight: 600,
                color: dashboard.capabilities.rateLimit ? "var(--ok)" : "var(--warn)",
              }}
            >
              {dashboard.capabilities.rateLimit ? "Active (KB/s)" : "Unavailable on current login"}
            </span>
          </div>

          <div className="kv-row">
            <span>
              MAC filter slots ({dashboard.slots.macFilterUsed}/{dashboard.slots.macFilterMax})
            </span>
            <div className="meter-track" aria-hidden="true">
              <div className={`meter-fill ${macPct >= 80 ? "warn" : ""}`} style={{ width: `${macPct}%` }} />
            </div>
          </div>

          <div className="kv-row">
            <span>
              Speed limit slots ({dashboard.slots.rateLimitUsed}/{dashboard.slots.rateLimitMax})
            </span>
            <div className="meter-track" aria-hidden="true">
              <div className={`meter-fill ${ratePct >= 80 ? "warn" : ""}`} style={{ width: `${ratePct}%` }} />
            </div>
          </div>

          <div className="kv-row">
            <span>
              {dashboard.slots.urlFilterMax > 0
                ? `Blocked website slots (${dashboard.slots.urlFilterUsed}/${dashboard.slots.urlFilterMax})`
                : `NextDNS active blocks (${dashboard.slots.urlFilterUsed})`}
            </span>
            {dashboard.slots.urlFilterMax > 0 ? (
              <div className="meter-track" aria-hidden="true">
                <div className={`meter-fill ${urlPct >= 80 ? "warn" : ""}`} style={{ width: `${urlPct}%` }} />
              </div>
            ) : (
              <span style={{ color: "var(--ok)", fontWeight: 600 }}>Unlimited (NextDNS)</span>
            )}
          </div>

          <div className="kv-row">
            <span>Last synced</span>
            <span className="mono">{new Date(dashboard.syncedAt).toLocaleTimeString()}</span>
          </div>
        </div>
      </div>

      <div className="surface-block">
        <div className="section-head" style={{ marginTop: 0 }}>
          <h2>Remote access</h2>
        </div>
        <p className="section-note" style={{ margin: "8px 0 0" }}>
          This app runs on your Mac and proxies through Tailscale Serve over private HTTPS. Remote
          control works from mobile data whenever your Mac is at home, awake, and connected to the
          ZLT S10G Wi-Fi.
        </p>
        {pinRequired && (
          <div style={{ marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => void onLogout()}>
              <LogOut size={15} aria-hidden="true" />
              <span>Lock app (sign out)</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
