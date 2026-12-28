import { useId, useState, type FormEvent } from "react";
import { Clock, Gauge, ShieldBan } from "lucide-react";

export type SpeedUnit = "KB/s" | "Mbps";

export const SPEED_STOPS_KBPS = [10, 25, 50, 100, 125, 250, 375, 500, 625, 1250, 2500] as const;

export const SPEED_PRESETS = [
  { label: "50 KB/s", downKBps: 50, upKBps: 25 },
  { label: "100 KB/s", downKBps: 100, upKBps: 50 },
  { label: "250 KB/s", downKBps: 250, upKBps: 100 },
  { label: "1 Mbps", downKBps: 125, upKBps: 63 },
  { label: "3 Mbps", downKBps: 375, upKBps: 125 },
  { label: "5 Mbps", downKBps: 625, upKBps: 250 },
] as const;

const DURATION_PRESETS: Array<{ label: string; minutes: number | null }> = [
  { label: "Until removed", minutes: null },
  { label: "15m", minutes: 15 },
  { label: "30m", minutes: 30 },
  { label: "1h", minutes: 60 },
  { label: "2h", minutes: 120 },
  { label: "4h", minutes: 240 },
];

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

export function formatDurationLabel(minutes: number | null): string {
  if (minutes === null) return "until removed";
  if (minutes < 60) return `for ${minutes}m`;
  if (minutes % 60 === 0) return `for ${minutes / 60}h`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `for ${h}h ${m}m`;
}

export function describeSpeedFeel(downKBps: number): string {
  if (downKBps <= 30) return "Crawl";
  if (downKBps <= 110) return "Messaging";
  if (downKBps <= 300) return "Light browsing";
  if (downKBps <= 625) return "SD streaming";
  if (downKBps <= 1500) return "HD video";
  return "Fast";
}

export function convertDraftUnit(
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

function closestStopIndex(kbps: number): number {
  let bestIdx = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < SPEED_STOPS_KBPS.length; i++) {
    const stop = SPEED_STOPS_KBPS[i] ?? 100;
    const diff = Math.abs(stop - kbps);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export interface SpeedDurationSubmit {
  action: "limit" | "block";
  downloadKBps: number;
  uploadKBps: number;
  durationMinutes: number | null;
}

interface Props {
  initialAction?: "limit" | "block";
  initialDownKBps?: number;
  initialUpKBps?: number;
  initialDurationMinutes?: number | null;
  allowPause?: boolean;
  rateLimitSupported: boolean;
  busy: boolean;
  targetLabel?: string;
  hasActiveLimit?: boolean;
  hasActiveTimer?: boolean;
  onApply: (payload: SpeedDurationSubmit) => Promise<void>;
  onClearLimit?: () => Promise<void>;
  onCancelTimer?: () => Promise<void>;
}

export function SpeedDurationControl({
  initialAction,
  initialDownKBps = 100,
  initialUpKBps = 50,
  initialDurationMinutes = null,
  allowPause = true,
  rateLimitSupported,
  busy,
  targetLabel,
  hasActiveLimit = false,
  hasActiveTimer = false,
  onApply,
  onClearLimit,
  onCancelTimer,
}: Props) {
  const uid = useId();
  const initialUseMbps = isNeatMbps(initialDownKBps, initialUpKBps);
  const [action, setAction] = useState<"limit" | "block">(
    initialAction === "block" || !rateLimitSupported ? "block" : "limit",
  );
  const [unit, setUnit] = useState<SpeedUnit>(initialUseMbps ? "Mbps" : "KB/s");
  const [downDraft, setDownDraft] = useState(
    initialUseMbps ? String(Math.round((initialDownKBps / 125) * 100) / 100) : String(initialDownKBps),
  );
  const [upDraft, setUpDraft] = useState(
    initialUseMbps ? String(Math.round((initialUpKBps / 125) * 100) / 100) : String(initialUpKBps),
  );

  const matchesDurationPreset = DURATION_PRESETS.some((p) => p.minutes === initialDurationMinutes);
  const [customDurationMode, setCustomDurationMode] = useState(
    initialDurationMinutes !== null && !matchesDurationPreset,
  );
  const [selectedPresetMinutes, setSelectedPresetMinutes] = useState<number | null>(
    matchesDurationPreset ? initialDurationMinutes : null,
  );
  const [customAmount, setCustomAmount] = useState(
    initialDurationMinutes && !matchesDurationPreset
      ? initialDurationMinutes % 60 === 0
        ? String(initialDurationMinutes / 60)
        : String(initialDurationMinutes)
      : "45",
  );
  const [customUnit, setCustomUnit] = useState<"min" | "hr">(
    initialDurationMinutes && !matchesDurationPreset && initialDurationMinutes % 60 === 0 ? "hr" : "min",
  );

  const parsedDown = Number(downDraft);
  const parsedUp = Number(upDraft);
  const rawDownKBps =
    Number.isFinite(parsedDown) && parsedDown > 0
      ? unit === "KB/s"
        ? Math.round(parsedDown)
        : Math.max(1, Math.round(parsedDown * 125))
      : 0;
  const rawUpKBps =
    Number.isFinite(parsedUp) && parsedUp > 0
      ? unit === "KB/s"
        ? Math.round(parsedUp)
        : Math.max(1, Math.round(parsedUp * 125))
      : 0;

  const speedInvalid =
    action === "limit" &&
    (!Number.isFinite(parsedDown) ||
      !Number.isFinite(parsedUp) ||
      parsedDown <= 0 ||
      parsedUp <= 0 ||
      rawDownKBps < 1 ||
      rawDownKBps > 1_000_000 ||
      rawUpKBps < 1 ||
      rawUpKBps > 1_000_000);

  const downKBps = rawDownKBps > 0 ? Math.min(1_000_000, rawDownKBps) : 100;
  const upKBps = rawUpKBps > 0 ? Math.min(1_000_000, rawUpKBps) : 50;

  const customAmountNum = Number(customAmount);
  const resolvedDurationMinutes: number | null = customDurationMode
    ? Number.isFinite(customAmountNum) && customAmountNum > 0
      ? Math.round(customAmountNum * (customUnit === "hr" ? 60 : 1))
      : null
    : selectedPresetMinutes;

  const customDurationInvalid =
    customDurationMode &&
    (!Number.isFinite(customAmountNum) ||
      customAmountNum <= 0 ||
      resolvedDurationMinutes === null ||
      resolvedDurationMinutes < 1 ||
      resolvedDurationMinutes > 1440);

  const sliderIndex = closestStopIndex(downKBps);
  const sliderPct = (sliderIndex / (SPEED_STOPS_KBPS.length - 1)) * 100;

  const applyStopKBps = (nextDownKBps: number, nextUpKBps?: number) => {
    const computedUp = nextUpKBps ?? Math.max(1, Math.round(nextDownKBps / 2));
    if (unit === "Mbps") {
      setDownDraft(String(Math.round((nextDownKBps / 125) * 100) / 100));
      setUpDraft(String(Math.round((computedUp / 125) * 100) / 100));
    } else {
      setDownDraft(String(nextDownKBps));
      setUpDraft(String(computedUp));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (speedInvalid || customDurationInvalid) return;
    if (action === "limit" && !rateLimitSupported) return;
    await onApply({
      action,
      downloadKBps: downKBps,
      uploadKBps: upKBps,
      durationMinutes: resolvedDurationMinutes,
    });
  };

  const primaryActionLabel = customDurationInvalid
    ? "Enter a valid duration"
    : speedInvalid
      ? "Enter a valid speed"
      : action === "block"
        ? `${targetLabel ? `Pause ${targetLabel}` : "Pause Wi-Fi"} · ${formatDurationLabel(resolvedDurationMinutes)}`
        : `${targetLabel ? `Cap ${targetLabel}` : "Set"} ${formatSpeedPair(downKBps, upKBps)} · ${formatDurationLabel(resolvedDurationMinutes)}`;

  return (
    <form className="cc-form-stack" onSubmit={(e) => void handleSubmit(e)}>
      {allowPause && (
        <div className="segmented-control compact" role="group" aria-label="Control action">
          <button
            type="button"
            className="seg-btn"
            aria-pressed={action === "limit"}
            disabled={!rateLimitSupported}
            onClick={() => setAction("limit")}
          >
            <Gauge size={14} aria-hidden="true" />
            <span>Speed limit</span>
          </button>
          <button
            type="button"
            className="seg-btn"
            aria-pressed={action === "block"}
            onClick={() => setAction("block")}
          >
            <ShieldBan size={14} aria-hidden="true" />
            <span>Pause Wi-Fi</span>
          </button>
        </div>
      )}

      {action === "limit" && (
        <div className="cc-field-group">
          <div className="cc-field-head">
            <label className="field-label" htmlFor={`${uid}-slider`}>
              How fast
            </label>
            <span className="cc-readout">
              <strong>{formatSpeedPair(downKBps, upKBps)}</strong>
              <span className="cc-readout-note">{describeSpeedFeel(downKBps)}</span>
            </span>
          </div>

          <div className="cc-slider-wrap">
            <input
              id={`${uid}-slider`}
              type="range"
              className="cc-slider"
              min={0}
              max={SPEED_STOPS_KBPS.length - 1}
              step={1}
              value={sliderIndex}
              disabled={busy || !rateLimitSupported}
              style={{ "--slider-pct": `${sliderPct}%` } as React.CSSProperties}
              aria-valuetext={`${formatSpeedPair(downKBps, upKBps)} (${describeSpeedFeel(downKBps)})`}
              onChange={(e) => {
                const idx = Number(e.target.value);
                const stop = SPEED_STOPS_KBPS[idx] ?? 100;
                applyStopKBps(stop);
              }}
            />
            <div className="cc-slider-scale" aria-hidden="true">
              <span>10 KB/s</span>
              <span>100 KB/s</span>
              <span>1 Mbps</span>
              <span>5 Mbps</span>
              <span>20 Mbps</span>
            </div>
          </div>

          <div className="chip-row">
            {SPEED_PRESETS.map((p) => {
              const active = downKBps === p.downKBps && upKBps === p.upKBps;
              return (
                <button
                  key={p.label}
                  type="button"
                  className="chip-btn"
                  aria-pressed={active}
                  disabled={busy || !rateLimitSupported}
                  onClick={() => {
                    if (isNeatMbps(p.downKBps, p.upKBps)) {
                      setUnit("Mbps");
                      setDownDraft(String(Math.round((p.downKBps / 125) * 100) / 100));
                      setUpDraft(String(Math.round((p.upKBps / 125) * 100) / 100));
                    } else {
                      setUnit("KB/s");
                      setDownDraft(String(p.downKBps));
                      setUpDraft(String(p.upKBps));
                    }
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="cc-speed-inputs">
            <div className="cc-input-col">
              <label className="field-sublabel" htmlFor={`${uid}-down`}>
                Download ({unit})
              </label>
              <input
                id={`${uid}-down`}
                className="input"
                type="number"
                step={unit === "KB/s" ? "1" : "any"}
                min={unit === "KB/s" ? "1" : "0.01"}
                max={unit === "KB/s" ? "1000000" : "1000"}
                value={downDraft}
                disabled={busy || !rateLimitSupported}
                onChange={(e) => setDownDraft(e.target.value)}
                required
              />
            </div>
            <div className="cc-input-col">
              <label className="field-sublabel" htmlFor={`${uid}-up`}>
                Upload ({unit})
              </label>
              <input
                id={`${uid}-up`}
                className="input"
                type="number"
                step={unit === "KB/s" ? "1" : "any"}
                min={unit === "KB/s" ? "1" : "0.01"}
                max={unit === "KB/s" ? "1000000" : "1000"}
                value={upDraft}
                disabled={busy || !rateLimitSupported}
                onChange={(e) => setUpDraft(e.target.value)}
                required
              />
            </div>
            <div className="cc-unit-col">
              <span className="field-sublabel">Unit</span>
              <div className="segmented-control mini" role="group" aria-label="Speed unit">
                {(["KB/s", "Mbps"] as const).map((nextUnit) => (
                  <button
                    key={nextUnit}
                    type="button"
                    className="seg-btn"
                    aria-pressed={unit === nextUnit}
                    onClick={() => {
                      const converted = convertDraftUnit(unit, nextUnit, downDraft, upDraft);
                      setDownDraft(converted.down);
                      setUpDraft(converted.up);
                      setUnit(nextUnit);
                    }}
                  >
                    {nextUnit}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {speedInvalid && (
            <span className="field-error">Enter speeds between 1 KB/s and 1,000,000 KB/s (8,000 Mbps).</span>
          )}
        </div>
      )}

      <div className="cc-field-group">
        <div className="cc-field-head">
          <span className="field-label">
            <Clock size={13} aria-hidden="true" style={{ marginRight: 5, verticalAlign: "-2px" }} />
            How long
          </span>
          <span className="cc-readout-note">
            {resolvedDurationMinutes === null
              ? "Stays active until you change it"
              : "Auto-restores when timer ends"}
          </span>
        </div>

        <div className="chip-row" role="group" aria-label="Limit duration">
          {DURATION_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="chip-btn"
              aria-pressed={!customDurationMode && selectedPresetMinutes === p.minutes}
              disabled={busy}
              onClick={() => {
                setCustomDurationMode(false);
                setSelectedPresetMinutes(p.minutes);
              }}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            className="chip-btn"
            aria-pressed={customDurationMode}
            disabled={busy}
            onClick={() => setCustomDurationMode(true)}
          >
            Custom
          </button>
        </div>

        {customDurationMode && (
          <div className="cc-custom-duration">
            <label className="field-sublabel" htmlFor={`${uid}-dur`}>
              Duration
            </label>
            <div className="inline-form">
              <input
                id={`${uid}-dur`}
                className="input input-sm"
                type="number"
                min={1}
                max={customUnit === "hr" ? 24 : 1440}
                step={1}
                value={customAmount}
                disabled={busy}
                onChange={(e) => setCustomAmount(e.target.value)}
                required
              />
              <div className="segmented-control mini" role="group" aria-label="Duration unit">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={customUnit === "min"}
                  onClick={() => setCustomUnit("min")}
                >
                  min
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={customUnit === "hr"}
                  onClick={() => {
                    if (customUnit === "min" && Number(customAmount) > 24) {
                      setCustomAmount(String(Math.max(1, Math.min(24, Math.round(Number(customAmount) / 60)))));
                    }
                    setCustomUnit("hr");
                  }}
                >
                  hrs
                </button>
              </div>
              <span className="section-note">Up to 24 hours</span>
            </div>
            {customDurationInvalid && (
              <span className="field-error">Enter between 1 minute and 24 hours.</span>
            )}
          </div>
        )}
      </div>

      <div className="cc-submit-row">
        <button
          type="submit"
          className={`btn ${action === "block" ? "danger-solid" : "primary"} cc-submit-btn`}
          disabled={busy || speedInvalid || customDurationInvalid || (action === "limit" && !rateLimitSupported)}
        >
          {primaryActionLabel}
        </button>

        {hasActiveLimit && onClearLimit && (
          <button type="button" className="btn" disabled={busy} onClick={() => void onClearLimit()}>
            Unlimited
          </button>
        )}

        {hasActiveTimer && onCancelTimer && (
          <button type="button" className="btn" disabled={busy} onClick={() => void onCancelTimer()}>
            Cancel timer
          </button>
        )}
      </div>
    </form>
  );
}
