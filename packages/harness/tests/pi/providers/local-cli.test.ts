import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsPath } from "../../../src/settings.ts";

// The worker resolves the program from its own home, so run the provider in a fresh process.
test.each(["json", "pi"])(
  "the %s CLI serves normal and final turns without a vendor login and refuses a changed destination",
  async (format) => {
    const home = mkdtempSync(join(tmpdir(), "neuve-cli-route-"));
    try {
      const agent = join(home, "agent with spaces.ts");
      await Bun.write(
        agent,
        `
      const request = JSON.parse(await Bun.stdin.text());
      const prompt = request.messages[0].content;
      if (prompt === "hang") await Bun.sleep(5000);
      if (prompt === "fail") { console.error("private error"); process.exit(2); }
      if (request.systemPrompt !== "Review." || process.argv[2] !== "literal $HOME") process.exit(3);
      const final = request.outputSchema?.type === "object";
      if (final ? request.tools.length : request.tools[0].name !== "read") process.exit(4);
      const response = {
        model: prompt === "wrong model" ? "other" : request.model,
        text: JSON.stringify(!final || prompt === "bad tool"
          ? { toolCall: {name: "read", arguments: {path: "a"}} } : {done: true}),
        usage: prompt === "missing counts" ? undefined : { input: 11, output: 3, cacheRead: 2 },
      };
      if (process.argv.includes("--mode")) {
        for (const flag of ["--no-tools", "--no-extensions", "--no-mcp", "--no-session"])
          if (!process.argv.includes(flag)) process.exit(5);
        console.log(JSON.stringify({type: "message_update"}));
        console.log(JSON.stringify({type: "message_end", message: {
          role: "assistant", model: response.model, usage: response.usage,
          content: [{type: "text", text: response.text}], stopReason: "stop"
        }}));
      } else console.log(JSON.stringify(response));
    `,
      );
      const cli = {
        program: process.execPath,
        args: ["--no-env-file", agent, "literal $HOME"],
        model: "test",
        format,
        window: 32768,
        maxOutputTokens: 2048,
      };
      await Bun.write(
        settingsPath(home),
        JSON.stringify({ version: 1, review: { route: "cli", cli } }),
      );
      const result = Bun.spawnSync(
        [
          process.execPath,
          "--no-env-file",
          join(import.meta.dir, "../../fixtures/cli-review.ts"),
        ],
        {
          env: { HOME: home, PATH: "/usr/bin:/bin" },
        },
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const output = result.stdout.toString();
      expect(output).not.toContain(agent);
      expect(output).not.toContain("private error");
      const run = JSON.parse(output);
      expect(run.ready).toBe(true);
      expect(run.cancelled.stopReason).toBe("aborted");
      expect(run.first).toMatchObject({
        stopReason: "toolUse",
        content: [{ type: "toolCall", name: "read", arguments: { path: "a" } }],
        usage: { totalTokens: 16 },
      });
      expect(run.final).toMatchObject({
        stopReason: "stop",
        content: [{ type: "text", text: '{"done":true}' }],
      });
      for (const failure of [
        run.badTool,
        run.wrong,
        run.invalid,
        run.failed,
        run.stale,
      ]) {
        expect(failure.stopReason).toBe("error");
        expect(failure.content).toEqual([]);
      }
      expect(run.captured).toContainEqual(
        expect.objectContaining({
          type: "model.end",
          outcome: "completed",
          usage: expect.objectContaining({ input: 11, output: 3 }),
        }),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  20000,
);
