import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CheckSquare,
  Clock,
  Search,
  Shield,
  ShieldBan,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import type { ControlMode, DashboardView, DeviceView } from "../api";
import {
  SPEED_PRESETS,
  SpeedDurationControl,
  convertDraftUnit,
  formatSpeedPair,
  isNeatMbps,
  type SpeedDurationSubmit,
  type SpeedUnit,
} from "./SpeedDurationControl";

type FilterKind = "all" | "online" | "new" | "limited" | "blocked";
type DrawerTab = "speed" | "schedule" | "device";

const MODE_DESCRIPTIONS: Record<ControlMode, string> = {
  normal: "Each device uses its own rules.",
  work: "Non-admin devices capped to 100 KB/s; distractions blocked.",
  gaming: "Non-admin devices capped to 50 KB/s for low latency.",
};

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
  onBatchBlock: (macs: string[], durationMinutes?: number) => Promise<boolean>;
  onBatchUnblock: (macs: string[]) => Promise<boolean>;
  onBatchSetSpeedKBps: (
    macs: string[],
    downKBps: number,
    upKBps: number,
    durationMinutes?: number,
  ) => Promise<boolean>;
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
  const [expanded, setExpanded] = useState<{ mac: string; tab: DrawerTab } | null>(null);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [schedStart, setSchedStart] = useState("23:00");
  const [schedEnd, setSchedEnd] = useState("06:00");
  const [schedKind, setSchedKind] = useState<"limit" | "block">("limit");
  const [schedUnit, setSchedUnit] = useState<SpeedUnit>("KB/s");
  const [schedDown, setSchedDown] = useState("100");
  const [schedUp, setSchedUp] = useState("50");

  const [filterKind, setFilterKind] = useState<FilterKind>("all");
  const [query, setQuery] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedMacs, setSelectedMacs] = useState<string[]>([]);
  const [batchControlsOpen, setBatchControlsOpen] = useState(false);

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
    setBatchControlsOpen(false);
  };

  const openControls = (device: DeviceView, preferredTab?: DrawerTab) => {
    const defaultTab: DrawerTab = device.isAdmin ? "device" : preferredTab ?? "speed";
    if (expanded?.mac === device.mac && (!preferredTab || expanded.tab === defaultTab)) {
      setExpanded(null);
      return;
    }
    setNicknameDraft(device.nickname ?? device.name);
    setSchedStart(device.schedule?.startTime ?? "23:00");
    setSchedEnd(device.schedule?.endTime ?? "06:00");
    setSchedKind(device.schedule?.kind ?? (dashboard.capabilities.rateLimit ? "limit" : "block"));
    const sDown = device.schedule?.downloadKBps ?? 100;
    const sUp = device.schedule?.uploadKBps ?? 50;
    if (isNeatMbps(sDown, sUp)) {
      setSchedUnit("Mbps");
      setSchedDown(String(Math.round((sDown / 125) * 100) / 100));
      setSchedUp(String(Math.round((sUp / 125) * 100) / 100));
    } else {
      setSchedUnit("KB/s");
      setSchedDown(String(sDown));
      setSchedUp(String(sUp));
    }
    setExpanded({ mac: device.mac, tab: defaultTab });
  };

  const handleRenameSubmit = async (e: FormEvent, mac: string) => {
    e.preventDefault();
    const cleaned = nicknameDraft.trim();
    if (!cleaned) return;
    if (await onRename(mac, cleaned)) {
      setExpanded(null);
    }
  };

  const handleSingleSpeedDuration = async (mac: string, payload: SpeedDurationSubmit) => {
    if (payload.action === "block") {
      if (payload.durationMinutes !== null) {
        await onSetTimer(mac, { kind: "block", durationMinutes: payload.durationMinutes });
      } else {
        await onBlock(mac);
      }
      return;
    }

    if (payload.durationMinutes !== null) {
      await onSetTimer(mac, {
        kind: "limit",
        durationMinutes: payload.durationMinutes,
        downloadKBps: payload.downloadKBps,
        uploadKBps: payload.uploadKBps,
      });
    } else {
      await onSetSpeedKBps(mac, payload.downloadKBps, payload.uploadKBps);
    }
  };

  const handleBatchSpeedDuration = async (payload: SpeedDurationSubmit) => {
    const ok =
      payload.action === "block"
        ? await onBatchBlock(selectedMacs, payload.durationMinutes ?? undefined)
        : await onBatchSetSpeedKBps(
            selectedMacs,
            payload.downloadKBps,
            payload.uploadKBps,
            payload.durationMinutes ?? undefined,
          );
    if (ok) {
      exitSelectMode();
    }
  };

  const handleScheduleSubmit = async (e: FormEvent, mac: string) => {
    e.preventDefault();
    if (schedKind === "block") {
      await onSetSchedule(mac, {
        kind: "block",
        startTime: schedStart,
        endTime: schedEnd,
      });
      return;
    }
    const downNum = Number(schedDown);
    const upNum = Number(schedUp);
    if (!Number.isFinite(downNum) || !Number.isFinite(upNum) || downNum <= 0 || upNum <= 0) return;
    const downloadKBps =
      schedUnit === "KB/s" ? Math.round(downNum) : Math.max(1, Math.round(downNum * 125));
    const uploadKBps =
      schedUnit === "KB/s" ? Math.round(upNum) : Math.max(1, Math.round(upNum * 125));
    await onSetSchedule(mac, {
      kind: "limit",
      startTime: schedStart,
      endTime: schedEnd,
      downloadKBps,
      uploadKBps,
    });
  };

  const renderDeviceRow = (d: DeviceView) => {
    const isBusy = busyMac === d.mac;
    const isOpen = expanded?.mac === d.mac;
    const activeTab: DrawerTab = d.isAdmin ? "device" : expanded?.tab ?? "speed";
    const statusDotClass = d.blocked ? "danger" : d.online ? "" : "offline";

    return (
      <div className="device-item" key={d.mac}>
        <div className="device-row">
          <div className="device-row-left">
            {selectMode ? (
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
            ) : (
              <span className={`live-dot ${statusDotClass}`} aria-hidden="true" />
            )}

            <div className="device-info">
              <div className="device-name-line">
                <span className="device-name">{d.name}</span>
                {!d.known && d.online && <span className="tag new">New</span>}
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
                    {d.timer.kind === "block" ? "Paused" : "Timed"} · {d.timer.remainingMinutes}m left
                  </span>
                )}
                {d.schedule && (
                  <span className="tag capped">
                    Quiet {d.schedule.startTime}–{d.schedule.endTime}
                    {d.schedule.kind === "limit" && d.schedule.downloadKBps
                      ? ` · ${formatSpeedPair(d.schedule.downloadKBps, d.schedule.uploadKBps ?? Math.max(1, Math.round(d.schedule.downloadKBps / 2)))}`
                      : " · block"}
                  </span>
                )}
              </div>
              <div className="device-sub">
                <span className="mono">{d.ip || "Offline"}</span>
                <span aria-hidden="true">·</span>
                <span className="mono">{d.mac}</span>
                {d.connection === "lan" && <span>· LAN</span>}
              </div>
            </div>
          </div>

          <div className="row-actions">
            <button
              type="button"
              className={`btn ${isOpen ? "active" : ""}`}
              disabled={isBusy}
              onClick={() => openControls(d)}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>{d.isAdmin ? "Edit" : "Controls"}</span>
            </button>

            {!d.isAdmin &&
              (d.blocked ? (
                <button
                  type="button"
                  className="btn"
                  disabled={isBusy}
                  onClick={() => void onUnblock(d.mac)}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>Unblock</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn danger"
                  disabled={isBusy}
                  onClick={() => {
                    setExpanded(null);
                    void onBlock(d.mac);
                  }}
                >
                  <ShieldBan size={14} aria-hidden="true" />
                  <span>Block</span>
                </button>
              ))}
          </div>
        </div>

        {isOpen && (
          <div className="inline-drawer">
            {!d.isAdmin && (
              <div className="segmented-control compact" role="tablist" aria-label={`Controls for ${d.name}`}>
                <button
                  type="button"
                  role="tab"
                  className="seg-btn"
                  aria-selected={activeTab === "speed"}
                  onClick={() => setExpanded({ mac: d.mac, tab: "speed" })}
                >
                  Speed &amp; Timer
                </button>
                <button
                  type="button"
                  role="tab"
                  className="seg-btn"
                  aria-selected={activeTab === "schedule"}
                  onClick={() => setExpanded({ mac: d.mac, tab: "schedule" })}
                >
                  Quiet Hours
                </button>
                <button
                  type="button"
                  role="tab"
                  className="seg-btn"
                  aria-selected={activeTab === "device"}
                  onClick={() => setExpanded({ mac: d.mac, tab: "device" })}
                >
                  Device
                </button>
              </div>
            )}

            {activeTab === "speed" && !d.isAdmin && (
              <SpeedDurationControl
                key={`${d.mac}-${d.speedLimit?.downloadKBps ?? 100}-${d.speedLimit?.uploadKBps ?? 50}-${d.timer?.kind ?? "none"}-${d.timer?.expiresAt ?? "none"}`}
                initialAction={d.timer?.kind === "block" ? "block" : "limit"}
                initialDownKBps={d.speedLimit?.downloadKBps ?? 100}
                initialUpKBps={d.speedLimit?.uploadKBps ?? 50}
                initialDurationMinutes={d.timer?.remainingMinutes ?? null}
                rateLimitSupported={dashboard.capabilities.rateLimit}
                busy={isBusy}
                hasActiveLimit={Boolean(d.speedLimit)}
                hasActiveTimer={Boolean(d.timer)}
                onApply={(payload) => handleSingleSpeedDuration(d.mac, payload)}
                onClearLimit={() => onClearSpeed(d.mac).then(() => undefined)}
                onCancelTimer={() => onClearTimer(d.mac).then(() => undefined)}
              />
            )}

            {activeTab === "schedule" && !d.isAdmin && (
              <form className="cc-form-stack" onSubmit={(e) => void handleScheduleSubmit(e, d.mac)}>
                <div className="cc-field-group">
                  <div className="cc-field-head">
                    <span className="field-label">Daily quiet window (Mac local time)</span>
                    <div className="segmented-control mini" role="group" aria-label="Quiet hours action">
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={schedKind === "limit"}
                        disabled={!dashboard.capabilities.rateLimit}
                        onClick={() => setSchedKind("limit")}
                      >
                        Speed cap
                      </button>
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={schedKind === "block"}
                        onClick={() => setSchedKind("block")}
                      >
                        Block
                      </button>
                    </div>
                  </div>
                  <div className="inline-form">
                    <div className="cc-input-col">
                      <label className="field-sublabel" htmlFor={`sched-start-${d.mac}`}>
                        From
                      </label>
                      <input
                        id={`sched-start-${d.mac}`}
                        className="input"
                        type="time"
                        value={schedStart}
                        onChange={(e) => setSchedStart(e.target.value)}
                        required
                      />
                    </div>
                    <div className="cc-input-col">
                      <label className="field-sublabel" htmlFor={`sched-end-${d.mac}`}>
                        Until
                      </label>
                      <input
                        id={`sched-end-${d.mac}`}
                        className="input"
                        type="time"
                        value={schedEnd}
                        onChange={(e) => setSchedEnd(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                </div>

                {schedKind === "limit" && (
                  <div className="cc-field-group">
                    <span className="field-label">Quiet-hours speed</span>
                    <div className="chip-row">
                      {SPEED_PRESETS.slice(0, 4).map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          className="chip-btn"
                          disabled={isBusy || !dashboard.capabilities.rateLimit}
                          onClick={() => {
                            if (isNeatMbps(p.downKBps, p.upKBps)) {
                              setSchedUnit("Mbps");
                              setSchedDown(String(Math.round((p.downKBps / 125) * 100) / 100));
                              setSchedUp(String(Math.round((p.upKBps / 125) * 100) / 100));
                            } else {
                              setSchedUnit("KB/s");
                              setSchedDown(String(p.downKBps));
                              setSchedUp(String(p.upKBps));
                            }
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <div className="cc-speed-inputs">
                      <div className="cc-input-col">
                        <label className="field-sublabel" htmlFor={`sched-down-${d.mac}`}>
                          Download ({schedUnit})
                        </label>
                        <input
                          id={`sched-down-${d.mac}`}
                          className="input"
                          type="number"
                          step={schedUnit === "KB/s" ? "1" : "any"}
                          min={schedUnit === "KB/s" ? "1" : "0.01"}
                          max={schedUnit === "KB/s" ? "1000000" : "1000"}
                          value={schedDown}
                          onChange={(e) => setSchedDown(e.target.value)}
                          required
                        />
                      </div>
                      <div className="cc-input-col">
                        <label className="field-sublabel" htmlFor={`sched-up-${d.mac}`}>
                          Upload ({schedUnit})
                        </label>
                        <input
                          id={`sched-up-${d.mac}`}
                          className="input"
                          type="number"
                          step={schedUnit === "KB/s" ? "1" : "any"}
                          min={schedUnit === "KB/s" ? "1" : "0.01"}
                          max={schedUnit === "KB/s" ? "1000000" : "1000"}
                          value={schedUp}
                          onChange={(e) => setSchedUp(e.target.value)}
                          required
                        />
                      </div>
                      <div className="cc-unit-col">
                        <span className="field-sublabel">Unit</span>
                        <div className="segmented-control mini" role="group" aria-label="Quiet hours speed unit">
                          {(["KB/s", "Mbps"] as const).map((nextUnit) => (
                            <button
                              key={nextUnit}
                              type="button"
                              className="seg-btn"
                              aria-pressed={schedUnit === nextUnit}
                              onClick={() => {
                                const conv = convertDraftUnit(schedUnit, nextUnit, schedDown, schedUp);
                                setSchedDown(conv.down);
                                setSchedUp(conv.up);
                                setSchedUnit(nextUnit);
                              }}
                            >
                              {nextUnit}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="cc-submit-row">
                  <button
                    type="submit"
                    className="btn primary cc-submit-btn"
                    disabled={isBusy || (schedKind === "limit" && !dashboard.capabilities.rateLimit)}
                  >
                    Save quiet hours ({schedStart}–{schedEnd})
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
                </div>
              </form>
            )}

            {activeTab === "device" && (
              <div className="cc-form-stack">
                <form className="inline-form" onSubmit={(e) => void handleRenameSubmit(e, d.mac)}>
                  <label className="field-label" htmlFor={`name-${d.mac}`} style={{ width: "100%" }}>
                    Device name
                  </label>
                  <input
                    id={`name-${d.mac}`}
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
                        if (await onAcknowledge(d.mac)) setExpanded(null);
                      }}
                    >
                      Trust device
                    </button>
                  )}
                </form>

                {!d.isHost ? (
                  <div className="batch-bar-row" style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                    <div>
                      <div className="field-label">
                        <Shield size={13} aria-hidden="true" style={{ marginRight: 5, verticalAlign: "-2px" }} />
                        Admin protection
                      </div>
                      <div className="section-note">
                        {d.isAdmin
                          ? "Protected from limits, blocks, modes, and batch edits."
                          : "Exempt this device from limits, blocks, modes, and batch edits."}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn ${d.isAdmin ? "danger" : ""}`}
                      disabled={isBusy}
                      onClick={async () => {
                        if (await onSetAdmin(d.mac, !d.isAdmin)) setExpanded(null);
                      }}
                    >
                      {d.isAdmin ? "Remove admin" : "Make admin"}
                    </button>
                  </div>
                ) : (
                  <div className="section-note" style={{ paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                    This Mac is always protected as the host admin device.
                  </div>
                )}
              </div>
            )}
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
              {newDevices.length} new {newDevices.length === 1 ? "device" : "devices"}
            </strong>{" "}
            connected ({newDevices.map((d) => d.name).join(", ")}).
          </span>
        </div>
      )}

      <section className="cc-module" aria-label="Network mode">
        <div className="cc-module-head">
          <h2>Mode</h2>
          <span className="section-note">
            {dashboard.slots.rateLimitUsed}/{dashboard.slots.rateLimitMax} speed slots
          </span>
        </div>
        <div className="segmented-control compact" role="group" aria-label="One-tap Wi-Fi mode">
          {(
            [
              ["normal", "Normal"],
              ["work", "Work · 100 KB/s"],
              ["gaming", "Gaming · 50 KB/s"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="seg-btn"
              aria-pressed={dashboard.mode === id}
              disabled={busyGlobal || !dashboard.routerReachable}
              onClick={() => void onSetMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="section-note" style={{ margin: "8px 0 0" }}>
          {MODE_DESCRIPTIONS[dashboard.mode]}
        </p>
      </section>

      <div className="filter-toolbar">
        <div className="filter-top">
          <div className="search-wrap">
            <Search size={14} className="search-icon" aria-hidden="true" />
            <input
              type="search"
              aria-label="Filter devices by name, IP, or MAC"
              className="input search-input"
              placeholder="Search devices…"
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
              <CheckSquare size={14} aria-hidden="true" />
            ) : (
              <Square size={14} aria-hidden="true" />
            )}
            <span>{selectMode ? "Done" : "Select"}</span>
          </button>
        </div>

        <div className="chip-row" role="group" aria-label="Filter devices by status">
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
              className="chip-btn"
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
            <span className="field-label">{selectedMacs.length} selected</span>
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
                    setBatchControlsOpen(false);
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
                className={`btn ${batchControlsOpen ? "active" : ""}`}
                disabled={busyGlobal}
                onClick={() => setBatchControlsOpen((v) => !v)}
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>Speed &amp; timer</span>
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
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>Unblock</span>
                </button>
              )}
              <button
                type="button"
                className="btn danger"
                disabled={busyGlobal}
                onClick={async () => {
                  if (await onBatchBlock(selectedMacs)) exitSelectMode();
                }}
              >
                <ShieldBan size={14} aria-hidden="true" />
                <span>Block ({selectedMacs.length})</span>
              </button>
            </div>
          )}

          {batchControlsOpen && selectedMacs.length > 0 && (
            <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
              <SpeedDurationControl
                rateLimitSupported={dashboard.capabilities.rateLimit}
                busy={busyGlobal}
                targetLabel={`${selectedMacs.length} ${selectedMacs.length === 1 ? "device" : "devices"}`}
                onApply={handleBatchSpeedDuration}
              />
            </div>
          )}
        </div>
      )}

      <div className="section-head">
        <h2>Connected ({filteredOnline.length})</h2>
        <span className="section-note">Syncs every 20s</span>
      </div>

      {filteredOnline.length === 0 ? (
        <div className="cc-module">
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
            <h2>Offline ({filteredOffline.length})</h2>
            <span className="section-note">Saved locally</span>
          </div>
          <div className="device-list">{filteredOffline.map(renderDeviceRow)}</div>
        </>
      )}
    </>
  );
}
