import { useState, type FormEvent } from "react";
import { Gauge, Pencil, ShieldBan, ShieldCheck } from "lucide-react";
import type { DashboardView, DeviceView } from "../api";

const SPEED_PRESETS = [
  { label: "Unlimited", down: null, up: null },
  { label: "1 Mbps", down: 1, up: 0.5 },
  { label: "3 Mbps", down: 3, up: 1 },
  { label: "5 Mbps", down: 5, up: 2 },
  { label: "10 Mbps", down: 10, up: 5 },
] as const;

interface Props {
  dashboard: DashboardView;
  busyMac: string | null;
  busyGlobal: boolean;
  onUnlockWifi: () => Promise<void>;
  onRename: (mac: string, nickname: string) => Promise<boolean>;
  onAcknowledge: (mac: string) => Promise<boolean>;
  onBlock: (mac: string) => Promise<boolean>;
  onUnblock: (mac: string) => Promise<boolean>;
  onSetSpeed: (mac: string, down: number, up: number) => Promise<boolean>;
  onClearSpeed: (mac: string) => Promise<boolean>;
}

export function DevicesView({
  dashboard,
  busyMac,
  busyGlobal,
  onUnlockWifi,
  onRename,
  onAcknowledge,
  onBlock,
  onUnblock,
  onSetSpeed,
  onClearSpeed,
}: Props) {
  const [expanded, setExpanded] = useState<{ mac: string; mode: "limit" | "rename" } | null>(null);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [downDraft, setDownDraft] = useState("3");
  const [upDraft, setUpDraft] = useState("1");

  const toggleDrawer = (device: DeviceView, mode: "limit" | "rename") => {
    if (expanded?.mac === device.mac && expanded.mode === mode) {
      setExpanded(null);
      return;
    }
    if (mode === "rename") {
      setNicknameDraft(device.nickname ?? device.name);
    } else {
      setDownDraft(String(device.speedLimit?.downloadMbps ?? 3));
      setUpDraft(String(device.speedLimit?.uploadMbps ?? 1));
    }
    setExpanded({ mac: device.mac, mode });
  };

  const handleRenameSubmit = async (e: FormEvent, mac: string) => {
    e.preventDefault();
    const cleaned = nicknameDraft.trim();
    if (!cleaned) return;
    if (await onRename(mac, cleaned)) {
      setExpanded(null);
    }
  };

  const handleCustomSpeedSubmit = async (e: FormEvent, mac: string) => {
    e.preventDefault();
    const down = Number(downDraft);
    const up = Number(upDraft);
    if (!Number.isFinite(down) || !Number.isFinite(up) || down <= 0 || up <= 0) return;
    await onSetSpeed(mac, down, up);
  };

  const renderDeviceRow = (d: DeviceView) => {
    const isBusy = busyMac === d.mac;
    const isLimitOpen = expanded?.mac === d.mac && expanded.mode === "limit";
    const isRenameOpen = expanded?.mac === d.mac && expanded.mode === "rename";

    return (
      <div className="device-item" key={d.mac}>
        <div className="device-row">
          <div className="device-info">
            <div className="device-name-line">
              <span className="device-name">{d.name}</span>
              {!d.known && d.online && <span className="tag new">New device</span>}
              {d.isAdmin && <span className="tag admin">This Mac</span>}
              {d.blocked && <span className="tag blocked">Blocked</span>}
              {d.speedLimit && (
                <span className={`tag ${d.speedLimit.enforced || !d.online ? "capped" : "pending"}`}>
                  {d.speedLimit.downloadMbps}↓ / {d.speedLimit.uploadMbps}↑ Mbps
                  {d.online && !d.speedLimit.enforced ? " · syncing" : ""}
                </span>
              )}
            </div>
            <div className="device-sub">
              <span className="mono">{d.ip || "No IP"}</span>
              <span aria-hidden="true">·</span>
              <span className="mono">{d.mac}</span>
              {d.connection === "lan" && <span>· Wired LAN</span>}
            </div>
          </div>

          <div className="row-actions">
            <button
              type="button"
              className={`btn ${isLimitOpen ? "active" : ""}`}
              disabled={isBusy || !dashboard.capabilities.rateLimit}
              title={
                dashboard.capabilities.rateLimit
                  ? "Set per-device speed cap"
                  : "Rate limiting unavailable on current router firmware/account"
              }
              onClick={() => toggleDrawer(d, "limit")}
            >
              <Gauge size={15} aria-hidden="true" />
              <span>Limit</span>
            </button>

            <button
              type="button"
              className={`btn ${isRenameOpen ? "active" : ""}`}
              disabled={isBusy}
              onClick={() => toggleDrawer(d, "rename")}
            >
              <Pencil size={14} aria-hidden="true" />
              <span>Rename</span>
            </button>

            {d.blocked ? (
              <button
                type="button"
                className="btn"
                disabled={isBusy}
                onClick={() => void onUnblock(d.mac)}
              >
                <ShieldCheck size={15} aria-hidden="true" />
                <span>Unblock</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn danger"
                disabled={isBusy || d.isAdmin}
                title={d.isAdmin ? "Cannot block this Mac" : "Block device from Wi-Fi"}
                onClick={() => {
                  setExpanded(null);
                  void onBlock(d.mac);
                }}
              >
                <ShieldBan size={15} aria-hidden="true" />
                <span>Block</span>
              </button>
            )}
          </div>
        </div>

        {isLimitOpen && (
          <div className="inline-drawer">
            <div className="drawer-grid">
              <div>
                <span className="field-label">
                  Speed limit for {d.name} (converted to KB/s on ZLT S10G)
                </span>
                <div className="preset-row">
                  {SPEED_PRESETS.map((p) => {
                    const active =
                      p.down === null
                        ? !d.speedLimit
                        : d.speedLimit?.downloadMbps === p.down && d.speedLimit?.uploadMbps === p.up;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        className="preset-btn"
                        aria-pressed={active}
                        disabled={isBusy}
                        onClick={() => {
                          if (p.down === null || p.up === null) {
                            void onClearSpeed(d.mac);
                          } else {
                            setDownDraft(String(p.down));
                            setUpDraft(String(p.up));
                            void onSetSpeed(d.mac, p.down, p.up);
                          }
                        }}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <form className="inline-form" onSubmit={(e) => void handleCustomSpeedSubmit(e, d.mac)}>
                <label className="section-note" htmlFor={`down-${d.mac}`}>
                  Custom Mbps (down / up):
                </label>
                <input
                  id={`down-${d.mac}`}
                  className="input input-sm"
                  type="number"
                  step="0.1"
                  min="0.1"
                  max="1000"
                  value={downDraft}
                  onChange={(e) => setDownDraft(e.target.value)}
                  required
                />
                <input
                  aria-label="Upload Mbps"
                  className="input input-sm"
                  type="number"
                  step="0.1"
                  min="0.1"
                  max="1000"
                  value={upDraft}
                  onChange={(e) => setUpDraft(e.target.value)}
                  required
                />
                <button type="submit" className="btn primary" disabled={isBusy}>
                  Apply
                </button>
              </form>
            </div>
          </div>
        )}

        {isRenameOpen && (
          <div className="inline-drawer">
            <form className="inline-form" onSubmit={(e) => void handleRenameSubmit(e, d.mac)}>
              <input
                aria-label="Device nickname"
                className="input input-grow"
                value={nicknameDraft}
                onChange={(e) => setNicknameDraft(e.target.value)}
                maxLength={64}
                placeholder="Friendly name (e.g. Living Room TV)"
                required
              />
              <button type="submit" className="btn primary" disabled={isBusy}>
                Save name
              </button>
              {!d.known && (
                <button
                  type="button"
                  className="btn"
                  disabled={isBusy}
                  onClick={async () => {
                    if (await onAcknowledge(d.mac)) {
                      setExpanded(null);
                    }
                  }}
                >
                  Mark known
                </button>
              )}
            </form>
          </div>
        )}
      </div>
    );
  };

  const newDevices = dashboard.online.filter((d) => !d.known && !d.blocked);

  return (
    <>
      {dashboard.wifiLocked && (
        <div className="panel-banner danger">
          <span>
            <strong>Wi-Fi is locked.</strong> Only allowlisted devices can connect right now.
          </span>
          <button type="button" className="btn" disabled={busyGlobal} onClick={() => void onUnlockWifi()}>
            Unlock
          </button>
        </div>
      )}

      {newDevices.length > 0 && (
        <div className="panel-banner">
          <span>
            <strong>
              {newDevices.length} unrecognized {newDevices.length === 1 ? "device" : "devices"}
            </strong>{" "}
            connected ({newDevices.map((d) => d.name).join(", ")}). Rename to trust, cap speed, or
            block.
          </span>
        </div>
      )}

      <div className="section-head">
        <h2>Connected now ({dashboard.online.length})</h2>
        <span className="section-note">Auto-syncs DHCP IPs every 20s</span>
      </div>

      {dashboard.online.length === 0 ? (
        <div className="surface-block">
          <span className="section-note">No connected devices reported by the modem yet.</span>
        </div>
      ) : (
        <div className="device-list">{dashboard.online.map(renderDeviceRow)}</div>
      )}

      {dashboard.offline.length > 0 && (
        <>
          <div className="section-head">
            <h2>Offline and blocked ({dashboard.offline.length})</h2>
            <span className="section-note">Saved locally in SQLite</span>
          </div>
          <div className="device-list">{dashboard.offline.map(renderDeviceRow)}</div>
        </>
      )}
    </>
  );
}
