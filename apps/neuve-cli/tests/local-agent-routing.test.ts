import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A worker must be able to reopen a verified local deployment without a vendor account.
test("routing saves only tested loopback deployments and checks both tool turns and usage", async () => {
  const home = await mkdtemp(join(tmpdir(), "neuve-routing-"));
  const calls: string[] = [];
  let measured = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/v1/models")
        return Response.json({ data: [{ id: "small", max_model_len: 32768 }] });
      const body = (await request.json()) as {
        messages: { role: string }[];
        tools?: unknown;
        response_format?: unknown;
      };
      const echo = body.tools && !body.messages.some((m) => m.role === "tool");
      calls.push(
        echo
          ? "tool"
          : body.tools
            ? "result"
            : body.response_format
              ? "json"
              : "text",
      );
      const delta = echo
        ? {
            tool_calls: [
              {
                index: 0,
                id: "one",
                type: "function",
                function: { name: "echo", arguments: '{"value":"blue"}' },
              },
            ],
          }
        : { content: body.response_format ? '{"ok":true}' : "blue" };
      const chunk = (data: object) =>
        "data: " +
        JSON.stringify({ id: "call", model: "small", ...data }) +
        "\n\n";
      let stream = chunk({
        choices: [
          {
            index: 0,
            delta: { role: "assistant", ...delta },
            finish_reason: echo ? "tool_calls" : "stop",
          },
        ],
      });
      if (measured)
        stream += chunk({
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
        });
      return new Response(stream + "data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });
  const run = async (...args: string[]) => {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "../src/cli.ts"),
        "routing",
        ...args,
      ],
      {
        env: {
          HOME: home,
          XDG_CONFIG_HOME: join(home, ".config"),
          PATH: process.env.PATH,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, out: out.trim(), err };
  };
  try {
    const url = `http://127.0.0.1:${server.port}/v1`;
    const connect = (base = url, window = "32768") =>
      run("connect", "test", base, "small", "revision", window, "2048");
    expect((await run("discover", url)).out).toBe('["small"]');
    expect((await connect("https://example.invalid")).code).toBe(2);
    expect((await connect(url, "65536")).err).toContain("32768");
    expect(calls).toEqual([]);
    expect((await connect()).err).toContain("usage counts");
    expect((await run("list")).out).toBe("[]");
    measured = true;
    calls.length = 0;
    const saved = await connect();
    expect(saved.code, saved.err).toBe(0);
    expect(calls).toEqual(["text", "tool", "result", "json"]);
    expect(JSON.parse((await run("list")).out)).toEqual([
      {
        id: "test",
        location: "local",
        model: "small",
        revision: "revision",
        reviewReady: true,
      },
    ]);
    expect((await run("remove", "test")).code).toBe(0);
    expect((await run("list")).out).toBe("[]");
  } finally {
    server.stop(true);
    await rm(home, { recursive: true, force: true });
  }
}, 30000);
