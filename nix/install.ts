import { installLocalCli } from "../apps/neuve-cli/scripts/install-local.ts";
import { readSkillTemplate } from "../apps/neuve-cli/src/skill-bundle.ts";
import { version } from "../apps/neuve-cli/package.json";

const [prefix, cli, graph, desk, graphWorkspaceRevision, revision] =
  Bun.argv.slice(2);
if (!prefix || !cli || !graph || !desk || !graphWorkspaceRevision)
  throw new Error("Missing Neuve installation inputs.");
const graphVersion = (await Bun.$`${graph} version`.text()).trim();
const manifest = await installLocalCli({
  prefix,
  cli,
  graph,
  desk,
  graphVersion,
  graphWorkspaceRevision,
  source: { commit: revision || null, dirty: !revision },
  semantic: {
    encoder: "packages/semantic-client/src/worker.py",
    reranker: "packages/semantic-client/src/reranker_worker.py",
  },
  skills: await readSkillTemplate("apps/neuve-cli/skills/neuve", version),
  expectShared: false,
});

// Use a stable timestamp for the immutable installation manifest.
manifest.installedAt = new Date(
  Number(process.env.SOURCE_DATE_EPOCH) * 1000,
).toISOString();
await Bun.write(
  `${prefix}/lib/neuve/install.json`,
  JSON.stringify(manifest, null, 2) + "\n",
);
