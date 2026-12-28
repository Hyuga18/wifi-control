import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CheckSquare, Clock, Gauge, Pencil, Search, ShieldBan, ShieldCheck, Square } from "lucide-react";
import type { ControlMode, DashboardView, DeviceView } from "../api";

type FilterKind = "all" | "online" | "new" | "limited" | "blocked";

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

function convertDraftUnit(
  currentUnit: SpeedUnit,
  nextUnit: SpeedUnit,
  downDraft: string,
  upDraft: string,
): { down: string; up: string } {
  if (currentUnit === nextUnit) return { down: downDraft, up: upDraft };
  const dVal = Number(downDraft);
  const uVal = Number(upDraft);
  if (!Number.isFinite(dVal) || dVal <= 0 || !Number.isFinite(uVal) || uVal <= 0) {
    return { down: downDraft, up: upDraft };
  }
  if (nextUnit === "Mbps") {
    return {
      down: String(Math.round((dVal / 125) * 100) / 100),
      up: String(Math.round((uVal / 125) * 100) / 100),
    };
  }
  return {
    down: String(Math.max(1, Math.round(dVal * 125))),
    up: String(Math.max(1, Math.round(uVal * 125))),
  };
}

interface Props {
  dashboard: DashboardView;
  busyMac: string | null;
  busyGlobal: boolean;
  onUnlockWifi: () => Promise<void>;
  onRename: (mac: string, nickname: string) => Promise<boolean>;
  onAcknowledge: (mac: string) => Promise<boolean>;
  onSetAdmin: (mac: string, isAdmin: boolean) => Promise<boolean>;
  onBlock: (mac: string) => Promise<boolean>;
  onUnblock: (mac: string) => Promise<boolean>;
  onSetSpeedKBps: (mac: string, downKBps: number, upKBps: number) => Promise<boolean>;
  onClearSpeed: (mac: string) => Promise<boolean>;
  onSetMode: (mode: ControlMode) => Promise<void>;
  onSetTimer: (
    mac: string,
    payload: { kind: "block" | "limit"; durationMinutes: number; downloadKBps?: number; uploadKBps?: number },
  ) => Promise<boolean>;
  onClearTimer: (mac: string) => Promise<boolean>;
  onSetSchedule: (
    mac: string,
    payload: {
      kind: "block" | "limit";
      startTime: string;
      endTime: string;
      downloadKBps?: number;
      uploadKBps?: number;
    },
  ) => Promise<boolean>;
  onClearSchedule: (mac: string) => Promise<boolean>;
  onBatchBlock: (macs: string[]) => Promise<boolean>;
  onBatchUnblock: (macs: string[]) => Promise<boolean>;
  onBatchSetSpeedKBps: (macs: string[], downKBps: number, upKBps: number) => Promise<boolean>;
  onBatchClearSpeed: (macs: string[]) => Promise<boolean>;
}

export function DevicesView({
  dashboard,
  busyMac,
  busyGlobal,
  onUnlockWifi,
  onRename,
  onAcknowledge,
  onSetAdmin,
  onBlock,
  onUnblock,
  onSetSpeedKBps,
  onClearSpeed,
  onSetMode,
  onSetTimer,
  onClearTimer,
  onSetSchedule,
  onClearSchedule,
  onBatchBlock,
  onBatchUnblock,
  onBatchSetSpeedKBps,
  onBatchClearSpeed,
}: Props) {
  const [expanded, setExpanded] = useState<{ mac: string; mode: "limit" | "rename" } | null>(null);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>("KB/s");
  const [downDraft, setDownDraft] = useState("100");
  const [upDraft, setUpDraft] = useState("50");
  const [schedStart, setSchedStart] = useState("23:00");
  const [schedEnd, setSchedEnd] = useState("06:00");
  const [schedKind, setSchedKind] = useState<"limit" | "block">("limit");

  const [filterKind, setFilterKind] = useState<FilterKind>("all");
  const [query, setQuery] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedMacs, setSelectedMacs] = useState<string[]>([]);
  const [batchLimitOpen, setBatchLimitOpen] = useState(false);
  const [batchUnit, setBatchUnit] = useState<SpeedUnit>("KB/s");
  const [batchDown, setBatchDown] = useState("100");
  const [batchUp, setBatchUp] = useState("50");

  const allDevices = useMemo(
    () => [...dashboard.online, ...dashboard.offline],
    [dashboard.online, dashboard.offline],
  );

  const matchesFilter = (d: DeviceView): boolean => {
    if (filterKind === "online" && !d.online) return false;
    if (filterKind === "new" && (!d.online || d.known || d.blocked)) return false;
    if (filterKind === "limited" && !d.speedLimit) return false;
    if (filterKind === "blocked" && !d.blocked) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      d.name.toLowerCase().includes(q) ||
      d.hostname.toLowerCase().includes(q) ||
      d.ip.toLowerCase().includes(q) ||
      d.mac.toLowerCase().includes(q)
    );
  };

  const filteredOnline = dashboard.online.filter(matchesFilter);
  const filteredOffline = dashboard.offline.filter(matchesFilter);
  const visibleDevices = [...filteredOnline, ...filteredOffline];
  const visibleSelectableMacKey = visibleDevices
    .filter((d) => !d.isAdmin)
    .map((d) => d.mac)
    .join(",");

  // Keep selection strictly scoped to currently visible non-admin devices so hidden/admin items are never mutated.
  useEffect(() => {
    const visibleSet = new Set(visibleSelectableMacKey ? visibleSelectableMacKey.split(",") : []);
    setSelectedMacs((prev) => {
      const next = prev.filter((m) => visibleSet.has(m));
      return next.length === prev.length ? prev : next;
    });
  }, [visibleSelectableMacKey]);
  const selectedSet = new Set(selectedMacs);
  const selectedDevices = allDevices.filter((d) => selectedSet.has(d.mac));
  const selectedHasBlocked = selectedDevices.some((d) => d.blocked);
  const selectedHasLimited = selectedDevices.some((d) => Boolean(d.speedLimit));

  const toggleSelected = (mac: string) => {
    setSelectedMacs((prev) => (prev.includes(mac) ? prev.filter((m) => m !== mac) : [...prev, mac]));
  };

  const selectAllVisibleNonAdmin = () => {
    setSelectedMacs(visibleDevices.filter((d) => !d.isAdmin).map((d) => d.mac));
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedMacs([]);
    setBatchLimitOpen(false);
  };

  const handleBatchCustomSpeed = async (e: FormEvent) => {
    e.preventDefault();
    const down = Number(batchDown);
    const up = Number(batchUp);
    if (!Number.isFinite(down) || !Number.isFinite(up) || down <= 0 || up <= 0) return;
    const downKBps = batchUnit === "KB/s" ? Math.round(down) : Math.max(1, Math.round(down * 125));
    const upKBps = batchUnit === "KB/s" ? Math.round(up) : Math.max(1, Math.round(up * 125));
    if (await onBatchSetSpeedKBps(selectedMacs, downKBps, upKBps)) {
      exitSelectMode();
    }
  };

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
    if (mode === "limit") {
      setSchedStart(device.schedule?.startTime ?? "23:00");
      setSchedEnd(device.schedule?.endTime ?? "06:00");
      setSchedKind(device.schedule?.kind ?? "limit");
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
          <div className="device-row-select">
            {selectMode && (
              <input
                type="checkbox"
                className="row-check"
                checked={selectedSet.has(d.mac)}
                disabled={d.isAdmin}
                title={d.isAdmin ? "Admin devices are excluded from batch edits" : `Select ${d.name}`}
                aria-label={`Select ${d.name}`}
                onChange={() => {
                  if (!d.isAdmin) toggleSelected(d.mac);
                }}
              />
            )}
            <div className="device-info">
              <div className="device-name-line">
                <span className="device-name">{d.name}</span>
                {!d.known && d.online && <span className="tag new">New device</span>}
                {d.isHost && <span className="tag admin">This Mac</span>}
                {d.isAdmin && !d.isHost && <span className="tag admin">Admin</span>}
                {d.blocked && <span className="tag blocked">Blocked</span>}
                {d.speedLimit && (
                  <span className={`tag ${d.speedLimit.enforced || !d.online ? "capped" : "pending"}`}>
                    {formatSpeedPair(d.speedLimit.downloadKBps, d.speedLimit.uploadKBps)}
                    {d.online && !d.speedLimit.enforced ? " · syncing" : ""}
                  </span>
                )}
                {d.timer && (
                  <span className="tag pending">
                    <Clock size={11} aria-hidden="true" />
                    {d.timer.kind === "block" ? "Paused" : "Cap"} · {d.timer.remainingMinutes}m left
                  </span>
                )}
                {d.schedule && (
                  <span className="tag capped">
                    Quiet {d.schedule.startTime}–{d.schedule.endTime}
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
          </div>

          <div className="row-actions">
            <button
              type="button"
              className={`btn ${isLimitOpen ? "active" : ""}`}
              disabled={isBusy || d.isAdmin}
              title={
                d.isAdmin
                  ? "Admin devices are protected from speed limits, timers, and quiet hours"
                  : "Set speed limit, timer, or quiet hours"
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
                title={d.isAdmin ? "Admin devices cannot be blocked" : "Block device from Wi-Fi"}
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

        {isLimitOpen && !d.isAdmin && (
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
                        disabled={isBusy || !dashboard.capabilities.rateLimit}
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
                        const converted = convertDraftUnit(speedUnit, unit, downDraft, upDraft);
                        setDownDraft(converted.down);
                        setUpDraft(converted.up);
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
                <button
                  type="submit"
                  className="btn primary"
                  disabled={isBusy || !dashboard.capabilities.rateLimit}
                >
                  Apply
                </button>
              </form>

              <div className="drawer-divider">
                <span className="field-label">Timed cap or pause (auto-restores when done)</span>
                <div className="preset-row">
                  <button
                    type="button"
                    className="preset-btn"
                    disabled={isBusy || !dashboard.capabilities.rateLimit}
                    onClick={() =>
                      void onSetTimer(d.mac, {
                        kind: "limit",
                        durationMinutes: 60,
                        downloadKBps: 100,
                        uploadKBps: 50,
                      })
                    }
                  >
                    100 KB/s · 1h
                  </button>
                  <button
                    type="button"
                    className="preset-btn"
                    disabled={isBusy || !dashboard.capabilities.rateLimit}
                    onClick={() =>
                      void onSetTimer(d.mac, {
                        kind: "limit",
                        durationMinutes: 120,
                        downloadKBps: 100,
                        uploadKBps: 50,
                      })
                    }
                  >
                    100 KB/s · 2h
                  </button>
                  <button
                    type="button"
                    className="preset-btn"
                    disabled={isBusy}
                    onClick={() => void onSetTimer(d.mac, { kind: "block", durationMinutes: 30 })}
                  >
                    Pause · 30m
                  </button>
                  <button
                    type="button"
                    className="preset-btn"
                    disabled={isBusy}
                    onClick={() => void onSetTimer(d.mac, { kind: "block", durationMinutes: 60 })}
                  >
                    Pause · 1h
                  </button>
                  {d.timer && (
                    <button
                      type="button"
                      className="preset-btn"
                      disabled={isBusy}
                      onClick={() => void onClearTimer(d.mac)}
                    >
                      Cancel timer
                    </button>
                  )}
                </div>
              </div>

              <div className="drawer-divider">
                <span className="field-label">Daily quiet hours (local Mac time)</span>
                <form
                  className="inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void onSetSchedule(d.mac, {
                      kind: schedKind,
                      startTime: schedStart,
                      endTime: schedEnd,
                      downloadKBps: 100,
                      uploadKBps: 50,
                    });
                  }}
                >
                  <input
                    aria-label="Quiet hours start"
                    className="input"
                    type="time"
                    value={schedStart}
                    onChange={(e) => setSchedStart(e.target.value)}
                    required
                  />
                  <span className="section-note">to</span>
                  <input
                    aria-label="Quiet hours end"
                    className="input"
                    type="time"
                    value={schedEnd}
                    onChange={(e) => setSchedEnd(e.target.value)}
                    required
                  />
                  <div className="preset-row" role="group" aria-label="Quiet hours action">
                    <button
                      type="button"
                      className="preset-btn"
                      aria-pressed={schedKind === "limit"}
                      onClick={() => setSchedKind("limit")}
                    >
                      100 KB/s
                    </button>
                    <button
                      type="button"
                      className="preset-btn"
                      aria-pressed={schedKind === "block"}
                      onClick={() => setSchedKind("block")}
                    >
                      Block
                    </button>
                  </div>
                  <button type="submit" className="btn" disabled={isBusy}>
                    Save
                  </button>
                  {d.schedule && (
                    <button
                      type="button"
                      className="btn danger"
                      disabled={isBusy}
                      onClick={() => void onClearSchedule(d.mac)}
                    >
                      Remove
                    </button>
                  )}
                </form>
              </div>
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
              {!d.isHost && (
                <button
                  type="button"
                  className="btn"
                  disabled={isBusy}
                  onClick={async () => {
                    if (await onSetAdmin(d.mac, !d.isAdmin)) {
                      setExpanded(null);
                    }
                  }}
                >
                  {d.isAdmin ? "Remove admin" : "Make admin"}
                </button>
              )}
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
  const counts = {
    all: allDevices.length,
    online: dashboard.online.length,
    new: newDevices.length,
    limited: allDevices.filter((d) => Boolean(d.speedLimit)).length,
    blocked: allDevices.filter((d) => d.blocked).length,
  };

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

      <div className="mode-strip" role="group" aria-label="One-tap Wi-Fi mode">
        <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>Mode</span>
        <div className="preset-row">
          {(
            [
              ["normal", "Normal"],
              ["work", "Work (100 KB/s)"],
              ["gaming", "Gaming (50 KB/s)"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="preset-btn"
              aria-pressed={dashboard.mode === id}
              disabled={busyGlobal || !dashboard.routerReachable}
              onClick={() => void onSetMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="filter-toolbar">
        <div className="filter-top">
          <div className="search-wrap">
            <Search size={15} className="search-icon" aria-hidden="true" />
            <input
              type="search"
              aria-label="Filter devices by name, IP, or MAC"
              className="input search-input"
              placeholder="Filter name, IP, or MAC…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={`btn ${selectMode ? "active" : ""}`}
            aria-pressed={selectMode}
            onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
          >
            {selectMode ? (
              <CheckSquare size={15} aria-hidden="true" />
            ) : (
              <Square size={15} aria-hidden="true" />
            )}
            <span>{selectMode ? "Done" : "Select"}</span>
          </button>
        </div>

        <div className="preset-row" role="group" aria-label="Filter devices by status">
          {(
            [
              ["all", `All (${counts.all})`],
              ["online", `Online (${counts.online})`],
              ["new", `New (${counts.new})`],
              ["limited", `Limited (${counts.limited})`],
              ["blocked", `Blocked (${counts.blocked})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="preset-btn"
              aria-pressed={filterKind === id}
              onClick={() => setFilterKind(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {selectMode && (
        <div className="batch-bar" role="region" aria-label="Batch device actions">
          <div className="batch-bar-row">
            <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>
              {selectedMacs.length} selected
            </span>
            <div className="row-actions" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn"
                disabled={busyGlobal || visibleDevices.every((d) => d.isAdmin)}
                onClick={selectAllVisibleNonAdmin}
              >
                Select others ({visibleDevices.filter((d) => !d.isAdmin).length})
              </button>
              {selectedMacs.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  disabled={busyGlobal}
                  onClick={() => {
                    setSelectedMacs([]);
                    setBatchLimitOpen(false);
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {selectedMacs.length > 0 && (
            <div className="row-actions" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className={`btn ${batchLimitOpen ? "active" : ""}`}
                disabled={busyGlobal || !dashboard.capabilities.rateLimit}
                onClick={() => setBatchLimitOpen((v) => !v)}
              >
                <Gauge size={15} aria-hidden="true" />
                <span>Limit selected</span>
              </button>
              {selectedHasLimited && (
                <button
                  type="button"
                  className="btn"
                  disabled={busyGlobal}
                  onClick={async () => {
                    if (await onBatchClearSpeed(selectedMacs)) exitSelectMode();
                  }}
                >
                  Remove caps
                </button>
              )}
              {selectedHasBlocked && (
                <button
                  type="button"
                  className="btn"
                  disabled={busyGlobal}
                  onClick={async () => {
                    if (await onBatchUnblock(selectedMacs)) exitSelectMode();
                  }}
                >
                  <ShieldCheck size={15} aria-hidden="true" />
                  <span>Unblock</span>
                </button>
              )}
              <button
                type="button"
                className="btn danger"
                disabled={busyGlobal}
                title="Block selected devices"
                onClick={async () => {
                  if (await onBatchBlock(selectedMacs)) exitSelectMode();
                }}
              >
                <ShieldBan size={15} aria-hidden="true" />
                <span>Block ({selectedMacs.length})</span>
              </button>
            </div>
          )}

          {batchLimitOpen && selectedMacs.length > 0 && (
            <div className="drawer-grid" style={{ paddingTop: 6, borderTop: "1px solid var(--border)" }}>
              <div className="preset-row">
                {SPEED_PRESETS.filter((p) => p.downKBps !== null).map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="preset-btn"
                    disabled={busyGlobal}
                    onClick={async () => {
                      if (
                        p.downKBps !== null &&
                        p.upKBps !== null &&
                        (await onBatchSetSpeedKBps(selectedMacs, p.downKBps, p.upKBps))
                      ) {
                        exitSelectMode();
                      }
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <form className="inline-form" onSubmit={(e) => void handleBatchCustomSpeed(e)}>
                <div className="preset-row" role="group" aria-label="Batch speed unit">
                  {(["KB/s", "Mbps"] as const).map((unit) => (
                    <button
                      key={unit}
                      type="button"
                      className="preset-btn"
                      aria-pressed={batchUnit === unit}
                      onClick={() => {
                        const converted = convertDraftUnit(batchUnit, unit, batchDown, batchUp);
                        setBatchDown(converted.down);
                        setBatchUp(converted.up);
                        setBatchUnit(unit);
                      }}
                    >
                      {unit}
                    </button>
                  ))}
                </div>
                <input
                  aria-label={`Batch download ${batchUnit}`}
                  className="input input-sm"
                  type="number"
                  step={batchUnit === "KB/s" ? "1" : "any"}
                  min={batchUnit === "KB/s" ? "1" : "0.01"}
                  max={batchUnit === "KB/s" ? "1000000" : "1000"}
                  value={batchDown}
                  onChange={(e) => setBatchDown(e.target.value)}
                  required
                />
                <input
                  aria-label={`Batch upload ${batchUnit}`}
                  className="input input-sm"
                  type="number"
                  step={batchUnit === "KB/s" ? "1" : "any"}
                  min={batchUnit === "KB/s" ? "1" : "0.01"}
                  max={batchUnit === "KB/s" ? "1000000" : "1000"}
                  value={batchUp}
                  onChange={(e) => setBatchUp(e.target.value)}
                  required
                />
                <button type="submit" className="btn primary" disabled={busyGlobal}>
                  Apply to {selectedMacs.length}
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      <div className="section-head">
        <h2>Connected now ({filteredOnline.length})</h2>
        <span className="section-note">Auto-syncs DHCP IPs every 20s</span>
      </div>

      {filteredOnline.length === 0 ? (
        <div className="surface-block">
          <span className="section-note">
            {dashboard.online.length === 0
              ? "No connected devices reported by the modem yet."
              : "No connected devices match the current filter."}
          </span>
        </div>
      ) : (
        <div className="device-list">{filteredOnline.map(renderDeviceRow)}</div>
      )}

      {filteredOffline.length > 0 && (
        <>
          <div className="section-head">
            <h2>Offline and blocked ({filteredOffline.length})</h2>
            <span className="section-note">Saved locally in SQLite</span>
          </div>
          <div className="device-list">{filteredOffline.map(renderDeviceRow)}</div>
        </>
      )}
    </>
  );
}
