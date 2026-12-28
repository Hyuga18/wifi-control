import { useState, type FormEvent } from "react";
import { Globe, Plus, ShieldBan, Trash2 } from "lucide-react";
import type { BlockedSitesView } from "../api";

const QUICK_SITES = ["tiktok.com", "facebook.com", "youtube.com", "instagram.com", "roblox.com"];

interface Props {
  data: BlockedSitesView | null;
  loading: boolean;
  busy: boolean;
  onAdd: (domain: string) => Promise<boolean>;
  onRemove: (id: string) => Promise<void>;
  onToggleApp: (appId: string, blocked: boolean, label: string) => Promise<void>;
}

export function SitesView({ data, loading, busy, onAdd, onRemove, onToggleApp }: Props) {
  const [input, setInput] = useState("");
  const sites = data?.sites ?? [];
  const apps = data?.apps ?? [];
  const provider = data?.provider ?? null;
  const maxSlots = data?.maxSlots ?? null;
  const existingSet = new Set(sites.map((s) => s.domain.toLowerCase()));
  const atLimit = maxSlots !== null && sites.length >= maxSlots;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = input.trim();
    if (!cleaned) return;
    if (await onAdd(cleaned)) {
      setInput("");
    }
  };

  if (loading && !data) {
    return (
      <div className="device-list">
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    );
  }

  return (
    <>
      {provider === "router" && (
        <div className="panel-banner">
          <span>
            <strong>HTTP-only router filter active.</strong> Your ZLT S10G URL filter blocks plain
            HTTP only (modern HTTPS sites and mobile apps bypass it). Add{" "}
            <span className="mono">NEXTDNS_API_KEY</span> and{" "}
            <span className="mono">NEXTDNS_PROFILE_ID</span> in <span className="mono">.env</span>{" "}
            for real HTTPS site and app blocking.
          </span>
        </div>
      )}

      {provider === "nextdns" && apps.length > 0 && (
        <div className="surface-block" style={{ marginBottom: 14 }}>
          <div className="section-head" style={{ marginTop: 0 }}>
            <h2>Block mobile apps</h2>
            <span className="section-note">
              NextDNS ({data?.profileId}) · Blocks apps &amp; HTTPS domains
            </span>
          </div>
          <div className="preset-row" style={{ marginTop: 12 }}>
            {apps.map((app) => (
              <button
                key={app.id}
                type="button"
                className={`preset-btn ${app.blocked ? "blocked-pill" : ""}`}
                aria-pressed={app.blocked}
                disabled={busy}
                onClick={() => void onToggleApp(app.id, !app.blocked, app.name)}
              >
                <ShieldBan size={13} aria-hidden="true" style={{ marginRight: 5, verticalAlign: "-2px" }} />
                {app.name}
              </button>
            ))}
          </div>
          <p className="section-note" style={{ margin: "12px 0 0" }}>
            Point devices to <span className="mono">{data?.profileId}.dns.nextdns.io</span> (Private
            DNS / DNS profile) or link your home IP in NextDNS for instant enforcement.
          </p>
        </div>
      )}

      <div className="surface-block">
        <div className="section-head" style={{ marginTop: 0 }}>
          <h2>Blocked websites</h2>
          <span className="section-note">
            {maxSlots !== null
              ? `${sites.length}/${maxSlots} slots · Router URL filter`
              : `${sites.length} blocked · NextDNS denylist`}
          </span>
        </div>

        <form className="inline-form" style={{ marginTop: 12 }} onSubmit={(e) => void handleSubmit(e)}>
          <input
            aria-label="Website domain to block"
            className="input input-grow"
            placeholder="example.com or paste any URL"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy || atLimit}
            required
          />
          <button type="submit" className="btn primary" disabled={busy || atLimit}>
            <Plus size={15} aria-hidden="true" />
            <span>Block site</span>
          </button>
        </form>

        <div className="preset-row" style={{ marginTop: 10 }}>
          {QUICK_SITES.map((domain) => (
            <button
              key={domain}
              type="button"
              className="preset-btn"
              disabled={busy || atLimit || existingSet.has(domain)}
              onClick={() => void onAdd(domain)}
            >
              + {domain}
            </button>
          ))}
        </div>
      </div>

      <div className="section-head">
        <h2>Active website blocks ({sites.length})</h2>
      </div>

      {loading && !data ? (
        <div className="device-list">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : sites.length === 0 ? (
        <div className="surface-block">
          <span className="section-note">No custom websites are blocked right now.</span>
        </div>
      ) : (
        <div className="device-list">
          {sites.map((site) => (
            <div className="device-item" key={`${site.id}-${site.domain}`}>
              <div className="device-row">
                <div className="device-info">
                  <div className="device-name-line">
                    <Globe size={15} aria-hidden="true" />
                    <span className="device-name mono">{site.domain}</span>
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn danger"
                    disabled={busy}
                    onClick={() => void onRemove(site.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
