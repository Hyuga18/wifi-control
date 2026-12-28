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
        <div className="cc-metric-grid" aria-label="LTE signal and traffic">
          <div className="cc-metric-tile">
            <span className="cc-metric-label">Signal ({tel.networkType || "LTE"}{tel.band ? ` B${tel.band}` : ""})</span>
            <span className="cc-metric-val">{tel.signalBars}/5 bars</span>
            <span className="cc-metric-sub">{tel.rsrpDbm !== null ? `${tel.rsrpDbm} dBm · ${tel.provider || "SIM"}` : tel.provider || "SIM"}</span>
          </div>
          <div className="cc-metric-tile">
            <span className="cc-metric-label">Live speed</span>
            <span className="cc-metric-val mono">{formatRate(tel.rxBytesPerSec)} ↓</span>
            <span className="cc-metric-sub mono">{formatRate(tel.txBytesPerSec)} ↑</span>
          </div>
          <div className="cc-metric-tile">
            <span className="cc-metric-label">Monthly data</span>
            <span className="cc-metric-val mono">{formatBytes(tel.monthlyRxBytes)}</span>
            <span className="cc-metric-sub mono">Up {formatBytes(tel.monthlyTxBytes)}</span>
          </div>
        </div>
      )}

      <section className="cc-module">
        <div className="cc-module-head">
          <h2>Modem status</h2>
          <span className="section-note">Globe At Home ZLT S10G</span>
        </div>

        <div className="kv-list">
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
      </section>

      <section className="cc-module">
        <div className="cc-module-head">
          <h2>
            <MessageSquare size={14} aria-hidden="true" />
            <span>SIM SMS inbox</span>
          </h2>
          <button
            type="button"
            className="btn"
            disabled={smsLoading || !dashboard.routerReachable}
            onClick={() => void loadSms()}
          >
            <RefreshCw size={13} className={smsLoading ? "spin" : ""} aria-hidden="true" />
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
      </section>
    </>
  );
}
