import { captureAuthority } from "../capture/fixture.ts";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import {
  exportPortableSnapshot,
  exportSnapshot,
  openCaptureJournal,
  readSessionDump,
} from "../../../src/session-dump.ts";
import { JOURNAL_FILE } from "../../../src/pi/capture/journal.ts";

const thought = "synthetic-legitimate-thought";
const thoughts = "synthetic-legitimate-thoughts";
const reasoning = "synthetic-native-raw-reasoning";
const encrypted = "synthetic-native-raw-encrypted";
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

test("public portable export withholds synthetic reasoning while preserving thought fields and byte-exact restricted originals", async () => {
  const root = mkdtempSync(join(tmpdir(), "r8-portable-"));
  const evidence = process.env["NATIVE_CAPTURE_EVIDENCE"];
  try {
    mkdirSync(join(root, "datasets"));
    const source = join(root, "source");
    const journal = openCaptureJournal(join(source, "capture"), "r8-portable");
    journal.capture({
      type: "run.start",
      scope: { runId: "r8-portable" },
      runKind: "coding",
      sourceRevision: {
        status: "not-applicable",
        reason: "Synthetic portable export fixture",
      },
      route: "synthetic",
      pricing: "subscription",
    });
    const original = Buffer.from(
      JSON.stringify({
        type: "thinking",
        thinking: reasoning,
        signature: encrypted,
        tool: { thought, thoughts: [thoughts] },
      }) + "\n",
    );
    journal.capture({
      type: "artifact",
      scope: { runId: "r8-portable" },
      name: "synthetic-reasoning.json",
      mediaType: "application/json",
      bytes: original,
    });
    journal.close();
    const rawJournal = readFileSync(join(journal.directory, JOURNAL_FILE));
    using authority = captureAuthority(source);
    const restricted = await exportSnapshot({
      credentialInspection: authority.inspection,
      runId: "r8-portable",
      journal: journal.directory,
      root: join(root, "datasets"),
      retention: { policy: "synthetic portable R8 fixture" },
    });
    const dump = await Effect.runPromise(readSessionDump(restricted.directory));
    const object = (name: string) => {
      const manifest = z
        .object({
          files: z.array(z.object({ name: z.string(), sha256: z.string() })),
        })
        .parse(
          JSON.parse(
            readFileSync(join(restricted.directory, "manifest.json"), "utf8"),
          ),
        );
      const entry = manifest.files.find((file) => file.name === name);
      if (!entry) throw new Error(`Missing dump file ${name}`);
      return readFileSync(join(restricted.directory, "objects", entry.sha256));
    };
    expect(dump.run.journal.status).toBe("captured");
    expect(object("journal/events.jsonl")).toEqual(rawJournal);
    const artifact = dump.run.artifacts[0];
    if (!artifact?.original.file)
      throw new Error("Restricted artifact original absent");
    expect(artifact.original.file).toEndWith(".original");
    expect(object(artifact.original.file)).toEqual(original);
    const portable = await exportPortableSnapshot({
      directory: restricted.directory,
      root: join(root, "datasets"),
      retention: { policy: "synthetic portable R8 fixture" },
    });
    const inspection = await Effect.runPromise(
      readSessionDump(portable.directory),
    );
    const portableObjects = readdirSync(join(portable.directory, "objects"))
      .map((name) =>
        readFileSync(join(portable.directory, "objects", name), "utf8"),
      )
      .join("\n");
    for (const marker of [reasoning, encrypted])
      expect(portableObjects).not.toContain(marker);
    for (const marker of [thought, thoughts])
      expect(portableObjects).toContain(marker);
    expect(inspection.run.journal.status).toBe("withheld");
    expect(inspection.run.backup.status).toBe("withheld");
    expect(inspection.run.artifacts[0]?.original.file).toBeNull();
    expect(object("journal/events.jsonl")).toEqual(rawJournal);
    expect(object(artifact.original.file)).toEqual(original);
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      writeFileSync(
        join(evidence, "portable-proof.json"),
        JSON.stringify(
          {
            root,
            restricted: restricted.directory,
            portable: portable.directory,
            journalSha256: hash(rawJournal),
            originalSha256: hash(original),
            nativeBackup: inspection.run.backup,
            rawJournal: inspection.run.journal,
          },
          null,
          2,
        ),
      );
    }
  } finally {
    if (!evidence) rmSync(root, { recursive: true, force: true });
  }
});
