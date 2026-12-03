// bb-plugin-opencode-usage — read OpenCode Go usage limits.
//
// The plugin talks to the same usage endpoint the OpenCode console uses:
//   GET https://opencode.ai/inference/go/v1/usage
// It authenticates with the OpenCode CLI's own sign-in by default, so users
// who already use the opencode-go provider in OpenCode need no setup. A
// plugin-owned API key can be supplied in Settings when that is preferable.
//
// The same read feeds the sidebar disclosure, the detail page, the
// `bb opencode-usage` command, and the `opencode_go_usage` agent tool.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

const USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const REQUEST_TIMEOUT_MS = 10_000;
const CACHE_MS = 20_000;
const USER_AGENT = "bb-opencode-usage/0.1.0";

const meterSchema = z.object({
  /** `ok` or `rate-limited`; unknown values are shown but treated as a warning. */
  status: z.string(),
  /** Whole percent of the limit already spent. */
  percent: z.number().finite(),
  /** ISO timestamp for when this window resets. */
  resetsAt: z.string(),
});
export type UsageMeter = z.infer<typeof meterSchema>;

const usageSchema = z.object({
  rolling: meterSchema,
  weekly: meterSchema,
  monthly: meterSchema,
});
export type GoUsage = z.infer<typeof usageSchema>;

const trackedWindowSchema = z.enum([
  "tightest",
  "rolling",
  "weekly",
  "monthly",
]);
export type TrackedWindow = z.infer<typeof trackedWindowSchema>;

const accentColorSchema = z.enum([
  "primary",
  "foreground",
  "blue",
  "green",
  "amber",
  "red",
  "violet",
  "cyan",
]);
export type AccentColor = z.infer<typeof accentColorSchema>;

export const preferencesSchema = z.object({
  /** Whether the composer ring is shown. */
  composerWidget: z.boolean(),
  /** Which limit the ring and its percentage represent. */
  trackedWindow: trackedWindowSchema,
  /** Accent used for the ring and percentage outside warning states. */
  accentColor: accentColorSchema,
});
export type UsagePreferences = z.infer<typeof preferencesSchema>;

const snapshotSchema = z.object({
  usage: usageSchema,
  fetchedAt: z.string(),
  source: z.string(),
  cached: z.boolean(),
  preferences: preferencesSchema,
});
export type UsageSnapshot = z.infer<typeof snapshotSchema>;

export const rpcContract = defineRpcContract({
  usage_get: {
    input: z.object({ force: z.boolean().optional() }).strict(),
    output: snapshotSchema,
  },
  settings_update: {
    input: z
      .object({
        composerWidget: z.boolean().optional(),
        trackedWindow: trackedWindowSchema.optional(),
        accentColor: accentColorSchema.optional(),
      })
      .strict(),
    output: preferencesSchema,
  },
});

const SETTINGS_HINT =
  "Set an API key in Settings → Plugins → OpenCode usage, or sign in to OpenCode with `opencode auth login`.";

const SIGNIN_HINT =
  'If you only have the OpenCode account sign-in, enable "Use OpenCode account sign-in" in this plugin\'s settings.';
const NO_CREDENTIAL_MESSAGE = `No OpenCode Go credential found. ${SETTINGS_HINT} ${SIGNIN_HINT}`;
const REJECTED_MESSAGE = `OpenCode rejected the stored credential. If your OpenCode sign-in expired, open OpenCode once or run \`opencode auth list\` to refresh it. ${SETTINGS_HINT} ${SIGNIN_HINT}`;

type Credential = {
  token: string;
  source: string;
};

class UsageHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "UsageHttpError";
    this.status = status;
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function readSqliteCredentials(
  path: string,
): Array<{ integrationId: string; value: string; updated: number }> {
  const require = createRequire(import.meta.url);
  const sqlite = require("node:sqlite") as {
    DatabaseSync: new (
      path: string,
      options?: { readOnly?: boolean },
    ) => {
      prepare(sql: string): { all(): unknown[] };
      close(): void;
    };
  };
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT integration_id, value, time_updated FROM credential ORDER BY time_updated DESC",
      )
      .all() as Array<{
      integration_id?: unknown;
      value?: unknown;
      time_updated?: unknown;
    }>;
    return rows.flatMap((row) => {
      if (
        typeof row.integration_id !== "string" ||
        typeof row.value !== "string"
      ) {
        return [];
      }
      return [
        {
          integrationId: row.integration_id,
          value: row.value,
          updated: typeof row.time_updated === "number" ? row.time_updated : 0,
        },
      ];
    });
  } finally {
    db.close();
  }
}

function addCredential(
  out: Credential[],
  seen: Set<string>,
  token: unknown,
  source: string,
): void {
  if (typeof token !== "string") return;
  const trimmed = token.trim();
  if (trimmed === "" || seen.has(trimmed)) return;
  seen.add(trimmed);
  out.push({ token: trimmed, source });
}

function addAuthJsonCredentials(
  path: string,
  out: Credential[],
  seen: Set<string>,
  allowGenericSignIn: boolean,
): void {
  if (!existsSync(path)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  if (parsed === null || typeof parsed !== "object") return;
  for (const [id, value] of Object.entries(parsed)) {
    if (value === null || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    if (id === "opencode-go") {
      addCredential(out, seen, entry.key, "OpenCode Go key");
    } else if (id === "opencode" && allowGenericSignIn) {
      addCredential(out, seen, entry.access, "OpenCode sign-in");
      addCredential(out, seen, entry.key, "OpenCode key");
    }
  }
}

function databaseCandidates(explicitPath: string): string[] {
  const paths: string[] = [];
  const add = (path: string) => {
    if (path !== "" && !paths.includes(path)) paths.push(path);
  };
  if (explicitPath !== "") add(explicitPath);
  const dataHome = process.env.XDG_DATA_HOME;
  if (dataHome !== undefined && dataHome !== "") {
    add(join(dataHome, "opencode", "opencode.db"));
  }
  add(join(homedir(), ".local", "share", "opencode", "opencode.db"));
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData !== undefined && localAppData !== "") {
      add(join(localAppData, "opencode", "opencode.db"));
    }
  }
  add(join(homedir(), ".config", "opencode", "opencode.db"));
  return paths;
}

async function collectCredentials(
  explicit: string | null,
  explicitDbPath: string,
  allowGenericSignIn: boolean,
): Promise<Credential[]> {
  if (explicit !== null) {
    return [{ token: explicit, source: "plugin settings" }];
  }
  const envKey = process.env.OPENCODE_API_KEY?.trim();
  if (envKey !== undefined && envKey !== "") {
    return [{ token: envKey, source: "OPENCODE_API_KEY" }];
  }

  const out: Credential[] = [];
  const seen = new Set<string>();

  for (const dbPath of databaseCandidates(explicitDbPath)) {
    if (!existsSync(dbPath)) continue;
    let rows: ReturnType<typeof readSqliteCredentials>;
    try {
      rows = readSqliteCredentials(dbPath);
    } catch {
      continue;
    }
    const goRows = rows.filter(
      (row) => row.integrationId === "opencode-go",
    );
    const genericRows = allowGenericSignIn
      ? rows.filter((row) => row.integrationId === "opencode")
      : [];
    for (const row of [...goRows, ...genericRows]) {
      let value: unknown;
      try {
        value = JSON.parse(row.value);
      } catch {
        continue;
      }
      if (value === null || typeof value !== "object") continue;
      const entry = value as Record<string, unknown>;
      if (row.integrationId === "opencode-go") {
        addCredential(
          out,
          seen,
          entry.key ?? entry.access ?? entry.token,
          entry.key !== undefined ? "OpenCode Go key" : "OpenCode sign-in",
        );
      } else {
        addCredential(out, seen, entry.access, "OpenCode sign-in");
        addCredential(out, seen, entry.key, "OpenCode key");
      }
    }
  }

  for (const path of [
    join(homedir(), ".local", "share", "opencode", "auth.json"),
    join(homedir(), ".config", "opencode", "auth.json"),
  ]) {
    addAuthJsonCredentials(path, out, seen, allowGenericSignIn);
  }

  return out;
}

function apiErrorMessage(body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const error = record.error;
  if (error !== null && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string" && message !== "") return message;
  }
  const message = record.message;
  return typeof message === "string" && message !== "" ? message : null;
}

async function fetchUsage(
  token: string,
  signal: AbortSignal | undefined,
): Promise<GoUsage> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error("The usage request timed out."));
  }, REQUEST_TIMEOUT_MS);
  timeout.unref?.();
  const forwardAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", forwardAbort, { once: true });
  try {
    let response: Response;
    try {
      response = await fetch(USAGE_URL, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "user-agent": USER_AGENT,
        },
        signal: controller.signal,
      });
    } catch (cause) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : cause;
      }
      if (controller.signal.aborted) {
        throw new Error(
          "The OpenCode usage request timed out after 10 seconds.",
        );
      }
      throw new Error(`Could not reach opencode.ai: ${messageOf(cause)}`);
    }
    const text = await response.text();
    let body: unknown = null;
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    if (!response.ok) {
      const detail = apiErrorMessage(body);
      throw new UsageHttpError(
        response.status,
        detail === null
          ? `OpenCode Go usage request failed (HTTP ${response.status}).`
          : `OpenCode Go usage request failed (HTTP ${response.status}): ${detail}`,
      );
    }
    const parsed = usageSchema.safeParse(
      body !== null && typeof body === "object"
        ? ((body as Record<string, unknown>).usage ?? body)
        : body,
    );
    if (!parsed.success) {
      throw new Error(
        "OpenCode returned an unexpected usage response. The endpoint may have changed.",
      );
    }
    return parsed.data;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

function utcDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatRelative(iso: string, now: number): string {
  const date = utcDate(iso);
  if (date === null) return "reset time unknown";
  const diff = date.getTime() - now;
  if (diff <= 0) return "resetting now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const leftoverMinutes = minutes % 60;
  if (hours < 48) {
    return leftoverMinutes === 0
      ? `in ${hours}h`
      : `in ${hours}h ${leftoverMinutes}m`;
  }
  const days = Math.floor(hours / 24);
  const leftoverHours = hours % 24;
  return leftoverHours === 0
    ? `in ${days}d`
    : `in ${days}d ${leftoverHours}h`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const pad = (value: number) => String(value).padStart(2, "0");

function formatAbsolute(iso: string, now: number): string {
  const date = utcDate(iso);
  if (date === null) return "unknown";
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  const today = new Date(now);
  if (
    date.getUTCFullYear() === today.getUTCFullYear() &&
    date.getUTCMonth() === today.getUTCMonth() &&
    date.getUTCDate() === today.getUTCDate()
  ) {
    return time;
  }
  return `${WEEKDAYS[date.getUTCDay()]} ${pad(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]}, ${time}`;
}

function formatReset(iso: string, now: number): string {
  return `${formatRelative(iso, now)} (${formatAbsolute(iso, now)})`;
}

const WINDOW_LABELS: ReadonlyArray<{
  key: keyof GoUsage;
  label: string;
}> = [
  { key: "rolling", label: "5-hour window" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
];

function isLimited(meter: UsageMeter): boolean {
  return meter.status !== "ok" || meter.percent >= 100;
}

export function formatSnapshot(snapshot: UsageSnapshot, now = Date.now()): string {
  const lines = [
    `OpenCode Go usage — ${snapshot.source}`,
    `Checked ${formatAbsolute(snapshot.fetchedAt, now)}${snapshot.cached ? " (cached)" : ""}`,
    "",
  ];
  for (const { key, label } of WINDOW_LABELS) {
    const meter = snapshot.usage[key];
    const percent = Math.round(meter.percent);
    const status = isLimited(meter) ? "limit reached" : `${percent}% used`;
    lines.push(`  ${label.padEnd(14)} ${status.padEnd(18)} resets ${formatReset(meter.resetsAt, now)}`);
  }
  const limited = WINDOW_LABELS.filter(({ key }) => isLimited(snapshot.usage[key]));
  if (limited.length > 0) {
    lines.push(
      "",
      `${limited.map(({ label }) => label).join(" and ")} exhausted. opencode-go requests are refused until it resets; a free model or Extra Usage still works.`,
    );
  } else if (WINDOW_LABELS.some(({ key }) => snapshot.usage[key].percent >= 80)) {
    lines.push("", "One or more limits are above 80%. Consider smaller requests or another model.");
  } else {
    lines.push("", "All limits have headroom.");
  }
  return lines.join("\n");
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  const settings = bb.settings.define({
    apiKey: {
      type: "string",
      label: "API key",
      description:
        "Optional. An OpenCode personal API key or OAuth access token. Leave empty to use the local opencode-go credential, or the account sign-in fallback when enabled.",
      secret: true,
    },
    credentialDb: {
      type: "string",
      label: "OpenCode database path",
      description:
        "Optional. Path to the OpenCode CLI's opencode.db. Leave empty to check the usual locations.",
      default: "",
    },
    useOpenCodeSignIn: {
      type: "boolean",
      label: "Use OpenCode account sign-in",
      description:
        "Fall back to the generic opencode account credential when no OpenCode Go key is available. Enable only when it belongs to the same account; otherwise it can show another account's Go usage.",
      default: false,
    },
    composerWidget: {
      type: "boolean",
      label: "Show ring in composer",
      description:
        "Show the compact OpenCode Go ring beside the composer's context-window control.",
      default: true,
    },
    trackedWindow: {
      type: "select",
      label: "Ring tracks",
      description:
        "Which limit the composer ring's percentage represents.",
      options: ["tightest", "rolling", "weekly", "monthly"],
      experimental_optionLabels: {
        tightest: "Tightest limit",
        rolling: "5-hour window",
        weekly: "Weekly",
        monthly: "Monthly",
      },
      default: "tightest",
    },
    accentColor: {
      type: "select",
      label: "Ring color",
      description:
        "Accent for the composer ring and percentage. White / Black follows the theme foreground; warning and limit states still use the theme's warning colors.",
      options: [
        "primary",
        "foreground",
        "blue",
        "green",
        "amber",
        "red",
        "violet",
        "cyan",
      ],
      experimental_optionLabels: {
        primary: "Theme primary",
        foreground: "White / Black",
        blue: "Blue",
        green: "Green",
        amber: "Amber",
        red: "Red",
        violet: "Violet",
        cyan: "Cyan",
      },
      default: "primary",
    },
  });

  function preferencesFromValues(
    values: Awaited<ReturnType<typeof settings.get>>,
  ): UsagePreferences {
    return preferencesSchema.parse({
      composerWidget: values.composerWidget,
      trackedWindow: values.trackedWindow,
      accentColor: values.accentColor,
    });
  }

  let cache: { snapshot: UsageSnapshot; at: number } | null = null;
  let preferred: Credential | null = null;

  async function readUsage(
    force: boolean,
    signal?: AbortSignal,
  ): Promise<UsageSnapshot> {
    const now = Date.now();
    if (!force && cache !== null && now - cache.at < CACHE_MS) {
      return { ...cache.snapshot, cached: true };
    }

    const values = await settings.get();
    const preferences = preferencesFromValues(values);
    const explicit = values.apiKey?.trim() ?? "";
    const credentials = await collectCredentials(
      explicit === "" ? null : explicit,
      values.credentialDb.trim(),
      values.useOpenCodeSignIn,
    );
    if (credentials.length === 0) {
      throw new Error(NO_CREDENTIAL_MESSAGE);
    }

    const ordered =
      preferred === null
        ? credentials
        : [
            preferred,
            ...credentials.filter(
              (credential) => credential.token !== preferred?.token,
            ),
          ];

    let rejected = false;
    for (const credential of ordered) {
      try {
        const usage = await fetchUsage(credential.token, signal);
        preferred = credential;
        const snapshot: UsageSnapshot = {
          usage,
          fetchedAt: new Date().toISOString(),
          source: credential.source,
          cached: false,
          preferences,
        };
        cache = { snapshot, at: Date.now() };
        return snapshot;
      } catch (cause) {
        if (
          cause instanceof UsageHttpError &&
          (cause.status === 401 || cause.status === 403)
        ) {
          rejected = true;
          bb.log.debug(
            `credential from ${credential.source} was rejected (HTTP ${cause.status})`,
          );
          continue;
        }
        throw cause;
      }
    }

    throw new Error(rejected ? REJECTED_MESSAGE : NO_CREDENTIAL_MESSAGE);
  }

  settings.onChange(() => {
    cache = null;
    preferred = null;
  });

  bb.rpc.register(rpcContract, {
    usage_get: ({ force }, context) =>
      readUsage(force === true, context.experimental_signal),
    settings_update: async (patch) => {
      const next = await settings.experimental_set(patch);
      cache = null;
      return preferencesFromValues(next);
    },
  });

  const statusCommand = cliCommand({
    summary: "Show the current 5-hour, weekly, and monthly OpenCode Go usage",
    description:
      "Reads live usage from opencode.ai using the local OpenCode sign-in, or the API key configured in this plugin.",
    options: {
      json: {
        type: "boolean",
        description: "Emit a machine-readable JSON object",
      },
      refresh: {
        type: "boolean",
        description: "Ignore the short cache and fetch now",
      },
    },
    async run(input) {
      let snapshot: UsageSnapshot;
      try {
        snapshot = await readUsage(input.options.refresh === true);
      } catch (cause) {
        throw new PluginCliError(messageOf(cause), {
          code: "usage_unavailable",
          hint: "Run `bb plugin config opencode-usage` to inspect the API key setting.",
        });
      }
      if (input.options.json) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ ok: true, ...snapshot }),
        };
      }
      return { exitCode: 0, stdout: formatSnapshot(snapshot) };
    },
  });

  bb.cli.register(
    defineCli({
      name: "opencode-usage",
      summary: "Inspect OpenCode Go subscription usage",
      description:
        "Checks the 5-hour, weekly, and monthly limits of the OpenCode Go plan used by the opencode-go provider.",
      root: statusCommand,
      commands: {
        status: {
          ...statusCommand,
          summary: "Alias for `bb opencode-usage`",
        },
      },
    }),
  );

  bb.agents.registerTool({
    name: "opencode_go_usage",
    description:
      "Check the OpenCode Go subscription's usage limits (5-hour, weekly, and monthly) for the opencode-go provider. Use it before a long run or when requests start failing with rate-limit errors.",
    parameters: z.object({
      refresh: z
        .boolean()
        .optional()
        .describe("Ignore the short cache and fetch the latest numbers."),
    }),
    presentation: {
      label: {
        pending: "Checking OpenCode Go usage",
        completed: "Checked OpenCode Go usage",
      },
      icon: { glyph: "ChartColumn" },
    },
    async execute({ refresh }, context) {
      try {
        const snapshot = await readUsage(refresh === true, context.signal);
        return formatSnapshot(snapshot);
      } catch (cause) {
        return {
          content: [
            {
              type: "text" as const,
              text: `OpenCode Go usage is unavailable: ${messageOf(cause)}`,
            },
          ],
          isError: true,
        };
      }
    },
  });

  bb.onDispose(() => {
    cache = null;
    preferred = null;
    bb.log.info("disposed");
  });
}
