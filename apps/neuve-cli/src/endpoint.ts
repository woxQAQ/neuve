import {
  normalizeContext,
  Type,
  type AssistantMessage,
  type Context,
  type OpenAICompletionsOptions,
  type StreamOptions,
} from "@earendil-works/pi-ai";
import * as completions from "@earendil-works/pi-ai/api/openai-completions";
import { z } from "zod";
import {
  Endpoint,
  EndpointUrl,
  endpointRef,
  loopback,
  policyModels,
  reviewReady,
  routingVersion,
  sameRoute,
} from "@neuve/runtime/routing";
import { usageFailure } from "@neuve/runtime/failure";
import {
  endpointFetch,
  endpointHeaders,
  endpointModel,
  endpointSchema,
  endpointTools,
  endpointUsage,
  routingSettings,
  writeRouting,
} from "@neuve/runtime/routing-store";

const chunk = z.looseObject({ model: z.string().trim().min(1).max(256) });
const names = z.object({
  data: z
    .array(
      z.object({
        id: z
          .string()
          .trim()
          .min(1)
          .max(256)
          .regex(/^[^\p{Cc}]+$/u),
        max_model_len: z.int().positive().optional().catch(undefined),
      }),
    )
    .max(4096),
});

async function listModels(baseUrl: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  const result = await fetch(baseUrl + "/models", {
    redirect: "error",
    credentials: "omit",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => undefined);
  if (!result?.ok)
    throw new Error(
      "Cannot list models. Check the URL or enter the model manually.",
    );
  const list = names.safeParse(await result.json().catch(() => null));
  if (!list.success)
    throw new Error(
      "Expected a list of model names. Enter the model manually.",
    );
  return list.data.data;
}

async function discover(baseUrl: string) {
  return [
    ...new Set((await listModels(baseUrl)).map((model) => model.id)),
  ].sort();
}

function observation() {
  const tools = endpointTools();
  const usage = endpointUsage();
  let modelId: string | undefined;
  let changed = false;
  return {
    usage,
    observe(data: unknown) {
      tools.observe(data);
      usage.observe(data);
      const parsed = chunk.safeParse(data);
      if (parsed.success) {
        modelId ??= parsed.data.model;
        if (modelId !== parsed.data.model) changed = true;
      }
    },
    get modelId() {
      return changed ? undefined : modelId;
    },
    problem: tools.problem,
  };
}

function optionsFor(
  endpoint: Endpoint,
  options: StreamOptions,
  effort?: "none",
): StreamOptions {
  return {
    ...options,
    apiKey: "keyless",
    headers: endpointHeaders(endpoint),
    fetch: endpointFetch(endpoint, fetch),
    maxRetries: 0,
    cacheRetention: "none",
    maxTokens: Math.min(
      options.maxTokens ?? endpoint.maxOutputTokens,
      endpoint.maxOutputTokens,
    ),
    async onPayload(payload, model) {
      const body = (await options.onPayload?.(payload, model)) ?? payload;
      if (
        body &&
        typeof body === "object" &&
        "tools" in body &&
        Array.isArray(body.tools)
      ) {
        for (const item of body.tools) {
          if (item.function?.parameters)
            item.function.parameters = endpointSchema(item.function.parameters);
        }
      }
      return effort ? { ...Object(body), reasoning_effort: effort } : body;
    },
  };
}

const question = (content: string) => ({
  role: "user" as const,
  content,
  timestamp: Date.now(),
});
const hasText = (message: AssistantMessage) =>
  message.stopReason === "stop" &&
  message.content.some((c) => c.type === "text" && c.text.trim());
const tool = {
  name: "echo",
  description: "Return the given value.",
  parameters: Type.Object({ value: Type.String() }),
};
const format = {
  type: "json_schema",
  json_schema: {
    name: "check",
    strict: true,
    schema: {
      type: "object",
      properties: { ok: { type: "boolean", enum: [true] } },
      required: ["ok"],
      additionalProperties: false,
    },
  },
};

/** Qualify the deployment with synthetic prompts before any repository content can reach it. */
async function probe(
  endpoint: Endpoint,
): Promise<NonNullable<Endpoint["verified"]>> {
  const deadline = AbortSignal.timeout(90_000);
  // The catalog is optional. vLLM advertises the deployed window, which can be below the training limit.
  const models = await listModels(endpoint.baseUrl, deadline).catch(() => []);
  if (deadline.aborted)
    throw new Error("Endpoint check cancelled or timed out.");
  for (const model of models) {
    if (
      model.id === endpoint.modelId &&
      model.max_model_len &&
      endpoint.contextWindow > model.max_model_len
    ) {
      throw new Error(
        "The server reports a context window of " +
          model.max_model_len +
          " tokens. Enter that limit or less.",
      );
    }
  }
  // A reasoning model can spend the whole small test allowance before answering. Only the synthetic
  // checks may try a different setting. Every capability must pass under the same wire options.
  const first = await qualify(endpoint, deadline);
  if (first.limited) {
    const retry = await qualify(endpoint, deadline, "none");
    if (retry.modelId && retry.modelId !== first.modelId)
      throw new Error("The server changed its model during the check.");
    if (retry.verified && (!first.verified?.tools || retry.verified.tools))
      return retry.verified;
  }
  if (!first.verified)
    throw new Error(
      "No complete streamed text reply. Check the endpoint, model and token limits.",
    );
  return first.verified;
}

async function qualify(
  endpoint: Endpoint,
  deadline: AbortSignal,
  effort?: "none",
) {
  const model = endpointModel(endpoint);
  let modelId: string | undefined;
  let measured = true;
  let limited = false;
  async function run(context: Context, options: OpenAICompletionsOptions = {}) {
    const seen = observation();
    const message = await completions
      .stream(model, normalizeContext(context), {
        ...optionsFor(
          endpoint,
          { ...options, signal: deadline, maxTokens: 192 },
          effort,
        ),
        onProviderStreamEvent: seen.observe,
      })
      .result();
    if (deadline.aborted)
      throw new Error("Endpoint check cancelled or timed out.");
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return;
    if (!seen.modelId || (modelId && modelId !== seen.modelId))
      throw new Error("The server did not consistently identify its model.");
    modelId = seen.modelId;
    limited ||=
      message.stopReason === "length" &&
      message.content.some((c) => c.type === "thinking");
    // Each successful probe asks for generated text or a tool call.
    measured &&=
      seen.usage.complete &&
      message.usage.output > 0 &&
      seen.usage.matches(message.usage);
    if (!seen.problem(message)) return message;
  }
  const text = await run({
    messages: [question("Reply with just the word OK.")],
  });
  if (!text || !hasText(text) || !modelId)
    return { limited, modelId, verified: undefined };
  const ask = question(
    'Call the echo tool exactly once with value "blue". Then reply with its returned value.',
  );
  const call = await run(
    { messages: [ask], tools: [tool] },
    { temperature: 0 },
  );
  const calls = call?.content.filter((part) => part.type === "toolCall");
  const action = calls?.[0];
  let tools = false;
  if (
    call?.stopReason === "toolUse" &&
    calls?.length === 1 &&
    action?.id &&
    action.name === "echo" &&
    action.arguments.value === "blue"
  ) {
    const result = await run(
      {
        tools: [tool],
        messages: [
          ask,
          call,
          {
            role: "toolResult",
            toolCallId: action.id,
            toolName: action.name,
            content: [{ type: "text", text: "blue" }],
            isError: false,
            timestamp: Date.now(),
          },
        ],
      },
      { temperature: 0 },
    );
    tools =
      !!result &&
      hasText(result) &&
      result.content.some(
        (c) => c.type === "text" && c.text.toLowerCase().includes("blue"),
      );
  }
  const final = await run(
    {
      messages: [
        question(
          "Return only a JSON object matching the supplied response schema.",
        ),
      ],
    },
    {
      onPayload: (body) => ({ ...Object(body), response_format: format }),
    },
  );
  let structured = false;
  if (
    final &&
    hasText(final) &&
    final.content.every((c) => c.type !== "toolCall")
  ) {
    const reply = final.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("");
    try {
      structured = z
        .strictObject({ ok: z.literal(true) })
        .safeParse(JSON.parse(reply)).success;
    } catch {
      /* Text alone cannot establish structured output support. */
    }
  }
  const verified = {
    at: new Date().toISOString(),
    tools,
    structured,
    usage: measured,
    modelId,
    ...(effort ? { reasoningEffort: effort } : {}),
  };
  return { limited, modelId, verified };
}

const HELP = `Usage:
  neuve routing list
  neuve routing discover <loopback-url>
  neuve routing connect <id> <loopback-url> <model> <revision> <context-window> <max-output-tokens>
  neuve routing remove <id>

Connect checks a keyless local Chat Completions server with synthetic prompts.
Use the API base URL including /v1. Pin the actual deployment revision.
Select it for a review with neuve review <base>..<head> --route endpoint:<id>.`;

export async function runRouting(args: readonly string[]) {
  const [command, id, baseUrl, modelId, revision, window, output] = args;
  if (command === "--help") {
    console.log(HELP);
    return 0;
  }
  const { config, managed } = routingSettings();
  const { endpoints, policy } = config;
  if (command === "list" && args.length === 1) {
    console.log(
      JSON.stringify(
        endpoints.map((e) => ({
          id: e.id,
          model: e.modelId,
          location: e.location,
          revision: e.revision,
          reviewReady: reviewReady(e),
        })),
      ),
    );
    return 0;
  }
  if (managed) throw new Error("An administrator manages routing.");
  if (command === "discover" && args.length === 2) {
    const url = EndpointUrl.safeParse(id);
    if (!url.success || !loopback(new URL(url.data)))
      throw usageFailure("Expected a loopback API base URL.");
    console.log(JSON.stringify(await discover(url.data)));
    return 0;
  }
  const previous = endpoints.find((e) => e.id === id);
  if (command === "remove" && args.length === 2) {
    if (!previous || previous.location !== "local" || previous.auth !== "none")
      throw usageFailure("Choose a configured keyless local server.");
    const refs = [...policyModels(policy), ...(policy.allowedModels ?? [])];
    if (refs.some((ref) => sameRoute(ref, endpointRef(previous))))
      throw new Error("Remove policy references to this server first.");
    writeRouting({
      ...config,
      endpoints: endpoints.filter((e) => e !== previous),
    });
    return 0;
  }
  if (command !== "connect" || args.length !== 7) throw usageFailure(HELP);
  const parsed = Endpoint.safeParse({
    id,
    baseUrl,
    modelId,
    revision,
    location: "local",
    auth: "none",
    contextWindow: Number(window),
    maxOutputTokens: Number(output),
  });
  if (!parsed.success) throw usageFailure(z.prettifyError(parsed.error));
  if (previous)
    throw usageFailure(
      "Choose a new server name or remove the previous connection first.",
    );
  const endpoint = parsed.data;
  endpoint.verified = await probe(endpoint);
  if (!reviewReady(endpoint))
    throw new Error(
      "The server must support tool calls, usage counts and structured JSON. No connection was saved.",
    );
  if (routingVersion(routingSettings().config) !== routingVersion(config))
    throw new Error(
      "Routing changed during the check. Retry with the current settings.",
    );
  writeRouting({ ...config, endpoints: [...endpoints, endpoint] });
  console.log("Connected endpoint:" + id);
  return 0;
}
