import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Lock, Moon, RefreshCw, Sun, Unlock, WifiOff } from "lucide-react";
import {
  api,
  setUnauthorizedHandler,
  type BlockedSitesView,
  type DashboardView,
  type WifiSettingsView,
} from "./api";
import { DevicesView } from "./components/DevicesView";
import { formatDurationLabel, formatSpeedPair } from "./components/SpeedDurationControl";
import { SitesView } from "./components/SitesView";
import { StatusView } from "./components/StatusView";
import { WifiView } from "./components/WifiView";

type TabId = "devices" | "sites" | "wifi" | "status";

function getInitialTheme(): "light" | "dark" {
  const saved = localStorage.getItem("wc_theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">(getInitialTheme);
  const [tab, setTab] = useState<TabId>("devices");

  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pinRequired, setPinRequired] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<DashboardView | null>(null);
  const [sitesData, setSitesData] = useState<BlockedSitesView | null>(null);
  const [wifiData, setWifiData] = useState<WifiSettingsView | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyMac, setBusyMac] = useState<string | null>(null);
  const [busyGlobal, setBusyGlobal] = useState(false);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("wc_theme", theme);
  }, [theme]);

  const showToast = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(id);
  }, [toast]);

  const refreshDashboard = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const data = await api.getDashboard();
      setDashboard(data);
    } catch (err) {
      if (!quiet) showToast(err instanceof Error ? err.message : "Refresh failed", true);
    } finally {
      if (!quiet) setRefreshing(false);
    }
  }, [showToast]);

  const refreshSites = useCallback(async () => {
    try {
      const data = await api.getBlockedSites();
      setSitesData(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load blocked sites", true);
    }
  }, [showToast]);

  const refreshWifi = useCallback(async () => {
    try {
      const data = await api.getWifi();
      setWifiData(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load Wi-Fi settings", true);
    }
  }, [showToast]);

  const checkAuth = useCallback(async () => {
    setAuthError(null);
    try {
      const res = await api.authStatus();
      setPinRequired(res.pinRequired);
      setAuthorized(res.authorized);
    } catch (err) {
      setAuthorized(false);
      setAuthError(err instanceof Error ? err.message : "Cannot reach local Wi-Fi daemon");
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthorized(false);
      setPinRequired(true);
      setDashboard(null);
      setSitesData(null);
      setWifiData(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!authorized) return;
    void refreshDashboard();
    void refreshWifi();
  }, [authorized, refreshDashboard, refreshWifi]);

  useEffect(() => {
    if (!authorized) return;
    if (tab === "sites") void refreshSites();
    if (tab === "wifi") void refreshWifi();
  }, [authorized, tab, refreshSites, refreshWifi]);

  // Poll every 15s while visible; pause automatically when tab is hidden.
  useEffect(() => {
    if (!authorized) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshDashboard(true);
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [authorized, refreshDashboard]);

  const handlePinLogin = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);
    try {
      await api.login(pinInput);
      setPinInput("");
      setAuthorized(true);
    } catch (err) {
      setPinError(err instanceof Error ? err.message : "Invalid PIN");
    }
  };

  const runDeviceAction = async (
    mac: string,
    action: () => Promise<unknown>,
    okMsg: string,
  ): Promise<boolean> => {
    setBusyMac(mac);
    try {
      const res = (await action()) as { overflowMacs?: string[] } | undefined;
      if (res?.overflowMacs && res.overflowMacs.length > 0) {
        showToast("Saved, but all 10 router speed-limit slots are full", true);
      } else {
        showToast(okMsg);
      }
      await refreshDashboard(true);
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Action failed", true);
      return false;
    } finally {
      setBusyMac(null);
    }
  };

  const handleToggleLock = async () => {
    if (!dashboard) return;
    const next = !dashboard.wifiLocked;
    setBusyGlobal(true);
    try {
      await api.setWifiLock(next);
      showToast(next ? "Wi-Fi locked — new devices blocked" : "Wi-Fi unlocked");
      await refreshDashboard(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to toggle lock", true);
    } finally {
      setBusyGlobal(false);
    }
  };

  if (!authChecked) {
    return null;
  }

  if (authError) {
    return (
      <div className="pin-gate">
        <div className="pin-card">
          <h1 className="scope-title">Wi-Fi Control</h1>
          <p className="section-note" style={{ color: "var(--danger)", marginTop: 10 }}>
            {authError}
          </p>
          <button
            type="button"
            className="btn primary"
            style={{ width: "100%", marginTop: 14 }}
            onClick={() => void checkAuth()}
          >
            Retry connection
          </button>
        </div>
      </div>
    );
  }

  if (pinRequired && !authorized) {
    return (
      <div className="pin-gate">
        <form className="pin-card" onSubmit={(e) => void handlePinLogin(e)}>
          <div className="brand-group" style={{ marginBottom: 16 }}>
            <div className="app-icon-tile" aria-hidden="true">
              <img src="/icon-192.png" alt="" />
            </div>
            <div>
              <h1 className="scope-title">Wi-Fi Control</h1>
              <div className="scope-meta">Enter your local PIN</div>
            </div>
          </div>
          <label className="field-label" htmlFor="app-pin-input">
            PIN
          </label>
          <input
            id="app-pin-input"
            className="input"
            style={{ width: "100%" }}
            type="password"
            inputMode="numeric"
            autoFocus
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            required
          />
          {pinError && (
            <p className="section-note" style={{ color: "var(--danger)", margin: "8px 0 0" }}>
              {pinError}
            </p>
          )}
          <button type="submit" className="btn primary" style={{ width: "100%", marginTop: 14 }}>
            Unlock
          </button>
        </form>
      </div>
    );
  }

  const onlineCount = dashboard?.online.length ?? 0;
  const newCount = dashboard?.newDeviceCount ?? 0;
  const reachable = dashboard?.routerReachable ?? false;

  return (
    <div className="app-shell">
      <header className="cc-header">
        <div className="cc-header-inner">
          <div className="cc-header-top">
            <div className="brand-group">
              <div className="app-icon-tile" aria-hidden="true">
                {dashboard && !reachable ? <WifiOff size={17} /> : <img src="/icon-192.png" alt="" />}
              </div>
              <div style={{ minWidth: 0 }}>
                <h1 className="scope-title">{wifiData?.ssid || "Wi-Fi Control"}</h1>
                <div className="scope-meta">
                  <span className={`live-dot ${dashboard && !reachable ? "danger" : ""}`} />
                  {dashboard ? (
                    reachable ? (
                      <>
                        {dashboard.telemetry && (
                          <span>
                            {dashboard.telemetry.networkType || "LTE"}
                            {dashboard.telemetry.band ? ` B${dashboard.telemetry.band}` : ""} ·{" "}
                            {dashboard.telemetry.signalBars}/5 ·{" "}
                            {Math.round(dashboard.telemetry.rxBytesPerSec / 1024)}↓{" "}
                            {Math.round(dashboard.telemetry.txBytesPerSec / 1024)}↑ KB/s
                          </span>
                        )}
                        <span>{onlineCount} online</span>
                      </>
                    ) : (
                      <span>Modem unreachable</span>
                    )
                  ) : (
                    <span>Connecting…</span>
                  )}
                </div>
              </div>
            </div>

            <div className="scope-actions">
              <button
                type="button"
                className="lock-toggle"
                aria-pressed={dashboard?.wifiLocked ?? false}
                disabled={busyGlobal || !reachable}
                onClick={() => void handleToggleLock()}
              >
                {dashboard?.wifiLocked ? (
                  <Lock size={13} aria-hidden="true" />
                ) : (
                  <Unlock size={13} aria-hidden="true" />
                )}
                <span>{dashboard?.wifiLocked ? "Locked" : "Lock Wi-Fi"}</span>
              </button>

              <button
                type="button"
                className="icon-btn"
                aria-label="Refresh router status"
                title="Refresh"
                disabled={refreshing}
                onClick={() => {
                  void refreshDashboard();
                  if (tab === "sites") void refreshSites();
                  if (tab === "wifi") void refreshWifi();
                }}
              >
                <RefreshCw size={14} className={refreshing ? "spin" : ""} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="icon-btn"
                aria-label="Toggle light and dark theme"
                title="Toggle theme"
                onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              >
                {theme === "dark" ? (
                  <Sun size={14} aria-hidden="true" />
                ) : (
                  <Moon size={14} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <nav className="segmented-control" role="tablist" aria-label="Wi-Fi sections">
            <button
              type="button"
              className="seg-btn"
              role="tab"
              aria-selected={tab === "devices"}
              onClick={() => setTab("devices")}
            >
              <span>Devices</span>
              <span className={`count-pill ${newCount > 0 ? "warn" : ""}`}>
                {newCount > 0 ? `${newCount} new` : onlineCount}
              </span>
            </button>
            <button
              type="button"
              className="seg-btn"
              role="tab"
              aria-selected={tab === "sites"}
              onClick={() => setTab("sites")}
            >
              <span>Sites</span>
              <span className="count-pill">{dashboard?.slots.urlFilterUsed ?? sitesData?.sites.length ?? 0}</span>
            </button>
            <button
              type="button"
              className="seg-btn"
              role="tab"
              aria-selected={tab === "wifi"}
              onClick={() => setTab("wifi")}
            >
              <span>Wi-Fi</span>
            </button>
            <button
              type="button"
              className="seg-btn"
              role="tab"
              aria-selected={tab === "status"}
              onClick={() => setTab("status")}
            >
              <span>Modem</span>
            </button>
          </nav>
        </div>
      </header>

      <main>
        {!dashboard ? (
          <div className="device-list">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
            <div className="skeleton-row" />
          </div>
        ) : !dashboard.routerReachable ? (
          <div className="panel-banner danger">
            <span>
              <strong>Cannot reach ZLT S10G:</strong> {dashboard.error ?? "Check Wi-Fi connection and .env credentials."}
            </span>
            <button type="button" className="btn" onClick={() => void refreshDashboard()}>
              Retry
            </button>
          </div>
        ) : null}

        {dashboard && tab === "devices" && (
          <DevicesView
            dashboard={dashboard}
            busyMac={busyMac}
            busyGlobal={busyGlobal}
            onUnlockWifi={handleToggleLock}
            onRename={(mac, nickname) =>
              runDeviceAction(mac, () => api.renameDevice(mac, nickname), `Saved name "${nickname}"`)
            }
            onAcknowledge={(mac) =>
              runDeviceAction(mac, () => api.acknowledgeDevice(mac), "Marked device as known")
            }
            onSetAdmin={(mac, isAdmin) =>
              runDeviceAction(
                mac,
                () => api.setDeviceAdmin(mac, isAdmin),
                isAdmin
                  ? "Marked as admin — protected from limits, blocks, and modes"
                  : "Removed admin protection",
              )
            }
            onBlock={(mac) => runDeviceAction(mac, () => api.blockDevice(mac), "Device blocked")}
            onUnblock={(mac) =>
              runDeviceAction(mac, () => api.unblockDevice(mac), "Device unblocked")
            }
            onSetSpeedKBps={(mac, downKBps, upKBps) =>
              runDeviceAction(
                mac,
                () => api.setSpeedLimit(mac, { downloadKBps: downKBps, uploadKBps: upKBps }),
                `Speed cap set to ${formatSpeedPair(downKBps, upKBps)}`,
              )
            }
            onClearSpeed={(mac) =>
              runDeviceAction(mac, () => api.clearSpeedLimit(mac), "Speed cap removed")
            }
            onSetMode={async (mode) => {
              setBusyGlobal(true);
              try {
                const res = await api.setMode(mode);
                const noun = res.affectedDevices === 1 ? "device" : "devices";
                const label =
                  res.overflowMacs.length > 0
                    ? "Mode applied, but all 10 router speed-limit slots are full"
                    : mode === "work"
                      ? `Work mode on (${res.affectedDevices} ${noun} capped to 100 KB/s)`
                      : mode === "gaming"
                        ? `Gaming mode on (${res.affectedDevices} ${noun} capped to 50 KB/s)`
                        : "Normal mode restored";
                showToast(label, res.overflowMacs.length > 0);
                await refreshDashboard(true);
                setSitesData(null);
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Failed to switch mode", true);
              } finally {
                setBusyGlobal(false);
              }
            }}
            onSetTimer={(mac, payload) =>
              runDeviceAction(
                mac,
                () => api.setDeviceTimer(mac, payload),
                payload.kind === "block"
                  ? `Paused ${formatDurationLabel(payload.durationMinutes)}`
                  : `Timed speed cap set ${formatDurationLabel(payload.durationMinutes)}`,
              )
            }
            onClearTimer={(mac) =>
              runDeviceAction(mac, () => api.clearDeviceTimer(mac), "Timer cancelled")
            }
            onSetSchedule={(mac, payload) =>
              runDeviceAction(
                mac,
                () => api.setDeviceSchedule(mac, payload),
                `Quiet hours saved (${payload.startTime}–${payload.endTime})`,
              )
            }
            onClearSchedule={(mac) =>
              runDeviceAction(mac, () => api.clearDeviceSchedule(mac), "Quiet hours removed")
            }
            onBatchBlock={async (macs, durationMinutes) => {
              setBusyGlobal(true);
              try {
                await api.batchBlockDevices(macs, durationMinutes);
                const noun = macs.length === 1 ? "device" : "devices";
                showToast(
                  durationMinutes
                    ? `Paused ${macs.length} ${noun} ${formatDurationLabel(durationMinutes)}`
                    : `Blocked ${macs.length} ${noun}`,
                );
                await refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Batch block failed", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
            onBatchUnblock={async (macs) => {
              setBusyGlobal(true);
              try {
                await api.batchUnblockDevices(macs);
                showToast(`Unblocked ${macs.length} ${macs.length === 1 ? "device" : "devices"}`);
                await refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Batch unblock failed", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
            onBatchSetSpeedKBps={async (macs, downKBps, upKBps, durationMinutes) => {
              setBusyGlobal(true);
              try {
                const res = await api.batchSetSpeedLimit(macs, {
                  downloadKBps: downKBps,
                  uploadKBps: upKBps,
                  durationMinutes,
                });
                if (res.overflowMacs.length > 0) {
                  showToast("Saved, but all 10 router speed-limit slots are full", true);
                } else {
                  const noun = macs.length === 1 ? "device" : "devices";
                  showToast(
                    `Capped ${macs.length} ${noun} to ${formatSpeedPair(downKBps, upKBps)} ${formatDurationLabel(durationMinutes ?? null)}`,
                  );
                }
                await refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Batch speed limit failed", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
            onBatchClearSpeed={async (macs) => {
              setBusyGlobal(true);
              try {
                await api.batchClearSpeedLimit(macs);
                showToast(
                  `Removed speed caps from ${macs.length} ${macs.length === 1 ? "device" : "devices"}`,
                );
                await refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Failed to clear speed caps", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
          />
        )}

        {tab === "sites" && (
          <SitesView
            data={sitesData}
            loading={!sitesData}
            busy={busyGlobal}
            onAdd={async (domain) => {
              setBusyGlobal(true);
              try {
                const updated = await api.addBlockedSite(domain);
                setSitesData(updated);
                showToast(`Blocked ${domain}`);
                void refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Failed to block website", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
            onBatchAdd={async (rawInput) => {
              setBusyGlobal(true);
              try {
                const updated = await api.batchAddBlockedSites([rawInput]);
                setSitesData(updated);
                const msg =
                  updated.added.length > 0
                    ? `Blocked ${updated.added.length} ${updated.added.length === 1 ? "site" : "sites"}${updated.skipped.length > 0 ? ` (${updated.skipped.length} already blocked)` : ""}`
                    : "All entered sites were already blocked";
                showToast(msg);
                void refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Batch block failed", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
            onRemove={async (id) => {
              setBusyGlobal(true);
              try {
                const updated = await api.removeBlockedSite(id);
                setSitesData(updated);
                showToast("Website unblocked");
                void refreshDashboard(true);
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Failed to remove site", true);
              } finally {
                setBusyGlobal(false);
              }
            }}
            onBatchRemove={async (ids) => {
              setBusyGlobal(true);
              try {
                const updated = await api.batchRemoveBlockedSites(ids);
                setSitesData(updated);
                showToast(`Unblocked ${ids.length} ${ids.length === 1 ? "site" : "sites"}`);
                void refreshDashboard(true);
                return true;
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Batch remove failed", true);
                return false;
              } finally {
                setBusyGlobal(false);
              }
            }}
            onToggleApp={async (appId, blocked, label) => {
              setBusyGlobal(true);
              try {
                const updated = await api.setBlockedApp(appId, blocked);
                setSitesData(updated);
                showToast(blocked ? `Blocked ${label}` : `Unblocked ${label}`);
                void refreshDashboard(true);
              } catch (err) {
                showToast(err instanceof Error ? err.message : `Failed to update ${label}`, true);
              } finally {
                setBusyGlobal(false);
              }
            }}
          />
        )}

        {tab === "wifi" && (
          <WifiView
            wifi={wifiData}
            loading={!wifiData}
            busy={busyGlobal}
            onUpdatePassword={async (password) => {
              setBusyGlobal(true);
              try {
                await api.updateWifiPassword(password);
                showToast("Wi-Fi password updated");
                await refreshWifi();
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Failed to update password", true);
              } finally {
                setBusyGlobal(false);
              }
            }}
          />
        )}

        {dashboard && tab === "status" && (
          <StatusView
            dashboard={dashboard}
            pinRequired={pinRequired}
            busy={busyGlobal}
            onReboot={async () => {
              setBusyGlobal(true);
              try {
                await api.rebootRouter();
                showToast("Modem rebooting — Wi-Fi will return in ~60s");
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Reboot failed", true);
              } finally {
                setBusyGlobal(false);
              }
            }}
            onLogout={async () => {
              try {
                await api.logout();
              } finally {
                setAuthorized(false);
                setDashboard(null);
                setSitesData(null);
                setWifiData(null);
              }
            }}
          />
        )}
      </main>

      {toast && (
        <div className={`toast ${toast.error ? "error" : ""}`} role="status" aria-live="polite">
          {toast.msg}
        </div>
      )}
    </div>
  );
}
