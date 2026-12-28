import { useEffect, useState } from "react";
import { LogOut, MessageSquare, Power, RefreshCw } from "lucide-react";
import { api, type DashboardView, type SmsMessage } from "../api";

function formatBytes(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatRate(bytesPerSec: number): string {
  const kbps = bytesPerSec / 1024;
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(2)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

interface Props {
  dashboard: DashboardView;
  pinRequired: boolean;
  busy: boolean;
  onReboot: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export function StatusView({ dashboard, pinRequired, busy, onReboot, onLogout }: Props) {
  const [sms, setSms] = useState<SmsMessage[] | null>(null);
  const [smsLoading, setSmsLoading] = useState(false);
  const [smsError, setSmsError] = useState<string | null>(null);
  const [confirmReboot, setConfirmReboot] = useState(false);

  const loadSms = async () => {
    setSmsLoading(true);
    setSmsError(null);
    try {
      const res = await api.getSmsInbox(10);
      setSms(res.messages);
    } catch (err) {
      setSmsError(err instanceof Error ? err.message : "Could not load SMS inbox");
    } finally {
      setSmsLoading(false);
    }
  };

  useEffect(() => {
    if (dashboard.routerReachable) {
      void loadSms();
    }
  }, [dashboard.routerReachable]);

  const macPct = Math.min(100, (dashboard.slots.macFilterUsed / dashboard.slots.macFilterMax) * 100);
  const ratePct = Math.min(100, (dashboard.slots.rateLimitUsed / dashboard.slots.rateLimitMax) * 100);
  const urlPct =
    dashboard.slots.urlFilterMax > 0
      ? Math.min(100, (dashboard.slots.urlFilterUsed / dashboard.slots.urlFilterMax) * 100)
      : 0;
  const tel = dashboard.telemetry;

  return (
    <>
      {tel && (
        <div className="surface-block">
          <div className="section-head" style={{ marginTop: 0 }}>
            <h2>LTE signal and data usage</h2>
            <span className="section-note">
              {tel.provider || "SIM"} · {tel.networkType || "4G"}
              {tel.band ? ` B${tel.band}` : ""}
            </span>
          </div>
          <div className="kv-list" style={{ marginTop: 14 }}>
            <div className="kv-row">
              <span>Signal strength</span>
              <span style={{ fontWeight: 600 }}>
                {tel.signalBars}/5 bars{tel.rsrpDbm !== null ? ` (${tel.rsrpDbm} dBm)` : ""}
              </span>
            </div>
            <div className="kv-row">
              <span>Live modem speed</span>
              <span className="mono">
                {formatRate(tel.rxBytesPerSec)} ↓ / {formatRate(tel.txBytesPerSec)} ↑
              </span>
            </div>
            <div className="kv-row">
              <span>Monthly traffic</span>
              <span className="mono">
                {formatBytes(tel.monthlyRxBytes)} ↓ / {formatBytes(tel.monthlyTxBytes)} ↑
              </span>
            </div>
          </div>
        </div>
      )}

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

        <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
          {confirmReboot ? (
            <div className="confirm-strip" style={{ marginTop: 0 }} role="alert">
              <span>
                <strong>Reboot ZLT S10G?</strong> Wi-Fi drops for ~60 seconds while the modem restarts.
              </span>
              <div className="row-actions">
                <button type="button" className="btn" onClick={() => setConfirmReboot(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={async () => {
                    setConfirmReboot(false);
                    await onReboot();
                  }}
                >
                  Confirm reboot
                </button>
              </div>
            </div>
          ) : (
            <div className="row-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn danger"
                disabled={busy || !dashboard.routerReachable}
                onClick={() => setConfirmReboot(true)}
              >
                <Power size={15} aria-hidden="true" />
                <span>Reboot modem</span>
              </button>
              {pinRequired && (
                <button type="button" className="btn" onClick={() => void onLogout()}>
                  <LogOut size={15} aria-hidden="true" />
                  <span>Lock app</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="surface-block">
        <div className="section-head" style={{ marginTop: 0 }}>
          <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <MessageSquare size={15} aria-hidden="true" />
            <span>SIM SMS inbox</span>
          </h2>
          <button
            type="button"
            className="btn"
            disabled={smsLoading || !dashboard.routerReachable}
            onClick={() => void loadSms()}
          >
            <RefreshCw size={14} className={smsLoading ? "spin" : ""} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>

        {smsError && (
          <p className="section-note" style={{ color: "var(--danger)", marginTop: 10 }}>
            {smsError}
          </p>
        )}

        {smsLoading && !sms ? (
          <div style={{ marginTop: 12 }}>
            <div className="skeleton-row" />
          </div>
        ) : sms && sms.length > 0 ? (
          <div style={{ marginTop: 8 }}>
            {sms.map((m) => (
              <div className="sms-item" key={m.id}>
                <div className="sms-meta">
                  <strong>{m.sender}</strong>
                  <span className="mono section-note">{m.date}</span>
                </div>
                <p className="sms-body">{m.body}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="section-note" style={{ marginTop: 10 }}>
            No SIM messages loaded yet.
          </p>
        )}
      </div>
    </>
  );
}
