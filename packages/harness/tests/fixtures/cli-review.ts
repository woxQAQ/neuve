import { createModels } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import { writeFileSync } from "node:fs";
import { settingsRoute } from "../../src/request.ts";
import { settingsPath } from "../../src/settings.ts";
import { credentialPresent } from "../../src/route-provider.ts";
import { createAgentRouteProvider } from "../../src/pi/providers/agent-route-provider.ts";
import type { AgentRouteMode } from "../../src/pi/contracts.ts";
import type { ModelCaptureEvent } from "../../src/pi/capture/types.ts";
import { schema } from "../pi/providers/fixture.ts";

const route = settingsRoute();
const captured: ModelCaptureEvent[] = [];
const models = createModels();
const logicalProvider = "review.frame";
let mode: AgentRouteMode = { kind: "normal" };
models.setProvider(
  createAgentRouteProvider({
    credentialInspection: "ephemeral",
    capture: (event) => captured.push(event),
    logicalProvider,
    route,
    readBinding: async () => ({
      runId: "run-1",
      stage: "frame",
      agent: "frame",
      conversationId: 7 as ConversationId,
      logicalProvider,
      physicalProvider: route.provider,
      physicalModel: route.model,
      mode,
    }),
  }),
);
const model = models.getModel(logicalProvider, route.model)!;
const ready = credentialPresent(route);
const ask = (content: string, signal?: AbortSignal) =>
  models.complete(
    model,
    {
      systemPrompt: "Review.",
      messages: [{ role: "user", content, timestamp: 1 }],
      tools: [
        {
          name: "read",
          description: "Read.",
          parameters: schema({ type: "object" }),
        },
      ],
    },
    signal ? { signal } : {},
  );
const first = await ask("read the change");
mode = { kind: "final", schema: { type: "object" } };
const final = await ask("finish");
const badTool = await ask("bad tool");
const wrong = await ask("wrong model");
const invalid = await ask("missing counts");
const failed = await ask("fail");
const cancelled = await ask("hang", AbortSignal.timeout(250));
writeFileSync(settingsPath(), JSON.stringify({ version: 1 }));
const stale = await ask("changed settings");
console.log(
  JSON.stringify({
    route,
    ready,
    first,
    final,
    badTool,
    wrong,
    invalid,
    failed,
    cancelled,
    stale,
    captured,
  }),
);
