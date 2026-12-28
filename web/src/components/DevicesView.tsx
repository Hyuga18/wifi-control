import { useState, type FormEvent } from "react";
import { Gauge, Pencil, ShieldBan, ShieldCheck } from "lucide-react";
import type { DashboardView, DeviceView } from "../api";

const SPEED_PRESETS = [
  { label: "Unlimited", downKBps: null, upKBps: null },
  { label: "50 KB/s", downKBps: 50, upKBps: 25 },
  { label: "100 KB/s", downKBps: 100, upKBps: 50 },
  { label: "250 KB/s", downKBps: 250, upKBps: 100 },
  { label: "1 Mbps", downKBps: 125, upKBps: 63 },
  { label: "3 Mbps", downKBps: 375, upKBps: 125 },
  { label: "5 Mbps", downKBps: 625, upKBps: 250 },
  { label: "10 Mbps", downKBps: 1250, upKBps: 625 },
] as const;

type SpeedUnit = "KB/s" | "Mbps";

export function isNeatMbps(downKBps: number, upKBps: number): boolean {
  const downNeat = downKBps >= 125 && downKBps % 125 === 0;
  const upNeat = upKBps >= 63 && (upKBps % 125 === 0 || (upKBps * 2) % 125 <= 1);
  return downNeat && upNeat;
}

export function formatSpeedPair(downKBps: number, upKBps: number): string {
  if (!isNeatMbps(downKBps, upKBps)) {
    return `${downKBps}↓ / ${upKBps}↑ KB/s`;
  }
  const downMbps = Math.round((downKBps / 125) * 100) / 100;
  const upMbps = Math.round((upKBps / 125) * 100) / 100;
  return `${downMbps}↓ / ${upMbps}↑ Mbps`;
}

interface Props {
  dashboard: DashboardView;
  busyMac: string | null;
  busyGlobal: boolean;
  onUnlockWifi: () => Promise<void>;
  onRename: (mac: string, nickname: string) => Promise<boolean>;
  onAcknowledge: (mac: string) => Promise<boolean>;
  onBlock: (mac: string) => Promise<boolean>;
  onUnblock: (mac: string) => Promise<boolean>;
  onSetSpeedKBps: (mac: string, downKBps: number, upKBps: number) => Promise<boolean>;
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
  onSetSpeedKBps,
  onClearSpeed,
}: Props) {
  const [expanded, setExpanded] = useState<{ mac: string; mode: "limit" | "rename" } | null>(null);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>("KB/s");
  const [downDraft, setDownDraft] = useState("100");
  const [upDraft, setUpDraft] = useState("50");

  const toggleDrawer = (device: DeviceView, mode: "limit" | "rename") => {
    if (expanded?.mac === device.mac && expanded.mode === mode) {
      setExpanded(null);
      return;
    }
    if (mode === "rename") {
      setNicknameDraft(device.nickname ?? device.name);
    } else if (
      device.speedLimit &&
      isNeatMbps(device.speedLimit.downloadKBps, device.speedLimit.uploadKBps)
    ) {
      setSpeedUnit("Mbps");
      setDownDraft(String(device.speedLimit.downloadMbps));
      setUpDraft(String(device.speedLimit.uploadMbps));
    } else if (device.speedLimit) {
      setSpeedUnit("KB/s");
      setDownDraft(String(device.speedLimit.downloadKBps));
      setUpDraft(String(device.speedLimit.uploadKBps));
    } else {
      setSpeedUnit("KB/s");
      setDownDraft("100");
      setUpDraft("50");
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
    const downKBps = speedUnit === "KB/s" ? Math.round(down) : Math.max(1, Math.round(down * 125));
    const upKBps = speedUnit === "KB/s" ? Math.round(up) : Math.max(1, Math.round(up * 125));
    await onSetSpeedKBps(mac, downKBps, upKBps);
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
                  {formatSpeedPair(d.speedLimit.downloadKBps, d.speedLimit.uploadKBps)}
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
                  Speed limit for {d.name} (1 KB/s – 1,000,000 KB/s on ZLT S10G)
                </span>
                <div className="preset-row">
                  {SPEED_PRESETS.map((p) => {
                    const active =
                      p.downKBps === null
                        ? !d.speedLimit
                        : d.speedLimit?.downloadKBps === p.downKBps && d.speedLimit?.uploadKBps === p.upKBps;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        className="preset-btn"
                        aria-pressed={active}
                        disabled={isBusy}
                        onClick={() => {
                          if (p.downKBps === null || p.upKBps === null) {
                            void onClearSpeed(d.mac);
                          } else {
                            setSpeedUnit("KB/s");
                            setDownDraft(String(p.downKBps));
                            setUpDraft(String(p.upKBps));
                            void onSetSpeedKBps(d.mac, p.downKBps, p.upKBps);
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
                <div className="preset-row" role="group" aria-label="Speed unit">
                  {(["KB/s", "Mbps"] as const).map((unit) => (
                    <button
                      key={unit}
                      type="button"
                      className="preset-btn"
                      aria-pressed={speedUnit === unit}
                      onClick={() => {
                        if (speedUnit === unit) return;
                        const dVal = Number(downDraft);
                        const uVal = Number(upDraft);
                        if (Number.isFinite(dVal) && dVal > 0 && Number.isFinite(uVal) && uVal > 0) {
                          if (unit === "Mbps") {
                            setDownDraft(String(Math.round((dVal / 125) * 100) / 100));
                            setUpDraft(String(Math.round((uVal / 125) * 100) / 100));
                          } else {
                            setDownDraft(String(Math.max(1, Math.round(dVal * 125))));
                            setUpDraft(String(Math.max(1, Math.round(uVal * 125))));
                          }
                        }
                        setSpeedUnit(unit);
                      }}
                    >
                      {unit}
                    </button>
                  ))}
                </div>
                <input
                  id={`down-${d.mac}`}
                  aria-label={`Download ${speedUnit}`}
                  className="input input-sm"
                  type="number"
                  step={speedUnit === "KB/s" ? "1" : "any"}
                  min={speedUnit === "KB/s" ? "1" : "0.01"}
                  max={speedUnit === "KB/s" ? "1000000" : "1000"}
                  placeholder="Down"
                  value={downDraft}
                  onChange={(e) => setDownDraft(e.target.value)}
                  required
                />
                <input
                  aria-label={`Upload ${speedUnit}`}
                  className="input input-sm"
                  type="number"
                  step={speedUnit === "KB/s" ? "1" : "any"}
                  min={speedUnit === "KB/s" ? "1" : "0.01"}
                  max={speedUnit === "KB/s" ? "1000000" : "1000"}
                  placeholder="Up"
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
