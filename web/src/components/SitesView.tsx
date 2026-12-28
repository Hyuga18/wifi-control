import { useEffect, useState, type FormEvent } from "react";
import { Globe, Plus, ShieldBan, Trash2 } from "lucide-react";
import type { BlockedSitesView } from "../api";

const QUICK_SITES = ["tiktok.com", "facebook.com", "youtube.com", "instagram.com", "roblox.com"];

interface Props {
  data: BlockedSitesView | null;
  loading: boolean;
  busy: boolean;
  onAdd: (domain: string) => Promise<boolean>;
  onBatchAdd: (rawInput: string) => Promise<boolean>;
  onRemove: (id: string) => Promise<void>;
  onBatchRemove: (ids: string[]) => Promise<boolean>;
  onToggleApp: (appId: string, blocked: boolean, label: string) => Promise<void>;
}

export function SitesView({
  data,
  loading,
  busy,
  onAdd,
  onBatchAdd,
  onRemove,
  onBatchRemove,
  onToggleApp,
}: Props) {
  const [input, setInput] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const sites = data?.sites ?? [];
  const apps = data?.apps ?? [];
  const provider = data?.provider ?? null;
  const maxSlots = data?.maxSlots ?? null;
  const existingSet = new Set(sites.map((s) => s.domain.toLowerCase()));
  const atLimit = maxSlots !== null && sites.length >= maxSlots;

  useEffect(() => {
    const valid = new Set(sites.map((s) => s.id));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [sites]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = input.trim();
    if (!cleaned) return;
    const isMulti = /[\s,;]+/.test(cleaned);
    const ok = isMulti ? await onBatchAdd(cleaned) : await onAdd(cleaned);
    if (ok) {
      setInput("");
    }
  };

  const toggleSiteSelection = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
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

        <form style={{ marginTop: 12 }} onSubmit={(e) => void handleSubmit(e)}>
          <textarea
            aria-label="Website domains to block (one or multiple)"
            className="textarea"
            rows={2}
            maxLength={2000}
            placeholder="tiktok.com, facebook.com (paste one or many domains separated by comma or newline)"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy || atLimit}
            required
          />
          <div className="inline-form" style={{ marginTop: 8, justifyContent: "space-between" }}>
            <div className="preset-row">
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
            <button type="submit" className="btn primary" disabled={busy || atLimit}>
              <Plus size={15} aria-hidden="true" />
              <span>Block {/[,\s;]+/.test(input.trim()) ? "sites" : "site"}</span>
            </button>
          </div>
        </form>
      </div>

      <div className="section-head">
        <h2>Active website blocks ({sites.length})</h2>
        {sites.length > 0 && (
          <div className="row-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                setSelectedIds(
                  selectedIds.length === sites.length ? [] : sites.map((s) => s.id),
                )
              }
            >
              {selectedIds.length === sites.length ? "Clear selection" : "Select all"}
            </button>
            {selectedIds.length > 0 && (
              <button
                type="button"
                className="btn danger"
                disabled={busy}
                onClick={async () => {
                  if (await onBatchRemove(selectedIds)) {
                    setSelectedIds([]);
                  }
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Remove ({selectedIds.length})</span>
              </button>
            )}
          </div>
        )}
      </div>

      {sites.length === 0 ? (
        <div className="surface-block">
          <span className="section-note">No custom websites are blocked right now.</span>
        </div>
      ) : (
        <div className="device-list">
          {sites.map((site) => (
            <div className="device-item" key={`${site.id}-${site.domain}`}>
              <div className="device-row">
                <div className="device-row-select">
                  <input
                    type="checkbox"
                    className="row-check"
                    checked={selectedIds.includes(site.id)}
                    aria-label={`Select ${site.domain}`}
                    onChange={() => toggleSiteSelection(site.id)}
                  />
                  <div className="device-info">
                    <div className="device-name-line">
                      <Globe size={15} aria-hidden="true" />
                      <span className="device-name mono">{site.domain}</span>
                    </div>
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
