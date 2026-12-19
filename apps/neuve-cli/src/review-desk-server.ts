import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { reviewFetch } from "../../neuve-web/apps/web/serve-handler.ts";

const serverEntry = z.object({
  default: z.object({
    fetch: z.custom<(request: Request) => Response | Promise<Response>>(
      (value) => typeof value === "function",
    ),
  }),
});

/** Load one desk for this process. The web server reads its base and repository on import. */
export const loadDeskFetch = async (directory: string) => {
  const client = await realpath(join(directory, "client"));
  process.env.NEUVE_REVIEW_BASE = "/";
  const entry = serverEntry.parse(
    await import(pathToFileURL(join(directory, "server/server.js")).href),
  );
  return reviewFetch(client, "/", (request) => entry.default.fetch(request));
};
