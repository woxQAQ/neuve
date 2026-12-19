import { execFile } from "node:child_process";
import { delimiter, isAbsolute } from "node:path";
import { z } from "zod";
import { SharedWork } from "@neuve/records-core/shared-work";
import { findProgram } from "@neuve/runtime";
import { LocalCliConfig, piIsolationArgs } from "@neuve/runtime/routing-store";
import type {
  PiCatalog,
  LocalCliView,
  PiModel,
} from "@neuve/runtime/routing-store";
import { routingVersion } from "@neuve/runtime/routing";
import { localCli } from "./settings-file.ts";

export class PiUnavailable extends Error {}

const lookups = new SharedWork<PiCatalog>();
const identity = z.object({
  provider: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[^-\p{Cc}][^\p{Cc}]*$/u),
  id: LocalCliConfig.shape.model,
});
// Full Pi records can contain provider headers. Only project the fields needed by the picker.
const model = identity.extend({
  contextWindow: LocalCliConfig.shape.window.min(2),
  maxTokens: z.int().positive(),
});
const reply = z.object({
  type: z.literal("response"),
  success: z.literal(true),
  command: z.enum(["get_state", "get_available_models"]),
  data: z.object({
    model: z.unknown().optional(),
    models: z.array(z.unknown()).optional(),
  }),
});

/** One offline Pi session answers both queries. No prompt, browser arguments or saved command is run. */
async function discover(
  program: string,
  signal: AbortSignal,
): Promise<PiCatalog> {
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      program,
      ["--mode", "rpc", ...piIsolationArgs],
      {
        cwd: "/",
        signal,
        timeout: 10_000,
        killSignal: "SIGKILL",
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on("error", () => child.kill("SIGKILL"));
    child.stdin?.end('{"type":"get_state"}\n{"type":"get_available_models"}\n');
  }).catch(() => {
    throw new PiUnavailable(
      "Pi could not list models. Check that pi --mode rpc works on this host.",
    );
  });
  let current: z.infer<typeof identity> | undefined;
  let rows: unknown[] | undefined;
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const result = reply.safeParse(record);
    if (!result.success) continue;
    const { command, data } = result.data;
    if (command === "get_state") current = identity.safeParse(data.model).data;
    else rows = data.models;
  }
  if (!rows)
    throw new PiUnavailable(
      "Pi did not return its model list. Check the installed Pi version.",
    );
  const models = rows.flatMap((row) => {
    const checked = model.safeParse(row);
    if (!checked.success) return [];
    const item = checked.data;
    return [
      {
        ...item,
        current: current?.provider === item.provider && current.id === item.id,
      },
    ];
  });
  if (rows.length && !models.length)
    throw new PiUnavailable(
      "Pi returned no models with usable IDs and token limits.",
    );
  return { program, models };
}

/** Use the host's PATH. A workspace-relative entry must never supply the discovery program. */
export async function piCatalog(signal?: AbortSignal): Promise<PiCatalog> {
  const path = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => isAbsolute(dir) && !dir.endsWith("/node_modules/.bin"))
    .join(delimiter);
  const program = path && findProgram("pi", undefined, path);
  if (!program || !isAbsolute(program))
    throw new PiUnavailable(
      "Pi was not found on this host. Add pi to PATH and restart Neuve.",
    );
  const { outcome } = await lookups.run({
    scope: "routing-pi-models",
    key: program,
    ...(signal && { signal }),
    run: async (shared) => ({
      kind: "succeeded",
      value: await discover(program, shared),
    }),
  });
  if (outcome.kind === "failed") throw outcome.error;
  return outcome.value;
}

const choice = (program: string, model: PiModel) => ({
  format: "pi" as const,
  program,
  args: ["--provider", model.provider],
  model: model.id,
  window: model.contextWindow,
  maxOutputTokens: Math.min(
    model.maxTokens,
    Math.floor(model.contextWindow / 2),
  ),
});

function picker(view: LocalCliView, catalog: PiCatalog) {
  const { cli, route, version } = view;
  const args = cli?.args ?? [];
  const index = args.indexOf("--provider");
  const provider = index < 0 ? undefined : args[index + 1];
  const saved = cli?.format === "pi" ? cli.model : undefined;
  const models = catalog.models.map((model) => {
    const config = choice(catalog.program, model);
    return {
      key: routingVersion(config),
      provider: model.provider,
      id: model.id,
      current: model.current,
      window: config.window,
      output: config.maxOutputTokens,
    };
  });
  const matches = models.filter(
    (m) => m.id === saved && (!provider || m.provider === provider),
  );
  const selected = saved
    ? matches.length === 1
      ? matches[0]
      : undefined
    : (models.find((m) => m.current) ??
      (models.length === 1 ? models[0] : undefined));
  return {
    version,
    route,
    program: catalog.program,
    models,
    selected: selected?.key ?? null,
    saved: saved ?? null,
    replace:
      !!cli &&
      (cli.format !== "pi" ||
        cli.program !== catalog.program ||
        args.length > (index < 0 ? 0 : 2)),
  };
}

type Picker = ReturnType<typeof picker>;
const saves = new SharedWork<{ key: string; view: Picker }>();
const stale =
  "The settings or Pi models changed. Refresh models before saving again.";

/** Only a choice from a fresh host catalog can become the desk's review default. */
export async function reviewPi(
  edit?: { version: string; key: string },
  signal?: AbortSignal,
) {
  const current = await localCli();
  if (current.managed)
    throw new PiUnavailable("An administrator manages routing.");
  if (current.localOnly)
    throw new PiUnavailable(
      "Pi can call remote services. This policy requires local inference.",
    );
  if (!edit) return picker(current, await piCatalog(signal));
  if (edit.version !== current.version) throw new PiUnavailable(stale);
  const { outcome } = await saves.run({
    scope: "review-pi",
    key: edit.version,
    ...(signal && { signal }),
    run: async (shared) => {
      const catalog = await piCatalog(shared);
      const cli = catalog.models
        .map((m) => choice(catalog.program, m))
        .find((c) => routingVersion(c) === edit.key);
      if (!cli) throw new PiUnavailable(stale);
      const saved = await localCli(
        { version: edit.version, cli, route: "cli" },
        shared,
      );
      return {
        kind: "succeeded",
        value: { key: edit.key, view: picker(saved, catalog) },
      };
    },
  });
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.value.key !== edit.key) throw new PiUnavailable(stale);
  return outcome.value.view;
}
