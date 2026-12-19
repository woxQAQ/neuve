// Exercise the exit codes and single stderr document through the CLI entry point.
import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { markSetUp } from "./fixtures/set-up.ts";

const run = (directory: string, args: string[]) => {
  const child = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dirname, "../src/cli.ts"),
      ...args,
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        GIT_CEILING_DIRECTORIES: dirname(directory),
        HOME: directory,
        ANTHROPIC_API_KEY: "",
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    },
  );
  return {
    code: child.exitCode,
    stderr: child.stderr.toString(),
    stdout: child.stdout.toString(),
  };
};

const document = (stderr: string) => {
  expect(stderr.split("\n")).toHaveLength(2);
  return JSON.parse(stderr);
};

test("neuve distinguishes invalid syntax from unavailable repositories and revisions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "neuve-failure-"));
  try {
    const typo = run(directory, ["reivew", "--json"]);
    expect(typo.code).toBe(2);
    expect(typo.stdout).toBe("");
    expect(document(typo.stderr)).toEqual({
      status: "error",
      class: "usage",
      reason: "unknown_command",
      message: "Unknown command. Did you mean 'review'?",
      next: [
        {
          command: "neuve --help",
          argv: ["neuve", "--help"],
          when: "For usage",
        },
      ],
    });
    const subcommandTypo = run(directory, ["review", "shwo", "--json"]);
    expect({
      code: subcommandTypo.code,
      ...document(subcommandTypo.stderr),
    }).toMatchObject({
      code: 2,
      status: "error",
      class: "usage",
      reason: "unknown_command",
      message: "Unknown command. Did you mean 'show'?",
    });
    const malformed = run(directory, ["review", "notarange", "--json"]);
    expect(malformed.code).toBe(2);
    expect(document(malformed.stderr)).toEqual({
      status: "error",
      class: "usage",
      reason: "invalid_arguments",
      message: "neuve review needs a range: <base>..<head>",
    });
    const job = run(directory, ["jobs", "inspect", "abc", "--json"]);
    expect(job.code).toBe(2);
    expect(document(job.stderr)).toEqual({
      status: "error",
      class: "usage",
      reason: "invalid_arguments",
      message: "Job ID takes a positive integer.",
    });

    const query = [
      "query",
      "--revision",
      "abcdef0",
      "--question",
      "Read the revision",
      "--json",
    ];
    const notGit = run(directory, [...query, "--repo", directory]);
    expect(notGit.code).toBe(1);
    expect(document(notGit.stderr)).toEqual({
      status: "error",
      class: "refused",
      reason: "not_a_repository",
      message: "--repo must name a folder inside a Git repository.",
    });
    const noDefaultRepository = run(directory, query);
    expect(noDefaultRepository.code).toBe(1);
    expect(document(noDefaultRepository.stderr)).toMatchObject({
      class: "refused",
      reason: "not_a_repository",
    });

    expect(Bun.spawnSync(["git", "init", "-q", directory]).exitCode).toBe(0);
    const missing = run(directory, [...query, "--repo", directory]);
    expect(missing.code).toBe(1);
    expect(missing.stdout).toBe("");
    expect(document(missing.stderr)).toEqual({
      status: "error",
      class: "refused",
      reason: "revision_not_found",
      message: "The revision names no commit in this repository.",
    });

    await markSetUp(directory);
    const review = run(directory, [
      "review",
      "nosuch..HEAD",
      "--repo",
      directory,
      "--json",
    ]);
    expect(review.code).toBe(1);
    expect(review.stdout).toBe("");
    expect(document(review.stderr)).toEqual({
      status: "error",
      class: "refused",
      reason: "revision_not_found",
      message:
        "The range's base names no commit in this repository.\nThe range's head names no commit in this repository.",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("review refuses without setup and admits the same range after setup", async () => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "review setup-")),
  );
  try {
    const git = (args: string[]) =>
      Bun.spawnSync(["git", ...args], {
        cwd: directory,
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: dirname(directory),
          HOME: directory,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      });
    expect(git(["rev-parse", "--git-dir"]).exitCode).not.toBe(0);
    const args = [
      "review",
      "HEAD~1..HEAD",
      "--detach",
      "--json",
      "--route",
      "anthropic",
    ];
    const outside = run(directory, args);
    expect(outside.code).toBe(1);
    expect(document(outside.stderr)).toEqual({
      status: "error",
      class: "refused",
      reason: "not_a_repository",
      message: "--repo must name a folder inside a Git repository.",
    });
    expect(git(["init", "-q"]).exitCode).toBe(0);
    for (const message of ["base", "head"])
      expect(
        git([
          "-c",
          "user.name=Review Test",
          "-c",
          "user.email=review@example.test",
          "commit",
          "--allow-empty",
          "--no-gpg-sign",
          "-qm",
          message,
        ]).exitCode,
      ).toBe(0);
    const unconfigured = run(directory, args);
    expect(unconfigured.code).toBe(1);
    expect(unconfigured.stdout).toBe("");
    expect(document(unconfigured.stderr)).toEqual({
      status: "error",
      class: "refused",
      reason: "setup_required",
      message: `Neuve isn't set up in ${directory}.`,
      next: [
        {
          command: `neuve setup --repo '${directory}'`,
          argv: ["neuve", "setup", "--repo", directory],
          when: "To set up the repository",
        },
      ],
    });
    await markSetUp(directory);
    const review = run(directory, args);
    expect(review.code, review.stderr).toBe(0);
    expect(review.stdout).toMatch(
      /job \d+ review\.run \(waiting\), run [A-Z0-9]{26}/,
    );
    const history = run(directory, [
      "records",
      "history",
      "--kind",
      "review.requested@1",
      "--json",
    ]);
    expect(history.code, history.stderr).toBe(0);
    expect(JSON.parse(history.stdout)).toMatchObject([
      { event: { kind: "review.requested@1" } },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
