// bb-plugin-opencode-usage — the BB frontend for OpenCode Go usage.
//
// Three surfaces share one read:
//   - the sidebar-footer disclosure (the quickest glance),
//   - a hidden detail page opened with "Open details",
//   - a settings section beside the plugin's API-key fields.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type {
  AccentColor,
  TrackedWindow,
  rpcContract,
  UsageMeter,
  UsageSnapshot,
} from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const POLL_MS = 60_000;

const WINDOWS: ReadonlyArray<{
  key: keyof UsageSnapshot["usage"];
  label: string;
}> = [
  { key: "rolling", label: "5-hour window" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
];

const TRACKED_WINDOWS: ReadonlyArray<{
  value: TrackedWindow;
  label: string;
}> = [
  { value: "tightest", label: "Tightest limit" },
  { value: "rolling", label: "5-hour window" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

const SHORT_TRACKED_LABELS: Record<TrackedWindow, string> = {
  tightest: "Tightest",
  rolling: "5h",
  weekly: "Week",
  monthly: "Month",
};

const TRACKED_SEGMENTS: ReadonlyArray<{
  value: TrackedWindow;
  label: string;
  title: string;
}> = TRACKED_WINDOWS.map(({ value, label }) => ({
  value,
  label: SHORT_TRACKED_LABELS[value],
  title: label,
}));

function trackedLimitLabel(tracked: TrackedWindow): string {
  switch (tracked) {
    case "rolling":
      return "the 5-hour limit";
    case "weekly":
      return "the weekly limit";
    case "monthly":
      return "the monthly limit";
    default:
      return "the tightest limit";
  }
}

function trackedMeter(snapshot: UsageSnapshot): {
  meter: UsageMeter;
  label: string;
} {
  const tracked = snapshot.preferences.trackedWindow;
  if (tracked !== "tightest") {
    return {
      meter: snapshot.usage[tracked],
      label:
        TRACKED_WINDOWS.find(({ value }) => value === tracked)?.label ?? tracked,
    };
  }
  let best = WINDOWS[0];
  for (const window of WINDOWS) {
    if (
      usedPercent(snapshot.usage[window.key]) >
      usedPercent(snapshot.usage[best.key])
    ) {
      best = window;
    }
  }
  return { meter: snapshot.usage[best.key], label: "Tightest limit" };
}

const ACCENT_COLORS: ReadonlyArray<{
  value: AccentColor;
  label: string;
  short: string;
  css: string;
}> = [
  {
    value: "primary",
    label: "Theme primary",
    short: "Primary",
    css: "var(--primary)",
  },
  {
    value: "foreground",
    label: "White in dark, black in light",
    short: "Foreground",
    css: "var(--foreground)",
  },
  { value: "blue", label: "Blue", short: "Blue", css: "var(--ansi-4)" },
  { value: "green", label: "Green", short: "Green", css: "var(--success)" },
  { value: "amber", label: "Amber", short: "Amber", css: "var(--warning)" },
  { value: "red", label: "Red", short: "Red", css: "var(--destructive)" },
  { value: "violet", label: "Violet", short: "Violet", css: "var(--ansi-5)" },
  { value: "cyan", label: "Cyan", short: "Cyan", css: "var(--ansi-6)" },
];

function accentCss(color: AccentColor): string {
  return (
    ACCENT_COLORS.find(({ value }) => value === color)?.css ??
    "var(--primary)"
  );
}

function accentStyle(accent: string | undefined): CSSProperties | undefined {
  if (accent === undefined) return undefined;
  return {
    "--oc-accent": accent,
    "--oc-accent-soft": `color-mix(in oklab, ${accent} 12%, transparent)`,
    "--ring": accent,
  } as CSSProperties;
}

type Tone = "good" | "warn" | "bad";

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function isLimited(meter: UsageMeter): boolean {
  return meter.status !== "ok" || meter.percent >= 100;
}

function toneOf(meter: UsageMeter): Tone {
  if (isLimited(meter)) return "bad";
  if (meter.percent >= 80) return "warn";
  return "good";
}

function worstTone(snapshot: UsageSnapshot): Tone {
  const tones = WINDOWS.map(({ key }) => toneOf(snapshot.usage[key]));
  if (tones.includes("bad")) return "bad";
  if (tones.includes("warn")) return "warn";
  return "good";
}

function usedPercent(meter: UsageMeter): number {
  return Math.max(0, Math.min(100, Math.round(meter.percent)));
}

const BAR_CLASSES: Record<Tone, string> = {
  good: "bg-[var(--oc-accent)]",
  warn: "bg-warning",
  bad: "bg-destructive",
};

const TEXT_TONE_CLASSES: Record<Tone, string> = {
  good: "text-[color:var(--oc-accent)]",
  warn: "text-warning-text",
  bad: "text-destructive",
};

const DOT_CLASSES: Record<Tone, string> = {
  good: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
};

const PILL_CLASSES: Record<Tone, string> = {
  good: "bg-muted/60 text-muted-foreground",
  warn: "bg-warning/10 text-warning-text",
  bad: "bg-destructive/10 text-destructive",
};

function Pill({
  tone,
  children,
}: {
  tone: Tone;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium",
        PILL_CLASSES[tone],
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", DOT_CLASSES[tone])}
      />
      {children}
    </span>
  );
}

function statusLabel(meter: UsageMeter): string {
  if (isLimited(meter)) return "Limit reached";
  const percent = usedPercent(meter);
  if (percent >= 80) return "Near limit";
  return "Within limit";
}

function formatRelative(iso: string, now: number): string {
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return "reset time unknown";
  const diff = target - now;
  if (diff <= 0) return "resetting now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return "in <1m";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const leftover = minutes % 60;
  if (hours < 48) {
    return leftover === 0 ? `in ${hours}h` : `in ${hours}h ${leftover}m`;
  }
  const days = Math.floor(hours / 24);
  const leftoverHours = hours % 24;
  return leftoverHours === 0 ? `in ${days}d` : `in ${days}d ${leftoverHours}h`;
}

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});
const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

function formatAbsolute(iso: string, now: number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  const today = new Date(now);
  return date.toDateString() === today.toDateString()
    ? TIME_FORMAT.format(date)
    : DATE_FORMAT.format(date);
}

function formatAgo(iso: string, now: number): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "unknown";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return DATE_FORMAT.format(new Date(then));
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function useUsage() {
  const rpc = useRpc<typeof rpcContract>();
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const authFailed = useRef(false);

  const load = useCallback(
    async (force: boolean) => {
      if (force) setRefreshing(true);
      try {
        const next = await rpc.call("usage_get", { force });
        authFailed.current = false;
        setSnapshot(next);
        setError(null);
      } catch (cause) {
        const message = messageOf(cause);
        authFailed.current = /rejected|401|403/i.test(message);
        setError(message);
      } finally {
        setLoading(false);
        if (force) setRefreshing(false);
      }
    },
    [rpc],
  );

  const patchPreferences = useCallback(
    (patch: Partial<UsageSnapshot["preferences"]>) => {
      setSnapshot((current) =>
        current === null
          ? null
          : {
              ...current,
              preferences: { ...current.preferences, ...patch },
            },
      );
    },
    [],
  );

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (!authFailed.current && document.visibilityState === "visible") {
        void load(false);
      }
    }, POLL_MS);
    const onVisibility = () => {
      if (!authFailed.current && document.visibilityState === "visible") {
        void load(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load]);

  return {
    snapshot,
    error,
    loading,
    refreshing,
    refresh: () => load(true),
    patchPreferences,
  };
}

function useUsageBadge() {
  const { snapshot } = useUsage();
  if (snapshot === null) return null;
  const tracked = snapshot.preferences.trackedWindow;
  const percent =
    tracked === "tightest"
      ? Math.max(
          ...WINDOWS.map(({ key }) => usedPercent(snapshot.usage[key])),
        )
      : usedPercent(snapshot.usage[tracked]);
  const limited =
    tracked === "tightest"
      ? WINDOWS.some(({ key }) => isLimited(snapshot.usage[key]))
      : isLimited(snapshot.usage[tracked]);
  return {
    text: `${percent}%`,
    tone: limited
      ? ("critical" as const)
      : percent >= 80
        ? ("warning" as const)
        : ("neutral" as const),
    label: `OpenCode Go: ${percent}% of ${trackedLimitLabel(tracked)} used`,
  };
}

function RingGlyph({
  percent,
  className,
}: {
  percent: number | null;
  className?: string;
}) {
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const filled = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className}>
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        stroke="var(--border-hairline)"
        strokeWidth="3"
      />
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        transform="rotate(-90 8 8)"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - filled / 100)}
      />
    </svg>
  );
}

function MeterBar({ meter, label }: { meter: UsageMeter; label: string }) {
  const percent = usedPercent(meter);
  const tone = toneOf(meter);
  return (
    <div
      role="progressbar"
      aria-label={`${label} usage`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent}% used`}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-500",
          BAR_CLASSES[tone],
        )}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

function MeterCard({
  meter,
  label,
  now,
}: {
  meter: UsageMeter;
  label: string;
  now: number;
}) {
  const percent = usedPercent(meter);
  const tone = toneOf(meter);
  return (
    <div className="flex flex-col rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <p className="truncate text-sm font-medium text-foreground">{label}</p>
        {tone === "good" ? null : (
          <Pill tone={tone}>{statusLabel(meter)}</Pill>
        )}
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span
          className={cn(
            "text-3xl font-semibold tabular-nums tracking-tight",
            TEXT_TONE_CLASSES[tone],
          )}
        >
          {percent}%
        </span>
        <span className="text-xs text-muted-foreground">used</span>
      </div>
      <div className="mt-3">
        <MeterBar meter={meter} label={label} />
      </div>
      <div className="mt-auto pt-3">
        <p className="text-[11px] leading-4 text-muted-foreground/85">
          Resets {formatRelative(meter.resetsAt, now)}
        </p>
        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground/65">
          {formatAbsolute(meter.resetsAt, now)}
        </p>
      </div>
    </div>
  );
}

function CompactMeter({
  meter,
  label,
  now,
}: {
  meter: UsageMeter;
  label: string;
  now: number;
}) {
  const percent = usedPercent(meter);
  const tone = toneOf(meter);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-foreground">{label}</span>
        <span
          className={cn(
            "text-xs font-medium tabular-nums",
            TEXT_TONE_CLASSES[tone],
          )}
        >
          {percent}%
        </span>
      </div>
      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500",
            BAR_CLASSES[tone],
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p
        className="mt-1 text-[11px] leading-4 text-muted-foreground/75"
        title={formatAbsolute(meter.resetsAt, now)}
      >
        Resets {formatRelative(meter.resetsAt, now)}
      </p>
    </div>
  );
}

function ErrorNotice({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-3"
    >
      <Icon
        name="AlertTriangle"
        className="mt-0.5 size-4 shrink-0 text-destructive"
      />
      <div className="min-w-0">
        <p className="text-xs font-semibold text-destructive">
          Couldn't load usage
        </p>
        <p className="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">
          {message}
        </p>
      </div>
    </div>
  );
}

function SkeletonLine({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-muted", className)}
    />
  );
}

function MeterCardSkeleton() {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <SkeletonLine className="h-3.5 w-24" />
      <SkeletonLine className="mt-4 h-8 w-16" />
      <SkeletonLine className="mt-3 h-1.5 w-full rounded-full" />
      <SkeletonLine className="mt-3.5 h-3 w-28" />
      <SkeletonLine className="mt-1.5 h-3 w-20" />
    </div>
  );
}

function MeterGridSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading OpenCode Go usage"
      className="grid gap-3 sm:grid-cols-3"
    >
      <span className="sr-only">Loading OpenCode Go usage…</span>
      {WINDOWS.map(({ key }) => (
        <MeterCardSkeleton key={key} />
      ))}
    </div>
  );
}

function CompactMetersSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading OpenCode Go usage"
      className="space-y-3.5"
    >
      <span className="sr-only">Loading OpenCode Go usage…</span>
      {WINDOWS.map(({ key }) => (
        <div key={key}>
          <div className="flex items-center justify-between gap-2">
            <SkeletonLine className="h-3 w-24" />
            <SkeletonLine className="h-3 w-8" />
          </div>
          <SkeletonLine className="mt-1.5 h-1 w-full rounded-full" />
          <SkeletonLine className="mt-1.5 h-2.5 w-20" />
        </div>
      ))}
    </div>
  );
}

function SnapshotNote({
  snapshot,
  now,
  className,
}: {
  snapshot: UsageSnapshot;
  now: number;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "text-[11px] leading-4 text-muted-foreground/75",
        className,
      )}
    >
      Read via {snapshot.source} · updated{" "}
      {formatAgo(snapshot.fetchedAt, now)}
      {snapshot.cached ? " · cached" : ""}
    </p>
  );
}

function SettingsRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0 flex-1">
        <p className="text-sm text-foreground">{title}</p>
        {description === undefined ? null : (
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground/80">
            {description}
          </p>
        )}
      </div>
      <div className="shrink-0 sm:flex sm:justify-end">{children}</div>
    </div>
  );
}

function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50",
        checked
          ? "border-transparent bg-[var(--oc-accent)]"
          : "border-input bg-muted",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none block size-4 rounded-full shadow-sm transition-transform duration-150",
          checked
            ? "translate-x-[15px] bg-background"
            : "translate-x-0.5 bg-foreground",
        )}
      />
    </button>
  );
}

function TrackedWindowControl({
  value,
  disabled,
  onChange,
}: {
  value: TrackedWindow;
  disabled: boolean;
  onChange: (value: TrackedWindow) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Ring tracks"
      className="inline-flex w-full rounded-md border border-border/60 bg-muted/30 p-0.5 sm:w-auto"
    >
      {TRACKED_SEGMENTS.map(({ value: option, label, title }) => {
        const active = value === option;
        return (
          <button
            key={option}
            type="button"
            title={title}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(option)}
            className={cn(
              "flex-1 rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 sm:flex-none",
              active
                ? "bg-[var(--oc-accent-soft)] text-[color:var(--oc-accent)]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function AccentSwatches({
  value,
  disabled,
  onChange,
}: {
  value: AccentColor;
  disabled: boolean;
  onChange: (value: AccentColor) => void;
}) {
  const selected = ACCENT_COLORS.find(({ value: option }) => option === value);
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <div
        role="group"
        aria-label="Ring color"
        className="flex flex-wrap items-center gap-1.5"
      >
        {ACCENT_COLORS.map(({ value: option, label, css }) => {
          const active = option === value;
          return (
            <button
              key={option}
              type="button"
              title={label}
              aria-label={`${label} ring color`}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onChange(option)}
              className={cn(
                "relative inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-border/60 transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50",
                active
                  ? "ring-2 ring-[var(--oc-accent)] ring-offset-2 ring-offset-background"
                  : "hover:scale-105",
              )}
              style={{ backgroundColor: css }}
            >
              {active ? (
                <Icon name="Check" className="size-3 text-background" />
              ) : null}
            </button>
          );
        })}
      </div>
      <span className="text-[10px] leading-3 text-muted-foreground/70">
        {selected?.short ?? "Ring color"}
      </span>
    </div>
  );
}

function RingPreview({ snapshot }: { snapshot: UsageSnapshot }) {
  const tracked = trackedMeter(snapshot);
  const tone = toneOf(tracked.meter);
  const percent = usedPercent(tracked.meter);
  const visible = snapshot.preferences.composerWidget;
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--oc-accent-soft)] px-2.5",
          !visible && "opacity-40",
        )}
      >
        <span
          className={cn(
            "text-xs font-medium tabular-nums",
            TEXT_TONE_CLASSES[tone],
          )}
        >
          {percent}%
        </span>
        <RingGlyph
          percent={percent}
          className={cn("size-4", TEXT_TONE_CLASSES[tone])}
        />
      </div>
      <span className="text-[10px] leading-3 text-muted-foreground/70">
        {visible ? "In composer" : "Hidden in composer"}
      </span>
    </div>
  );
}

function UsagePage() {
  const { snapshot, error, loading, refreshing, refresh, patchPreferences } =
    useUsage();
  const rpc = useRpc<typeof rpcContract>();
  const now = useNow();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const tone = snapshot === null ? "good" : worstTone(snapshot);
  const accent =
    snapshot === null
      ? undefined
      : accentCss(snapshot.preferences.accentColor);

  const updatePreferences = async (patch: {
    composerWidget?: boolean;
    trackedWindow?: TrackedWindow;
    accentColor?: AccentColor;
  }) => {
    if (saving) return;
    const previous = snapshot?.preferences;
    setSaving(true);
    setSaveError(null);
    if (previous !== undefined) patchPreferences(patch);
    try {
      const next = await rpc.call("settings_update", patch);
      patchPreferences(next);
      // Re-enable the controls before the slower usage refresh so quick
      // follow-up clicks are never swallowed by a network wait.
      setSaving(false);
      await refresh();
      window.dispatchEvent(
        new CustomEvent("opencode-usage:settings-changed"),
      );
    } catch (cause) {
      if (previous !== undefined) patchPreferences(previous);
      setSaveError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="h-full min-h-0 flex-1 overflow-y-auto"
      style={accentStyle(accent)}
    >
      <div className="mx-auto box-border w-full max-w-3xl px-4 pb-8 pt-4 md:px-5">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                OpenCode Go
              </h1>
              {snapshot === null ? null : (
                <Pill tone={tone}>
                  {tone === "bad"
                    ? "Limit reached"
                    : tone === "warn"
                      ? "Near limit"
                      : "Within limits"}
                </Pill>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground/80">
              5-hour, weekly, and monthly limits for the opencode-go provider.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 max-sm:size-8 max-sm:px-0"
            disabled={refreshing || loading}
            onClick={() => void refresh()}
            aria-label="Refresh usage"
          >
            <Icon
              name="RotateCcw"
              className={cn("size-4", refreshing && "animate-spin")}
            />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </header>

        {error === null ? null : (
          <div className="mt-4">
            <ErrorNotice message={error} />
          </div>
        )}

        {snapshot === null ? (
          loading ? (
            <div className="mt-4">
              <MeterGridSkeleton />
            </div>
          ) : null
        ) : (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {WINDOWS.map(({ key, label }) => (
                <MeterCard
                  key={key}
                  meter={snapshot.usage[key]}
                  label={label}
                  now={now}
                />
              ))}
            </div>
            <div className="mt-3">
              <SnapshotNote snapshot={snapshot} now={now} />
            </div>

            <section className="mt-6">
              <h2 className="text-sm font-semibold text-foreground">Display</h2>
              <p className="mt-0.5 text-xs text-muted-foreground/80">
                Choose how the composer ring looks and what it measures.
              </p>
              <div className="mt-3 rounded-lg border border-border bg-card px-4 py-3.5">
                <div className="space-y-4">
                  <SettingsRow
                    title="Composer ring"
                    description="Show the compact ring beside the context window."
                  >
                    <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
                      <RingPreview snapshot={snapshot} />
                      <Switch
                        checked={snapshot.preferences.composerWidget}
                        disabled={saving}
                        label="Show OpenCode Go ring in composer"
                        onChange={(composerWidget) =>
                          void updatePreferences({ composerWidget })
                        }
                      />
                    </div>
                  </SettingsRow>

                  <SettingsRow
                    title="Tracked value"
                    description="What the ring's percentage represents."
                  >
                    <TrackedWindowControl
                      value={snapshot.preferences.trackedWindow}
                      disabled={saving}
                      onChange={(trackedWindow) =>
                        void updatePreferences({ trackedWindow })
                      }
                    />
                  </SettingsRow>

                  <SettingsRow
                    title="Ring color"
                    description="Used outside warning and limit states."
                  >
                    <AccentSwatches
                      value={snapshot.preferences.accentColor}
                      disabled={saving}
                      onChange={(accentColor) =>
                        void updatePreferences({ accentColor })
                      }
                    />
                  </SettingsRow>
                </div>

                {saveError === null ? null : (
                  <p className="mt-3 flex items-start gap-1.5 break-words text-xs text-destructive">
                    <Icon
                      name="AlertTriangle"
                      className="mt-px size-3.5 shrink-0"
                    />
                    {saveError}
                  </p>
                )}
              </div>
            </section>

            <div className="mt-6 flex gap-2.5 rounded-lg border border-dashed border-border px-4 py-3">
              <Icon
                name="Info"
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70"
              />
              <p className="text-xs leading-relaxed text-muted-foreground/80">
                Numbers come from OpenCode's usage endpoint, read with an
                OpenCode Go key or the OpenCode CLI sign-in when that fallback
                is enabled. Add a restricted key with Usage: Read in Settings →
                Plugins → OpenCode usage.
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function UsageSettings() {
  const { snapshot, error, loading, refreshing, refresh } = useUsage();
  const now = useNow();
  const accent =
    snapshot === null
      ? undefined
      : accentCss(snapshot.preferences.accentColor);
  return (
    <div className="space-y-3" style={accentStyle(accent)}>
      {error === null ? null : <ErrorNotice message={error} />}
      {snapshot === null ? (
        <>
          {loading ? (
            <div className="rounded-lg border border-border bg-card px-4 py-3.5">
              <CompactMetersSkeleton />
            </div>
          ) : null}
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing || loading}
              onClick={() => void refresh()}
            >
              <Icon
                name="RotateCcw"
                className={cn("size-4", refreshing && "animate-spin")}
              />
              Refresh
            </Button>
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-border bg-card px-4 py-3.5">
          <div className="space-y-3.5">
            {WINDOWS.map(({ key, label }) => (
              <CompactMeter
                key={key}
                meter={snapshot.usage[key]}
                label={label}
                now={now}
              />
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <SnapshotNote snapshot={snapshot} now={now} />
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              <Icon
                name="RotateCcw"
                className={cn("size-4", refreshing && "animate-spin")}
              />
              Refresh
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
const WIDGET_ATTR = "data-opencode-go-usage-widget";

/**
 * The composer has no plugin slot beside its context-window button, so a
 * content script draws a matching ring there. Clicking the ring opens a
 * popover with the full breakdown; scrolling, clicking elsewhere, or Escape
 * closes it. Everything is removed on plugin reload or unload.
 */
function mountComposerWidget(pluginId: string, signal: AbortSignal) {
  const widgets = new Map<HTMLElement, HTMLButtonElement>();
  let latest: UsageSnapshot | null = null;
  let latestError: string | null = null;
  let poll: number | null = null;
  let pollPaused = false;
  let syncTimer: number | null = null;
  let loading = false;
  let disposed = false;
  let popover: HTMLDivElement | null = null;
  let popoverFor: HTMLButtonElement | null = null;
  let popoverRenderKey = "";
  let pinned = false;
  let hoverOpenTimer: number | null = null;
  let hoverCloseTimer: number | null = null;

  const style = document.createElement("style");
  style.textContent = `
[${WIDGET_ATTR}] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: auto;
  height: 32px;
  margin: 0 4px;
  padding: 0 6px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in oklab, var(--oc-accent, var(--primary)) 9%, transparent);
  color: inherit;
  cursor: pointer;
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 120ms ease;
}
[${WIDGET_ATTR}] svg { display: block; width: 16px; height: 16px; flex-shrink: 0; }
[${WIDGET_ATTR}] span {
  display: inline;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--muted-foreground);
}
[${WIDGET_ATTR}]:hover { background: color-mix(in oklab, var(--oc-accent, var(--primary)) 16%, transparent) !important; }
[${WIDGET_ATTR}]:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
[${WIDGET_ATTR}-popover] a:hover { background: var(--state-hover) !important; }
@media (max-width: 767px) {
  [${WIDGET_ATTR}] { margin: 0 8px 0 4px; }
}
@media (max-width: 767px) and (pointer: coarse) {
  [${WIDGET_ATTR}] { height: 44px; }
}
`;
  document.head.append(style);

  const SVG_NS = "http://www.w3.org/2000/svg";

  function accentColor(): string {
    if (latest === null) return "var(--muted-foreground)";
    return accentCss(latest.preferences.accentColor);
  }

  function toneColor(tone: Tone): string {
    if (tone === "bad") return "var(--destructive)";
    if (tone === "warn") return "var(--warning-text)";
    return accentColor();
  }

  function ringTone(percent: number | null): Tone {
    if (latest === null) return latestError === null ? "good" : "bad";
    const tracked = latest.preferences.trackedWindow;
    if (tracked !== "tightest") {
      const meter = latest.usage[tracked];
      if (isLimited(meter)) return "bad";
      if (meter.percent >= 80) return "warn";
      return "good";
    }
    if (WINDOWS.some(({ key }) => isLimited(latest!.usage[key]))) return "bad";
    if (percent !== null && percent >= 80) return "warn";
    return "good";
  }

  function trackedPercent(): number | null {
    if (latest === null) return null;
    const tracked = latest.preferences.trackedWindow;
    if (tracked !== "tightest") {
      return usedPercent(latest.usage[tracked]);
    }
    return Math.max(
      ...WINDOWS.map(({ key }) => usedPercent(latest!.usage[key])),
    );
  }

  function createRing(percent: number | null, tone: Tone): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");

    const radius = 6.5;
    const circumference = 2 * Math.PI * radius;
    const filled = percent === null ? 0 : Math.min(100, Math.max(0, percent));

    const track = document.createElementNS(SVG_NS, "circle");
    track.setAttribute("cx", "8");
    track.setAttribute("cy", "8");
    track.setAttribute("r", String(radius));
    track.setAttribute("fill", "none");
    track.setAttribute("stroke", "var(--border-hairline)");
    track.setAttribute("stroke-width", "3");

    const progress = document.createElementNS(SVG_NS, "circle");
    progress.setAttribute("cx", "8");
    progress.setAttribute("cy", "8");
    progress.setAttribute("r", String(radius));
    progress.setAttribute("fill", "none");
    progress.setAttribute("stroke", toneColor(tone));
    progress.setAttribute("stroke-width", "3");
    progress.setAttribute("stroke-linecap", "round");
    progress.setAttribute("transform", "rotate(-90 8 8)");
    progress.setAttribute(
      "stroke-dasharray",
      String(circumference),
    );
    progress.setAttribute(
      "stroke-dashoffset",
      String(circumference * (1 - filled / 100)),
    );

    svg.append(track, progress);
    return svg;
  }

  function paint(widget: HTMLButtonElement) {
    const percent = trackedPercent();
    const tone = ringTone(percent);
    const label = document.createElement("span");
    label.style.color = toneColor(tone);
    label.textContent =
      percent === null ? (latestError === null ? "…" : "!") : `${percent}%`;
    widget.style.setProperty("--oc-accent", accentColor());
    widget.replaceChildren(label, createRing(percent, tone));
    widget.removeAttribute("title");
    const tracked = latest?.preferences.trackedWindow ?? "tightest";
    const trackedLabel =
      tracked === "tightest"
        ? "the tightest limit"
        : (TRACKED_WINDOWS.find(({ value }) => value === tracked)?.label ??
          tracked);
    widget.setAttribute(
      "aria-label",
      latest === null
        ? "OpenCode Go usage"
        : `OpenCode Go usage: ${percent}% of ${trackedLabel} used`,
    );
    widget.setAttribute("aria-expanded", popoverFor === widget ? "true" : "false");
    if (popoverFor === widget && popover !== null) {
      renderPopover();
      positionPopover(widget);
    }
  }

  async function setTrackedWindow(value: TrackedWindow) {
    if (latest === null || latest.preferences.trackedWindow === value) return;
    const previous = latest.preferences;
    latest = {
      ...latest,
      preferences: { ...latest.preferences, trackedWindow: value },
    };
    for (const widget of widgets.values()) paint(widget);
    try {
      const response = await fetch(
        `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/settings_update`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ trackedWindow: value }),
          signal,
        },
      );
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      const envelope =
        body !== null && typeof body === "object"
          ? (body as Record<string, unknown>)
          : null;
      if (
        !response.ok ||
        envelope?.ok !== true ||
        envelope.result === undefined
      ) {
        throw new Error("settings update failed");
      }
      latest = {
        ...latest,
        preferences: envelope.result as UsageSnapshot["preferences"],
      };
      window.dispatchEvent(
        new CustomEvent("opencode-usage:settings-changed"),
      );
    } catch (cause) {
      if (signal.aborted) return;
      latest = { ...latest, preferences: previous };
    } finally {
      for (const widget of widgets.values()) paint(widget);
    }
  }

  function createPopover(): HTMLDivElement {
    const element = document.createElement("div");
    element.setAttribute(`${WIDGET_ATTR}-popover`, "");
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-label", "OpenCode Go usage");
    element.style.cssText =
      "position:fixed;z-index:2147483000;width:288px;max-width:calc(100vw - 16px);border:1px solid var(--border);border-radius:12px;background:var(--popover);color:var(--popover-foreground);box-shadow:0 18px 48px rgb(0 0 0 / 0.32);padding:13px;font-size:12px;line-height:1.35;font-family:inherit;";
    document.body.append(element);
    return element;
  }

  function bindPressable(element: HTMLElement, action: () => void) {
    let lastPress = 0;
    element.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      lastPress = Date.now();
      action();
    });
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (Date.now() - lastPress < 600) return;
      action();
    });
  }

  function appendDetailsLink() {
    if (popover === null) return;
    const link = document.createElement("a");
    link.href = `/plugins/${encodeURIComponent(pluginId)}/usage`;
    const arrow = document.createElement("span");
    arrow.textContent = "→";
    arrow.setAttribute("aria-hidden", "true");
    arrow.style.cssText = "opacity:0.6;font-size:12px;line-height:1;";
    link.append(document.createTextNode("Open details"), arrow);
    link.style.cssText =
      "display:flex;align-items:center;justify-content:center;gap:6px;margin-top:9px;padding:7px 8px;border:1px solid var(--border);border-radius:6px;color:var(--foreground);background:transparent;text-decoration:none;font-size:11px;font-weight:500;transition:background-color 120ms ease;";
    bindPressable(link, () => {
      closePopover();
      window.location.assign(link.href);
    });
    popover.append(link);
  }

  function renderPopover() {
    if (popover === null) return;
    const nextKey =
      latest === null ? `error:${latestError ?? ""}` : JSON.stringify(latest);
    if (nextKey === popoverRenderKey) return;
    popoverRenderKey = nextKey;
    popover.replaceChildren();
    const now = Date.now();

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:8px;";
    const title = document.createElement("span");
    title.textContent = "OpenCode Go";
    title.style.cssText = "font-size:12px;font-weight:600;letter-spacing:-0.01em;";
    header.append(title);
    if (latest !== null) {
      const tone = worstTone(latest);
      const status = document.createElement("span");
      const color = toneColor(tone);
      const dot = document.createElement("span");
      dot.setAttribute("aria-hidden", "true");
      dot.style.cssText =
        "display:inline-block;width:5px;height:5px;border-radius:999px;background:currentColor;";
      status.append(
        dot,
        document.createTextNode(
          tone === "bad"
            ? "Limit reached"
            : tone === "warn"
              ? "Near limit"
              : "Within limits",
        ),
      );
      status.style.cssText = `display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:500;color:${color};background:color-mix(in oklab, ${color} 13%, transparent);`;
      header.append(status);
    }
    popover.append(header);

    if (latest !== null) {
      const switcher = document.createElement("div");
      switcher.setAttribute("role", "group");
      switcher.setAttribute("aria-label", "Ring shows");
      switcher.style.cssText =
        "display:flex;gap:2px;margin-top:9px;padding:2px;border-radius:7px;background:var(--state-hover);";
      const accent = toneColor("good");
      const accentSoft = `color-mix(in oklab, ${accent} 16%, transparent)`;
      for (const { value, label } of TRACKED_WINDOWS) {
        const active = latest.preferences.trackedWindow === value;
        const option = document.createElement("button");
        option.type = "button";
        option.textContent = SHORT_TRACKED_LABELS[value];
        option.title = `Show ${label.toLowerCase()} in the ring`;
        option.setAttribute("aria-pressed", String(active));
        option.style.cssText = `flex:1;padding:4px 0;border:0;border-radius:5px;background:${active ? accentSoft : "transparent"};color:${active ? accent : "var(--muted-foreground)"};font-size:10px;font-weight:${active ? 600 : 500};line-height:1.2;cursor:pointer;transition:background-color 120ms ease,color 120ms ease;`;
        bindPressable(option, () => {
          void setTrackedWindow(value);
        });
        switcher.append(option);
      }
      popover.append(switcher);
    }

    if (latest === null) {
      const message = document.createElement("p");
      message.textContent =
        latestError === null ? "Checking usage…" : latestError;
      message.style.cssText = `margin:8px 0 0;font-size:11px;line-height:1.4;color:${latestError === null ? "var(--muted-foreground)" : "var(--destructive)"};`;
      popover.append(message);
      return;
    }

    for (const { key, label } of WINDOWS) {
      const meter = latest.usage[key];
      const percent = usedPercent(meter);
      const tone = toneOf(meter);

      const row = document.createElement("div");
      row.style.cssText = "margin-top:10px;";

      const top = document.createElement("div");
      top.style.cssText =
        "display:flex;align-items:baseline;justify-content:space-between;gap:8px;";
      const name = document.createElement("span");
      name.textContent = label;
      name.style.cssText = "font-size:11px;color:var(--foreground);";
      const value = document.createElement("span");
      value.textContent = `${percent}%`;
      value.style.cssText = `font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;color:${tone === "good" ? "var(--foreground)" : toneColor(tone)};`;
      top.append(name, value);

      const track = document.createElement("div");
      track.style.cssText =
        "margin-top:4px;height:4px;border-radius:999px;background:var(--muted);overflow:hidden;";
      const fill = document.createElement("div");
      fill.style.cssText = `height:100%;width:${percent}%;border-radius:999px;background:${toneColor(tone)};`;
      track.append(fill);

      const reset = document.createElement("div");
      reset.textContent = `Resets ${formatRelative(meter.resetsAt, now)}`;
      reset.style.cssText =
        "margin-top:3px;font-size:10px;color:var(--muted-foreground);";

      row.append(top, track, reset);
      popover.append(row);
    }

    const footer = document.createElement("div");
    footer.textContent = `Read via ${latest.source} · updated ${formatAgo(latest.fetchedAt, now)}${latest.cached ? " · cached" : ""}`;
    footer.style.cssText =
      "margin-top:11px;padding-top:9px;border-top:1px solid var(--border);font-size:10px;line-height:1.4;color:var(--muted-foreground);";
    popover.append(footer);
    appendDetailsLink();
  }

  function positionPopover(button: HTMLButtonElement) {
    if (popover === null) return;
    const rect = button.getBoundingClientRect();
    const margin = 8;
    popover.style.visibility = "hidden";
    popover.style.left = "0px";
    popover.style.top = "0px";
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.min(
      Math.max(margin, rect.right - width),
      window.innerWidth - width - margin,
    );
    let top = rect.top - height - margin;
    if (top < margin) top = rect.bottom + margin;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - height - margin);
    }
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
    popover.style.visibility = "visible";
  }

  function clearHoverTimers() {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  }

  function closePopover() {
    clearHoverTimers();
    pinned = false;
    if (popover === null) return;
    const element = popover;
    const button = popoverFor;
    element.removeEventListener("pointerenter", onPopoverEnter);
    element.removeEventListener("pointerleave", onPopoverLeave);
    element.remove();
    popover = null;
    popoverFor = null;
    popoverRenderKey = "";
    if (button !== null) button.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("scroll", onScroll, true);
  }

  function scheduleHoverOpen(button: HTMLButtonElement) {
    if (disposed) return;
    if (popoverFor === button && popover !== null) return;
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (hoverOpenTimer !== null) window.clearTimeout(hoverOpenTimer);
    hoverOpenTimer = window.setTimeout(() => {
      hoverOpenTimer = null;
      if (!disposed && !pinned) openPopover(button, false);
    }, 140);
  }

  function scheduleHoverClose() {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (pinned || hoverCloseTimer !== null) return;
    hoverCloseTimer = window.setTimeout(() => {
      hoverCloseTimer = null;
      if (!pinned) closePopover();
    }, 220);
  }

  function onPopoverEnter() {
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  }

  function onPopoverLeave() {
    scheduleHoverClose();
  }

  function onOutside(event: PointerEvent) {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (popover?.contains(target) === true) return;
    if (popoverFor?.contains(target) === true) return;
    closePopover();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    const button = popoverFor;
    event.preventDefault();
    closePopover();
    button?.focus();
  }

  function onResize() {
    if (popoverFor !== null) positionPopover(popoverFor);
  }

  function onScroll(event: Event) {
    const target = event.target;
    if (target instanceof Node && popover?.contains(target) === true) return;
    if (popoverFor === null) return;
    const rect = popoverFor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      closePopover();
      return;
    }
    positionPopover(popoverFor);
  }

  function openPopover(button: HTMLButtonElement, pin: boolean) {
    clearHoverTimers();
    if (popoverFor !== button || popover === null) {
      closePopover();
      popoverFor = button;
      popover = createPopover();
      popover.addEventListener("pointerenter", onPopoverEnter);
      popover.addEventListener("pointerleave", onPopoverLeave);
      renderPopover();
      button.setAttribute("aria-expanded", "true");
      positionPopover(button);
      document.addEventListener("pointerdown", onOutside, true);
      document.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("resize", onResize);
      window.addEventListener("scroll", onScroll, true);
    }
    pinned = pin;
  }

  function activatePopover(button: HTMLButtonElement) {
    clearHoverTimers();
    if (popoverFor === button && popover !== null) {
      if (pinned) closePopover();
      else pinned = true;
      return;
    }
    openPopover(button, true);
  }

  function ensureWidget(
    parent: HTMLElement,
    contextButton: HTMLElement | null,
  ) {
    let widget = widgets.get(parent);
    let created = false;
    if (widget === undefined) {
      const element = document.createElement("button");
      element.type = "button";
      element.setAttribute(WIDGET_ATTR, "");
      element.setAttribute("aria-haspopup", "dialog");
      element.setAttribute("aria-expanded", "false");
      let lastTouchActivation = 0;
      const touchActivate = (event: Event) => {
        const now = Date.now();
        if (now - lastTouchActivation < 600) return;
        lastTouchActivation = now;
        event.preventDefault();
        event.stopPropagation();
        activatePopover(element);
      };
      element.addEventListener("pointerdown", (event) => {
        if (event.pointerType === "touch" || event.pointerType === "pen") {
          touchActivate(event);
        }
      });
      element.addEventListener(
        "touchstart",
        (event) => {
          if (Date.now() - lastTouchActivation >= 600) touchActivate(event);
        },
        { passive: false },
      );
      element.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (Date.now() - lastTouchActivation < 600) return;
        activatePopover(element);
      });
      element.addEventListener("pointerenter", (event) => {
        if (event.pointerType === "mouse") scheduleHoverOpen(element);
      });
      element.addEventListener("pointerleave", (event) => {
        if (event.pointerType === "mouse") scheduleHoverClose();
      });
      widget = element;
      widgets.set(parent, element);
      created = true;
    }
    if (contextButton !== null) {
      if (contextButton.previousElementSibling !== widget) {
        parent.insertBefore(widget, contextButton);
      }
    } else if (
      widget.parentElement !== parent ||
      widget.nextElementSibling !== null
    ) {
      parent.append(widget);
    }
    if (created) paint(widget);
  }

  function stopPolling() {
    if (poll !== null) {
      window.clearInterval(poll);
      poll = null;
    }
  }

  function startPolling() {
    if (poll !== null || disposed || pollPaused) return;
    void load(false);
    poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, POLL_MS);
  }

  function sync() {
    if (disposed) return;
    const footers = Array.from(
      document.querySelectorAll<HTMLElement>(
        "[data-follow-up-composer-footer]",
      ),
    );
    const contextButtons = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button[aria-label^="Context window"]',
      ),
    );
    const enabled =
      latest === null || latest.preferences.composerWidget;
    const liveParents = new Set<HTMLElement>();

    if (enabled) {
      for (const footer of footers) {
        const parent = footer.lastElementChild;
        if (!(parent instanceof HTMLElement)) continue;
        liveParents.add(parent);
        const contextButton =
          Array.from(
            parent.querySelectorAll<HTMLElement>(
              'button[aria-label^="Context window"]',
            ),
          )[0] ?? null;
        ensureWidget(parent, contextButton);
      }
      // Cover a composer layout that has the context ring without the
      // usual footer wrapper.
      for (const button of contextButtons) {
        const parent = button.parentElement;
        if (parent === null || liveParents.has(parent)) continue;
        liveParents.add(parent);
        ensureWidget(parent, button);
      }
    }

    for (const [parent, widget] of widgets) {
      if (!enabled || !liveParents.has(parent) || !parent.isConnected) {
        if (popoverFor === widget) closePopover();
        widget.remove();
        widgets.delete(parent);
      }
    }
    if (footers.length === 0 && contextButtons.length === 0) stopPolling();
    else startPolling();
  }

  function scheduleSync() {
    if (syncTimer !== null || disposed) return;
    syncTimer = window.setTimeout(() => {
      syncTimer = null;
      sync();
    }, 150);
  }

  async function load(force: boolean) {
    if (disposed || loading) return;
    loading = true;
    try {
      const response = await fetch(
        `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/usage_get`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ force }),
          signal,
        },
      );
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      if (!response.ok) {
        throw new Error(`usage request failed (HTTP ${response.status})`);
      }
      const result =
        body !== null && typeof body === "object"
          ? (body as Record<string, unknown>)
          : null;
      if (result?.ok !== true || result.result === undefined) {
        const error = result?.error;
        const message =
          error !== null && typeof error === "object"
            ? (error as Record<string, unknown>).message
            : null;
        throw new Error(
          typeof message === "string" ? message : "usage request failed",
        );
      }
      latest = result.result as UsageSnapshot;
      latestError = null;
      pollPaused = false;
    } catch (cause) {
      if (signal.aborted) return;
      latestError = messageOf(cause);
      if (/rejected|401|403/i.test(latestError)) {
        pollPaused = true;
        stopPolling();
      }
    } finally {
      loading = false;
      if (!disposed) {
        sync();
        for (const widget of widgets.values()) paint(widget);
      }
    }
  }

  const observer = new MutationObserver(scheduleSync);
  observer.observe(document.body, { childList: true, subtree: true });
  const onVisibility = () => {
    if (
      !pollPaused &&
      document.visibilityState === "visible" &&
      widgets.size > 0
    ) {
      void load(false);
    }
  };
  const onSettingsChanged = () => {
    pollPaused = false;
    void load(true);
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("opencode-usage:settings-changed", onSettingsChanged);
  sync();

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", cleanup);
    closePopover();
    observer.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener(
      "opencode-usage:settings-changed",
      onSettingsChanged,
    );
    if (syncTimer !== null) window.clearTimeout(syncTimer);
    stopPolling();
    style.remove();
    for (const widget of widgets.values()) widget.remove();
    widgets.clear();
  };
  signal.addEventListener("abort", cleanup, { once: true });
  return cleanup;
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "composer-usage-widget",
    mount({ pluginId, signal }) {
      return mountComposerWidget(pluginId, signal);
    },
  });

  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "usage-panel",
    title: "OpenCode usage",
    icon: "ChartColumn",
    component: UsagePage,
    layout: "flush",
    tooltip: "OpenCode Go usage",
  });

  app.slots.navPanel({
    id: "usage",
    title: "OpenCode usage",
    icon: "ChartColumn",
    path: "usage",
    component: UsagePage,
    experimental_useBadge: useUsageBadge,
  });

  app.slots.settingsSection({
    id: "usage",
    title: "Current usage",
    description:
      "Live OpenCode Go limits for the account this plugin reads.",
    component: UsageSettings,
  });

});
