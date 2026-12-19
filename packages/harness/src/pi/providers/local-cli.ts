import { execFile } from "node:child_process";
import { piIsolationArgs } from "@neuve/runtime/routing-store";
import { z } from "zod";
import {
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type AssistantMessageEvent,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { CliSettings } from "../../cli-route.ts";
import type { CliRouteConfig } from "../../route.ts";
import type { Json } from "../capture/types.ts";

const usage = z.object({
  input: z.int().nonnegative(),
  output: z.int().positive(),
  cacheRead: z.int().nonnegative().default(0),
  cacheWrite: z.int().nonnegative().default(0),
  totalTokens: z.int().optional(),
});
const reply = z.object({
  model: z.string(),
  usage,
  text: z.string().trim().min(1),
});
const tool = z.strictObject({
  toolCall: z.strictObject({
    name: z.string().min(1),
    arguments: z.record(z.string(), z.json()),
  }),
});

/** The CLI supplies one assistant response. Only Neuve executes tools and keeps history. */
export function cliRequest(
  route: CliRouteConfig,
  { messages }: TranscriptContext,
  final: Readonly<Record<string, Json>> | undefined,
  maxOutputTokens: number,
) {
  const tools = final ? [] : getCurrentTools(messages);
  return {
    instruction: final
      ? "Continue this conversation as the assistant. Return only JSON matching outputSchema. Tools are disabled."
      : 'Continue this conversation as the assistant. To call one of the supplied tools return only {"toolCall":{"name":"...","arguments":{...}}}. Otherwise return your answer directly. Never run tools yourself.',
    model: route.model,
    maxOutputTokens,
    systemPrompt: getCurrentSystemPrompt(messages),
    messages: messages
      .filter((m) => m.role !== "system")
      .map((m) => {
        if (m.role === "assistant")
          return {
            role: m.role,
            content: m.content.filter((part) => part.type !== "thinking"),
          };
        if (
          Array.isArray(m.content) &&
          m.content.some((part) => part.type === "image")
        )
          throw new Error("The local agent CLI accepts text only.");
        return m.role === "toolResult"
          ? {
              role: m.role,
              toolCallId: m.toolCallId,
              toolName: m.toolName,
              content: m.content,
              isError: m.isError,
            }
          : { role: m.role, content: m.content };
      }),
    tools,
    outputSchema: final,
  };
}

/** Pi's message_end carries authoritative text and usage. Ignore deltas and session metadata. */
function piReply(stdout: string) {
  const replies = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter(
      (event) =>
        event.type === "message_end" && event.message?.role === "assistant",
    );
  const message = replies[0]?.message;
  if (replies.length !== 1 || message.stopReason !== "stop") throw new Error();
  return {
    model: message.model,
    usage: message.usage,
    text: message.content
      .filter((part: { type: string }) => part.type === "text")
      .map((part: { text: string }) => part.text)
      .join(""),
  };
}

/** No shell or repository working directory. Child diagnostics can include credentials. */
export async function invokeCli(
  cli: CliSettings,
  input: string,
  signal: AbortSignal,
) {
  const args =
    cli.format === "pi"
      ? [
          ...cli.args,
          "--print",
          "--mode",
          "json",
          "--model",
          cli.model,
          ...piIsolationArgs,
        ]
      : cli.args;
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      cli.program,
      args,
      {
        cwd: "/",
        signal,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, output) => {
        if (error)
          reject(
            new Error(
              `Local agent CLI failed (${error.code ?? error.signal ?? "unknown"}).`,
            ),
          );
        else resolve(output);
      },
    );
    child.stdin?.on("error", () => {
      child.kill("SIGKILL");
      reject(new Error("Local agent CLI closed its input early."));
    });
    child.stdin?.end(input + "\n");
  });
  try {
    const result = reply.parse(
      cli.format === "pi" ? piReply(stdout) : JSON.parse(stdout),
    );
    const { input, cacheRead, cacheWrite, output, totalTokens } = result.usage;
    const total = input + cacheRead + cacheWrite + output;
    if (total <= output || (totalTokens !== undefined && totalTokens !== total))
      throw new Error();
    return { ...result, usage: { ...result.usage, totalTokens: total } };
  } catch {
    throw new Error(
      "Expected one local agent CLI reply with model, text and consistent token usage.",
    );
  }
}

export function* cliEvents(
  request: ReturnType<typeof cliRequest>,
  message: AssistantMessage,
  text: string,
  callId: string,
): Generator<AssistantMessageEvent> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    if (request.outputSchema)
      throw new Error("The local agent CLI returned invalid final JSON.");
  }
  yield { type: "start", partial: message };
  const common = { partial: message, contentIndex: 0 };
  if (typeof json === "object" && json !== null && "toolCall" in json) {
    const parsed = tool.safeParse(json);
    if (
      !parsed.success ||
      !request.tools.some((t) => t.name === parsed.data.toolCall.name)
    )
      throw new Error(
        "The local agent CLI requested an invalid or unavailable tool.",
      );
    const toolCall = {
      type: "toolCall" as const,
      id: callId,
      ...parsed.data.toolCall,
    };
    message.content.push(toolCall);
    yield { type: "toolcall_start", ...common };
    yield {
      type: "toolcall_delta",
      ...common,
      delta: JSON.stringify(toolCall.arguments),
    };
    yield { type: "toolcall_end", ...common, toolCall };
    message.stopReason = "toolUse";
  } else {
    const part = { type: "text" as const, text: "" };
    message.content.push(part);
    yield { type: "text_start", ...common };
    part.text = text;
    yield { type: "text_delta", ...common, delta: text };
    yield { type: "text_end", ...common, content: text };
    message.stopReason = "stop";
  }
  yield { type: "done", reason: message.stopReason, message };
}
