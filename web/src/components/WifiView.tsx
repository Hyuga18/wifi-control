import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import QRCode from "qrcode";
import type { WifiSettingsView } from "../api";

function escapeWifiQr(value: string): string {
  return value.replace(/([\\;,:"])/g, "\\$1");
}

function qrAuthType(authMode: string): string {
  const upper = authMode.toUpperCase();
  if (upper === "OPEN" || upper === "NONE") return "nopass";
  if (upper.includes("WEP") || upper === "SHARED") return "WEP";
  return "WPA";
}

interface Props {
  wifi: WifiSettingsView | null;
  loading: boolean;
  busy: boolean;
  onUpdatePassword: (newPassword: string) => Promise<void>;
}

export function WifiView({ wifi, loading, busy, onUpdatePassword }: Props) {
  const [draft, setDraft] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const lastServerPasswordRef = useRef<string | null>(null);

  useEffect(() => {
    if (wifi && wifi.password !== lastServerPasswordRef.current) {
      lastServerPasswordRef.current = wifi.password;
      setDraft(wifi.password);
    }
  }, [wifi]);

  useEffect(() => {
    if (!wifi?.ssid) {
      setQrDataUrl("");
      return;
    }
    const auth = qrAuthType(wifi.authMode);
    const hidden = wifi.broadcastSsid ? "" : "H:true;";
    const payload = `WIFI:T:${auth};S:${escapeWifiQr(wifi.ssid)};P:${escapeWifiQr(wifi.password)};${hidden};`;
    let cancelled = false;
    QRCode.toDataURL(payload, { margin: 1, width: 224 })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [wifi?.ssid, wifi?.password, wifi?.authMode, wifi?.broadcastSsid]);

  if (loading && !wifi) {
    return (
      <div className="device-list">
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    );
  }

  if (!wifi) {
    return (
      <div className="surface-block">
        <span className="section-note">Connect to the router to view and update Wi-Fi settings.</span>
      </div>
    );
  }

  const unchanged = draft === wifi.password;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (unchanged || draft.length < 8 || draft.length > 63) return;
    setConfirming(true);
  };

  const handleConfirmSave = async () => {
    setConfirming(false);
    await onUpdatePassword(draft);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(wifi.password);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures on restricted contexts
    }
  };

  return (
    <div className="surface-block">
      <div className="section-head" style={{ marginTop: 0 }}>
        <h2>{wifi.ssid || "Home Wi-Fi"}</h2>
        <span className="section-note">
          {wifi.authMode} · Max {wifi.maxStations} devices
        </span>
      </div>

      <div style={{ marginTop: 14 }}>
        <label className="field-label" htmlFor="wifi-password-input">
          Wi-Fi password (8–63 characters)
        </label>
        <form className="inline-form" onSubmit={handleSubmit}>
          <input
            id="wifi-password-input"
            className="input input-grow"
            type={showPass ? "text" : "password"}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setConfirming(false);
            }}
            minLength={8}
            maxLength={63}
            disabled={busy}
            required
          />
          <button
            type="button"
            className="btn"
            aria-label={showPass ? "Hide Wi-Fi password" : "Show Wi-Fi password"}
            onClick={() => setShowPass((v) => !v)}
          >
            {showPass ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
            <span>{showPass ? "Hide" : "Show"}</span>
          </button>
          <button type="button" className="btn" onClick={() => void handleCopy()}>
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button type="submit" className="btn primary" disabled={busy || unchanged}>
            Update password
          </button>
        </form>

        {confirming ? (
          <div className="confirm-strip" role="alert">
            <span>
              <strong>Disconnect warning:</strong> Saving drops every device on {wifi.ssid}{" "}
              (including this Mac if on Wi-Fi) until it reconnects with the new password.
            </span>
            <div className="row-actions">
              <button type="button" className="btn" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void handleConfirmSave()}
              >
                Confirm & update
              </button>
            </div>
          </div>
        ) : (
          <p className="section-note" style={{ margin: "10px 0 0" }}>
            Changing the password disconnects all Wi-Fi devices until they rejoin.
          </p>
        )}
      </div>

      {qrDataUrl && (
        <div className="qr-box">
          <div className="qr-frame">
            <img src={qrDataUrl} alt={`QR code to join ${wifi.ssid}`} width={96} height={96} />
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: "0.9375rem" }}>Scan to join {wifi.ssid}</div>
            <div className="section-note">
              Generated locally in your browser — never leaves your home network.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
