// Run explicitly on a signed-in Linux host. Only the installed release may start a model.
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { releaseSchema } from "../../apps/neuve-cli/src/release-metadata";
import { SOL_ROUTE } from "../../packages/harness/src/route";
import { TARGET } from "./release-fixture";

const positive = z.int().positive();

export function completedReview(
  value: unknown,
  base: string,
  head: string,
  model: string,
) {
  const receipt = z
    .object({
      type: z.literal("receipt"),
      runId: z.ulid(),
      range: z.object({ baseOid: z.literal(base), headOid: z.literal(head) }),
      route: z.object({
        provider: z.literal("openai"),
        credentialSource: z.literal("neuve-sign-in"),
        model: z.literal(model),
      }),
      outcome: z.literal("completed"),
      stubSettings: z.never().optional(),
      stages: z
        .array(z.object({ status: z.enum(["computed", "reused"]) }))
        .nonempty(),
      totals: z.object({
        modelCalls: positive,
        usage: z.object({ output: positive }),
      }),
      packet: z.object({
        complete: z.literal(true),
        counts: z.object({ units: positive }),
      }),
    })
    .parse(value);
  return {
    runId: receipt.runId,
    outcome: receipt.outcome,
    units: receipt.packet.counts.units,
    modelCalls: receipt.totals.modelCalls,
    outputTokens: receipt.totals.usage.output,
  };
}

function run(cwd: string, command: string[], environment: NodeJS.ProcessEnv) {
  const child = Bun.spawnSync(command, {
    cwd,
    env: environment,
    stdin: "ignore",
    stderr: "ignore",
    stdout: "pipe",
    timeout: command[1] === "review" ? 900_000 : 180_000,
  });
  if (!child.success) throw new Error();
  return child.stdout.toString().trim();
}

export async function disposableProject(root: string) {
  const seed = join(root, "seed"),
    project = join(root, "project");

  const git = (...args: string[]) =>
    run(root, ["git", ...args], {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    });
  git("init", "-q", "-b", "main", seed);
  const commitFile = async (dir: string, amount: number) => {
    await writeFile(
      join(dir, "increment.js"),
      `export const increment = n => n + ${amount};\n`,
    );
    git("-C", dir, "add", "increment.js");
    git(
      "-C",
      dir,
      "-c",
      "user.name=Release",
      "-c",
      "user.email=release@example.test",
      "commit",
      "-qm",
      "Set increment",
    );
    return git("-C", dir, "rev-parse", "HEAD");
  };
  const base = await commitFile(seed, 0);
  git("clone", "-q", seed, project);
  const head = await commitFile(project, 1);

  return { project, base, head };
}

async function matchLogs(
  project: string,
  review: ReturnType<typeof completedReview>,
  model: string,
  pid: number,
) {
  const store = join(project, ".git/neuve");
  const log = await readFile(join(store, "worker.log"), "utf8");
  const telemetry = await readFile(
    join(store, "run-logs", review.runId + ".jsonl"),
    "utf8",
  );
  if (
    !log
      .split("\n")
      .some(
        (line) =>
          line.includes(`worker[${pid}]`) &&
          line.includes(
            `run ${review.runId}: completed; ${review.modelCalls} model call(s)`,
          ),
      ) ||
    !telemetry
      .trim()
      .split("\n")
      .some((line) => {
        const event = JSON.parse(line);
        return (
          event.type === "model.call" &&
          event.model === model &&
          event.refused === false &&
          ["stop", "toolUse"].includes(event.finishReason)
        );
      })
  )
    throw new Error();
}

let step = "opt-in (requires --live <release commit> outside CI on Linux)";
async function live() {
  const [flag, expected, ...extra] = process.argv.slice(2);
  if (
    flag !== "--live" ||
    !expected ||
    extra.length ||
    process.env.CI ||
    process.env.GITHUB_ACTIONS ||
    process.platform !== "linux" ||
    process.env.NEUVE_DEV_STUBS
  )
    throw new Error();
  step = "installed Linux release and source revision";
  const installed = Bun.which("neuve");
  if (!installed) throw new Error();
  const cli = await realpath(installed);
  const lib = join(dirname(cli), "../lib/neuve");
  const { version, target, commit, dirty, graphRevision, cliSha256 } =
    releaseSchema.parse(await Bun.file(join(lib, "release.json")).json());
  if (
    target !== TARGET ||
    dirty ||
    commit !== expected ||
    !graphRevision ||
    new Bun.CryptoHasher("sha256")
      .update(await Bun.file(cli).arrayBuffer())
      .digest("hex") !== cliSha256
  )
    throw new Error();

  const root = await mkdtemp("/tmp/n-");
  const env = {
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    USER: process.env.USER,
    PATH: `${dirname(cli)}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    NEUVE_RECORDS_REGISTRY: join(root, "repositories.json"),
    NEUVE_BUDGET_DIRECTORY: join(root, "budget"),
  };

  try {
    step = "disposable repository";
    const { project, base, head } = await disposableProject(root);
    const neuve = (...args: string[]) => run(project, [cli, ...args], env);
    step = "installed version and existing Neuve ChatGPT sign-in";
    if (neuve("--version") !== `neuve ${version}`) throw new Error();
    z.object({ signedIn: z.literal(true), planUsage: z.literal(true) }).parse(
      JSON.parse(neuve("auth", "status", "openai", "--json")),
    );
    step = "setup";
    try {
      neuve("setup", "--agents", "none", "--no-skills");
      const { model } = SOL_ROUTE;
      step = "completed Neuve review";
      const range = `${base}..${head}`;
      neuve("review", range, "--route", "openai");
      const review = completedReview(
        JSON.parse(neuve("review", "show", range, "--json")),
        base,
        head,
        model,
      );
      step = "worker version, completion log and model telemetry";
      const { worker } = JSON.parse(neuve("worker", "status", "--json"));
      if (worker?.version !== version) throw new Error();
      await matchLogs(project, review, model, positive.parse(worker.pid));
      return {
        version,
        target,
        commit,
        graphRevision,
        cliSha256,
        model,
        base,
        head,
        review,
        workerVersion: version,
        workerLogMatched: true,
        modelCallObserved: true,
        at: new Date().toISOString(),
      };
    } finally {
      neuve("worker", "stop");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await live()));
  } catch {
    // CLI diagnostics, raw receipts and validation errors can contain private data.
    console.error(`Linux live check failed at ${step}.`);
    process.exitCode = 1;
  }
}
