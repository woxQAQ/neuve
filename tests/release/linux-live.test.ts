// A successful CLI exit can still leave an incomplete review.
// These tests exercise the fixture and acceptance rules and never invoke a provider.
import { expect, test } from "bun:test";
import { removeScratch, scratchDirectory } from "./release-fixture";
import { completedReview, disposableProject } from "./linux-live";

test("the disposable project has two distinct revisions", async () => {
  const root = await scratchDirectory();
  try {
    const { project, base, head } = await disposableProject(root);
    const diff = Bun.spawnSync(["git", "diff", "--name-only", base, head], {
      cwd: project,
    });
    expect(diff.stdout.toString().trim()).toBe("increment.js");
  } finally {
    await removeScratch(root);
  }
});

test("the live command requires explicit opt-in and refuses CI", () => {
  for (const args of [[], ["--live", "a".repeat(40)]]) {
    const child = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        import.meta.dir + "/linux-live.ts",
        ...args,
      ],
      {
        env: args.length ? { CI: "true" } : {},
      },
    );
    expect(child.exitCode).toBe(1);
    expect(child.stdout.toString()).toBe("");
    expect(child.stderr.toString()).toContain("failed at opt-in");
  }
});

test("a live review requires a completed model receipt and a full packet for this range", () => {
  const runId = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const receipt = {
    type: "receipt",
    runId,
    outcome: "completed",
    range: { baseOid: "base", headOid: "head" },
    route: {
      model: "model",
      provider: "openai",
      credentialSource: "neuve-sign-in",
    },
    stages: [{ status: "computed" }],
    totals: { modelCalls: 2, usage: { output: 100 } },
    packet: { complete: true, counts: { units: 1 } },
    captures: { private: "omit" },
  };
  const read = (value: unknown) =>
    completedReview(value, "base", "head", "model");
  expect(read(receipt)).toEqual({
    runId,
    outcome: "completed",
    units: 1,
    modelCalls: 2,
    outputTokens: 100,
  });
  expect(() => read({ runId, receipt: null })).toThrow();
  for (const change of [
    { outcome: "timed-out" },
    { range: { ...receipt.range, headOid: "other" } },
    { route: { ...receipt.route, model: "other" } },
    { stubSettings: {} },
    { stages: [{ status: "stub" }] },
    { totals: { ...receipt.totals, modelCalls: 0 } },
    { packet: null },
    { packet: { ...receipt.packet, complete: false } },
    { packet: { complete: true, counts: { units: 0 } } },
  ])
    expect(() => read({ ...receipt, ...change })).toThrow();
});
