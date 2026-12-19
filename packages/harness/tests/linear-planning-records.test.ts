import { expect, test } from "bun:test";
import { writeFile, mkdir, mkdtemp, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { RecordEvent } from "@neuve/records-schema";
import { SqlClient } from "effect/sql/SqlClient";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import {
  Blobs,
  Computations,
  JobQueue,
  Log,
  Store,
  storeLocationIn,
  mintUlid,
} from "@neuve/records-core";
import { reviewRepository } from "./fixtures/review-repository.ts";
import { IntegrationServer } from "../src/integrations";
import { requestReview } from "../src/request";
import { reviewSnapshot, freezeSnapshot, isFrozen } from "../src/scope";
import { mcpClientsLayer } from "../src/mcp-client";

test("a stored scope selection is fetched into Records once and its cycle accepts no other", async () => {
  const definition = IntegrationServer.parse({
    transport: {
      type: "stdio",
      command: process.execPath,
      args: [join(import.meta.dir, "fixtures", "linear-planning-server.ts")],
    },
    variables: [],
    tools: ["read_issue"],
    identifiers: {},
    fetch: { tool: "read_issue", argument: "id", keyPrefixes: ["NEU"] },
  });
  const integrations = {
    status: "configured" as const,
    path: "fixture",
    file: { version: 1 as const, servers: { linear: definition } },
  };
  const repository = await mkdtemp(join(tmpdir(), "neuve-linear-"));
  try {
    const git = reviewRepository(repository);
    const base = git("rev-parse", "HEAD~1");
    const head = git("rev-parse", "HEAD");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--allow-empty",
      "--no-gpg-sign",
      "-qm",
      "Second range",
    );
    const nextHead = git("rev-parse", "HEAD");
    const location = storeLocationIn(
      join(repository, ".git", "isolated-records"),
    );
    const scopeSource = { server: "linear", item: "NEU-59", workspace: null };
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* Store.prepareForWrite;
        const args = {
          repository,
          location,
          range: `${base}..${head}`,
          requester: { _tag: "Unresolved" as const },
          deadline: undefined,
        };
        const old = yield* requestReview({
          ...args,
          range: `${head}..${nextHead}`,
        });
        const oldOpened = yield* Log.history({
          kind: "cycle.opened@1",
          cycleId: old.cycleId,
        });
        const cycleId = mintUlid();
        const range = { baseRef: base, baseOid: base, headOid: head };
        const opening = {
          ...oldOpened[0]!.event,
          id: mintUlid(),
          idempotencyKey: `cycle:${cycleId}`,
          attribution: { cycleId, range },
        };
        yield* Log.append([
          RecordEvent.parse({
            ...opening,
            id: mintUlid(),
            kind: "cycle.scope-selected@1",
            idempotencyKey: `cycle.scope-selected:${cycleId}`,
            payload: scopeSource,
          }),
          RecordEvent.parse(opening),
        ]);
        const selected = yield* Log.history({
          kind: "cycle.scope-selected@1",
          cycleId,
        });
        const opened = yield* Log.history({
          kind: "cycle.opened@1",
          cycleId,
        });
        const snapshot = yield* reviewSnapshot(
          {
            repository,
            location,
            cycleId,
            range,
            integrations,
          },
          undefined,
        );
        yield* freezeSnapshot(cycleId, []);
        const repeated = yield* reviewSnapshot(
          {
            repository,
            location,
            cycleId,
            range,
            integrations,
          },
          undefined,
        );
        const joined = yield* requestReview(args);
        const oldSelected = yield* Log.history({
          kind: "cycle.scope-selected@1",
          cycleId: old.cycleId,
        });
        const selectedEvent = selected[0]!.event;
        const late = yield* Effect.exit(
          Log.append([
            RecordEvent.parse({
              ...selectedEvent,
              id: mintUlid(),
              idempotencyKey: "late-selection",
              attribution: oldOpened[0]!.event.attribution,
            }),
          ]),
        );
        const duplicate = yield* Effect.exit(
          Log.append([
            RecordEvent.parse({
              ...selectedEvent,
              id: mintUlid(),
              idempotencyKey: "duplicate-selection",
            }),
          ]),
        );
        const rollbackCycle = mintUlid();
        const firstSelection = RecordEvent.parse({
          ...selectedEvent,
          id: mintUlid(),
          idempotencyKey: "rollback-first",
          attribution: { ...selectedEvent.attribution, cycleId: rollbackCycle },
        });
        const secondSelection = RecordEvent.parse({
          ...firstSelection,
          id: mintUlid(),
          idempotencyKey: "rollback-second",
        });
        const rollback = yield* Effect.exit(
          Log.append([firstSelection, secondSelection]),
        );
        const rolledBack = yield* Log.history({ cycleId: rollbackCycle });
        const sql = yield* SqlClient;
        const cycles = yield* sql<{
          n: number;
        }>`SELECT count(*) AS n FROM projection_cycles`;
        const batches = yield* sql<{
          n: number;
        }>`SELECT count(*) AS n FROM projection_batches`;
        return {
          cycleId,
          selected,
          opened,
          oldOpened,
          oldSelected,
          late,
          duplicate,
          rollback,
          rolledBack,
          snapshot: snapshot.value,
          repeated: repeated.status,
          joined,
          frozen: yield* isFrozen(cycleId),
          cycles,
          batches,
        };
      }).pipe(
        Effect.provide(mcpClientsLayer(integrations)),
        Effect.provide(
          Layer.mergeAll(
            JobQueue.layer,
            Computations.layer.pipe(Layer.provideMerge(Blobs.layer(location))),
          ),
        ),
        Effect.provide(Store.layer(location, { create: true })),
        Effect.provide(BunFileSystem.layer),
      ),
    );
    expect(result.selected[0]?.seq).toBeLessThan(result.opened[0]!.seq);
    expect(result.selected[0]?.event.payload).toEqual(scopeSource);
    expect(result.opened[0]?.event.payload).toEqual({});
    expect(result.snapshot.sources).toContainEqual(
      expect.objectContaining({
        kind: "ticket",
        status: "fetched",
        ref: expect.objectContaining({
          server: "linear",
          item: "NEU-59",
          found: "selected when the cycle opened",
        }),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        fetchedAt: expect.any(String),
      }),
    );
    expect(result.repeated).toBe("reused");
    expect(result.frozen).toBe(true);
    expect(result.joined.cycleId).toBe(result.cycleId);
    expect(result.late._tag).toBe("Failure");
    expect(result.duplicate._tag).toBe("Failure");
    expect(result.rollback._tag).toBe("Failure");
    expect(result.rolledBack).toEqual([]);
    expect(result.oldOpened[0]?.event.payload).toEqual({});
    expect(result.oldSelected).toEqual([]);
    expect(result.cycles).toEqual([{ n: 2 }]);
    expect(result.batches).toEqual([{ n: 0 }]);
    const evidence = process.env["NEUVE_PLANNING_EVIDENCE"];
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await writeFile(
        join(evidence, "records-runtime.json"),
        JSON.stringify(
          {
            events: [...result.selected, ...result.opened, ...result.oldOpened],
            snapshot: result.snapshot,
            reused: result.repeated,
            frozen: result.frozen,
            lateAppend: result.late._tag,
            duplicateAppend: result.duplicate._tag,
            atomicRollback: result.rollback._tag,
            rolledBack: result.rolledBack,
            projectionCycles: result.cycles,
            projectionBatches: result.batches,
          },
          null,
          2,
        ),
      );
      await cp(location.directory, join(evidence, "isolated-records"), {
        recursive: true,
      });
    }
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});
