import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { SOL_ROUTE } from "../../../src/route.ts";
import {
  codingRouteLimits,
  createRouteModels,
  openRouteAdmission,
} from "../../../src/coding.ts";
import {
  openEndpoint,
  tokenCommand,
  sse,
  created,
  messageItem,
  completed,
} from "./fixture.ts";

const root = () => mkdtempSync(join(tmpdir(), "coding-route-admission-"));
const ok = (id: string) =>
  sse([
    created(id),
    ...messageItem(0, `message-${id}`, "final_answer", "fixture response"),
    completed(id),
  ]);

test("deadline extension, cancellation, route change, expiry and persistence failure", async () => {
  const path = root();
  const file = join(path, "route-admission.json");
  try {
    const admission = openRouteAdmission({
      path: file,
      route: SOL_ROUTE,
      auth: { tokenCommand: "/fixture/lease" },
    });
    admission.observe("0.1", Date.now());
    const started = Date.now();
    const waiting = admission.wait();
    await Bun.sleep(20);
    admission.observe("0.2", Date.now());
    admission.observe(null, Date.now());
    admission.observe("0.01", Date.now());
    await waiting;
    expect(Date.now() - started).toBeGreaterThanOrEqual(210);
    await openRouteAdmission({
      path: file,
      route: SOL_ROUTE,
      auth: { tokenCommand: "/fixture/lease" },
    }).wait(AbortSignal.timeout(20));
    admission.observe("60", Date.now());
    await expect(admission.wait(AbortSignal.timeout(20))).rejects.toThrow();
    const other = openRouteAdmission({
      path: file,
      route: { ...SOL_ROUTE, model: "another-model" },
      auth: { tokenCommand: "/fixture/lease" },
    });
    await other.wait(AbortSignal.timeout(20));
    const restored = openRouteAdmission({
      path: file,
      route: SOL_ROUTE,
      auth: { tokenCommand: "/fixture/lease" },
    });
    await expect(restored.wait(AbortSignal.timeout(20))).rejects.toThrow();
    writeFileSync(file, "malformed");
    expect(() =>
      openRouteAdmission({ path: file, route: SOL_ROUTE }),
    ).toThrow();
    const unavailable = openRouteAdmission({
      path: join(path, "missing/state.json"),
      route: SOL_ROUTE,
    });
    expect(() => unavailable.observe("30", Date.now())).toThrow("persisted");
    await expect(unavailable.wait()).rejects.toThrow("persistence failed");
    mkdirSync(join(path, "missing"));
    await expect(unavailable.wait()).rejects.toThrow("persistence failed");
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("admission precedes the credential owner, including a cancelled call", async () => {
  const path = root();
  const requests: { path: string; authorization: string | null; at: number }[] =
    [];
  try {
    const token = tokenCommand(path, "lease");
    const heldAt = Date.now();
    const admittedAt = heldAt + 2_000;
    const auth = { tokenCommand: token.path };
    const admission = openRouteAdmission({
      path: join(path, "route-admission.json"),
      route: SOL_ROUTE,
      auth,
    });
    admission.observe("2", heldAt);
    const transport = {
      auth,
      admission,
      fetch: Object.assign(
        async (...args: Parameters<typeof fetch>) => {
          const request = new Request(...args);
          requests.push({
            path: new URL(request.url).pathname,
            authorization: request.headers.get("authorization"),
            at: Date.now(),
          });
          return Response.json({ models: [] });
        },
        { preconnect: fetch.preconnect },
      ),
    };
    const opening = codingRouteLimits(SOL_ROUTE, transport, () => {});
    const models = createRouteModels({
      ...transport,
      route: SOL_ROUTE,
      credentialInspection: "ephemeral",
      capture: () => {},
      runId: "coding-route-proof",
      sessionAffinity: "coding-route-proof",
      purpose: "caption",
      conversationId: ROOT_CONVERSATION_ID,
    });
    const result = await models.completeSimple(
      models.getModel("openai", SOL_ROUTE.model)!,
      {
        messages: [
          {
            role: "user",
            content: "wait before leasing",
            timestamp: Date.now(),
          },
        ],
      },
      { signal: AbortSignal.timeout(30) },
    );
    const duringHold = {
      stopReason: result.stopReason,
      tokenLeases: token.runs(),
      requests: requests.length,
    };
    await opening;
    const modelListAfterMs = requests[0] && requests[0].at - heldAt;
    console.log(
      "ROUTE_AUTH_ORDER",
      JSON.stringify({ duringHold, modelListAfterMs }),
    );
    expect(duringHold).toEqual({
      stopReason: "aborted",
      tokenLeases: 0,
      requests: 0,
    });
    expect(token.runs()).toBe(1);
    expect(requests).toEqual([
      {
        path: "/v1/models",
        authorization: "Bearer tok-1",
        at: expect.any(Number),
      },
    ]);
    expect(modelListAfterMs).toBeGreaterThanOrEqual(2_000);
    expect(statSync(`${token.path}.count`).mtimeMs).toBeGreaterThanOrEqual(
      admittedAt,
    );
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("an access lease that expires during a newly observed floor is renewed by the credential owner", async () => {
  const path = root();
  const endpoint = openEndpoint();
  const command = join(path, "short-lease");
  const count = join(path, "lease-count");
  const leases = join(path, "leases.jsonl");
  const timeline: Array<{ event: string; at: number }> = [];
  const capture: Array<unknown> = [];
  writeFileSync(count, "0");
  writeFileSync(
    command,
    `#!${process.execPath}\nimport { appendFileSync, readFileSync, writeFileSync } from "node:fs";\nconst count = ${JSON.stringify(count)};\nconst run = Number(readFileSync(count, "utf8")) + 1;\nwriteFileSync(count, String(run));\nconst emittedAt = Date.now();\nconst expiresAt = emittedAt + (run === 1 ? 250 : 3600000);\nappendFileSync(${JSON.stringify(leases)}, JSON.stringify({ run, emittedAt, expiresAt }) + "\\n");\nconsole.log(JSON.stringify({ access_token: "token-" + run, expires_at: expiresAt }));\n`,
    { mode: 0o700 },
  );
  const auth = { tokenCommand: command };
  const admission = openRouteAdmission({
    path: join(path, "route-admission.json"),
    route: SOL_ROUTE,
    auth,
  });
  let waits = 0;
  let floor = 0;
  endpoint.respond((request) => {
    timeline.push({ event: "http.received", at: Date.now() });
    expect(request.headers.get("authorization")).toBe("Bearer token-2");
    expect(Date.now()).toBeGreaterThanOrEqual(floor);
    return ok("renewed-token");
  });
  try {
    const models = createRouteModels({
      credentialInspection: "ephemeral" as const,
      route: SOL_ROUTE,
      auth,
      admission: {
        observe: admission.observe,
        async wait(signal) {
          const current = ++waits;
          timeline.push({
            event: `admission.${current}.enter`,
            at: Date.now(),
          });
          if (current === 2) {
            // This wait follows a valid lease and precedes the actual HTTP request.
            expect(readFileSync(count, "utf8").trim()).toBe("1");
            const now = Date.now();
            floor = now + 1500;
            admission.observe("1.5", now);
            timeline.push({ event: "floor.observed", at: now });
          }
          await admission.wait(signal);
          timeline.push({ event: `admission.${current}.exit`, at: Date.now() });
        },
      },
      fetch: endpoint.fetch,
      capture: (event) => capture.push(event),
      runId: "lease-race",
      sessionAffinity: "lease-race",
      stallLimits: { quietMs: 1000, reasoningMs: 1000 },
    });
    const result = await models.completeSimple(
      models.getModel("openai", SOL_ROUTE.model)!,
      {
        messages: [
          { role: "user", content: "renew after floor", timestamp: Date.now() },
        ],
      },
    );
    console.log(
      "ROUTE_LEASE_RENEWAL",
      JSON.stringify({
        timeline,
        leases: readFileSync(leases, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
        result,
        capture,
        requests: endpoint.received.map((request) => ({
          path: request.path,
          authorization: request.headers.get("authorization"),
          body: request.body,
        })),
      }),
    );
    expect(result.stopReason).toBe("stop");
    expect(readFileSync(count, "utf8").trim()).toBe("2");
    expect(endpoint.received).toHaveLength(1);
  } finally {
    endpoint.stop();
    rmSync(path, { recursive: true, force: true });
  }
});
