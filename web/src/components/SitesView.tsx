import { useState, type FormEvent } from "react";
import { Globe, Plus, Trash2 } from "lucide-react";
import type { BlockedSitesView } from "../api";

const QUICK_SITES = ["tiktok.com", "facebook.com", "youtube.com", "instagram.com", "roblox.com"];

interface Props {
  data: BlockedSitesView | null;
  loading: boolean;
  busy: boolean;
  onAdd: (domain: string) => Promise<boolean>;
  onRemove: (index: number) => Promise<void>;
}

export function SitesView({ data, loading, busy, onAdd, onRemove }: Props) {
  const [input, setInput] = useState("");
  const sites = data?.sites ?? [];
  const maxSlots = data?.maxSlots ?? 10;
  const existingSet = new Set(sites.map((s) => s.domain.toLowerCase()));
  const atLimit = sites.length >= maxSlots;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = input.trim();
    if (!cleaned) return;
    if (await onAdd(cleaned)) {
      setInput("");
    }
  };

  return (
    <>
      <div className="surface-block">
        <div className="section-head" style={{ marginTop: 0 }}>
          <h2>Blocked websites</h2>
          <span className="section-note">
            {sites.length}/{maxSlots} slots · Applies to whole Wi-Fi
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

        <p className="section-note" style={{ margin: "12px 0 0" }}>
          Uses the ZLT S10G URL filter across every connected device. Phones or browsers using
          Private DNS / DNS-over-HTTPS may bypass router URL blocks.
        </p>
      </div>

      <div className="section-head">
        <h2>Active blocks ({sites.length})</h2>
      </div>

      {loading && !data ? (
        <div className="device-list">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : sites.length === 0 ? (
        <div className="surface-block">
          <span className="section-note">No websites are blocked right now.</span>
        </div>
      ) : (
        <div className="device-list">
          {sites.map((site) => (
            <div className="device-item" key={`${site.index}-${site.domain}`}>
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
                    onClick={() => void onRemove(site.index)}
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
