import { accessSync, constants, statSync } from "node:fs";
import { Option } from "effect";
import { routingVersion } from "@neuve/runtime/routing";
import { readSettings, type Settings } from "./settings.ts";
import type { CliRouteConfig } from "./route.ts";

export type CliSettings = NonNullable<NonNullable<Settings["review"]>["cli"]>;

export function cliRoute(settings: Option.Option<Settings>): CliRouteConfig {
  const cli = Option.getOrUndefined(settings)?.review?.cli;
  if (!cli)
    throw new Error(
      "Configure review.cli with neuve settings before selecting the cli route.",
    );
  return {
    provider: "cli",
    fingerprint: routingVersion(cli),
    model: cli.model,
    window: cli.window,
    maxOutputTokens: cli.maxOutputTokens,
    effort: "off",
    price: null,
  };
}

/** A stored request can identify a command but can never supply one to the worker. */
export function cliProgram(
  route: CliRouteConfig,
  settings = readSettings(),
): CliSettings {
  const cli = Option.getOrUndefined(settings)?.review?.cli;
  if (
    !cli ||
    route.fingerprint !== routingVersion(cli) ||
    route.model !== cli.model ||
    route.window !== cli.window ||
    route.maxOutputTokens !== cli.maxOutputTokens
  )
    throw new Error(
      "The local agent CLI configuration changed or was removed. Start new work with the current settings.",
    );
  if (!cliExecutable(cli))
    throw new Error("The program in review.cli is missing or not executable.");
  return cli;
}

/** Check executability without running a program or making a model request. */
export function cliExecutable(cli: CliSettings) {
  try {
    accessSync(cli.program, constants.X_OK);
    return statSync(cli.program).isFile();
  } catch {
    // OS errors can include the configured path.
    return false;
  }
}

export function cliAvailable(route: CliRouteConfig) {
  try {
    cliProgram(route);
    return true;
  } catch {
    return false;
  }
}
