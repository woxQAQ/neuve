# Developing Neuve

How to work in this repository: where the truth lives, how to set the repository up, what every root command does, and how to launch the review desk. The [README](../README.md) is the short version for people trying Neuve; this page is for people changing it. [Contributing](../CONTRIBUTING.md) says how changes are proposed and reviewed.

The [product vocabulary](../vocabulary.md) defines Neuve's terms. Neuve has six layers: harness, system of records, graph, CLI, MCP and web app. The [architecture overview](../architecture/README.md) says what each owns, how work flows between them, and the records behind each choice.

## Where decisions live

The [working-truth table in `AGENTS.md`](../AGENTS.md#working-truth) says which document holds the truth on what: the owner's design decisions override older text; the architecture records follow from them, and the vocabulary and foundations stay authoritative for product meaning. The [research synthesis](../research/00-synthesis.md) holds the background and evidence behind the decisions. The first scope ends at the full test in [decision 1.10](../process/decisions.md#area-1-product-loop-and-roles-16-october-2026): the owner opens a real batch in the review desk.

## Set up the repository

Agents start with [`AGENTS.md`](../AGENTS.md). Follow the [repository constitution](../CONSTITUTION.md) for contextual links.

You need Git, [Bun](https://bun.sh) 1.4.4 and [Go](https://go.dev) 1.27 (an older Go downloads 1.27 for Neuve Graph on its first build). Clone with submodules, install, and set up the Neuve Graph fork:

```sh
git clone --recurse-submodules https://github.com/woxQAQ/neuve.git
cd neuve
bun install --frozen-lockfile
bun run setup:graph
bun run build:graph
```

`setup:graph` configures the Graph fork's upstream remote for external validation; building and querying don't need it. Neuve Graph is a [separate repository](https://github.com/NeuveAI/neuve-graph) mounted at `apps/neuve-graph`; before working in it, read its own `AGENTS.md`.

## Commands

| Command | What it does |
| --- | --- |
| `neuve auth list [--check] [--json]` | Shows each account's saved sign-in state and limits. `--check` checks them without spending usage |
| `neuve auth add claude <name>` / `neuve auth add chatgpt <name>` | Creates a separate private sign-in folder and prints the command to sign in |
| `neuve auth status <account> [--check] [--json]` | Shows one account's saved sign-in state, or checks it now with `--check` |
| `neuve auth login <account> [--print]` | Checks the sign-in, then uses its own sign-in command. `--print` or a non-terminal input only prints that command |
| `neuve auth remove <account> [--force]` | Stops new and running use, signs out, then removes the account's folder and record. `--force` permits removal when Claude Code is missing, leaving any Keychain sign-in in place |
| `bun run check` | Builds the pinned Graph engine, checks source lookups and typechecks the workspaces. CI runs tests separately. |
| `bun run check:graph` | Requires Go and a clean Graph submodule at HEAD's pointer, then builds the gitignored workspace engine through `build:graph`; fails with the fix when a prerequisite is missing or the source differs |
| `bun run check:lookups` | Builds the CLI binary into a temporary folder and reads its module graph. Checks first-party code for lookups beside its source (`import.meta.url`, `import.meta.dir`, `import.meta.require`, `createRequire`, `require.resolve` and the like). These can point into Bun's embedded filesystem or back to the build machine. Fails unless `scripts/check-source-lookups.ts` lists each lookup with how it behaves in the compiled build. A listed lookup that is no longer found fails too |
| `bun run check:installed` | Not part of `bun run check`. Reads only: one line saying whether the copy `bun run install:cli` built from source is behind this checkout by git history, and, on an integration branch, the commands that would install it (`bun run install:cli --dry-run`, then `bun run install:cli`) |
| `bun run typecheck` | Checks root tooling and TypeScript workspaces, excluding the Graph submodule. |
| `bun run format` | Formats root tooling, CLI, core packages and website. The web workspace keeps its own formatting commands. |
| `bun run format:check` | Checks formatting |
| `bun run build` | Builds the CLI at `apps/neuve-cli/dist/neuve` |
| `bun run build:graph` | Builds the Graph engine at `apps/neuve-graph/entire-graph` |
| `bun run setup:graph` | Configures and verifies, idempotently, the fetch-only upstream remote that external validation checks. Run it after a fresh recursive clone; normal builds and queries do not need it |
| `bun run install:cli` | The only command that writes the shared installed copy: a fresh CLI build to `~/.local/bin/neuve`, and the built `apps/neuve-graph/entire-graph`, semantic workers and review desk to `~/.local/lib/neuve/`, recorded in `~/.local/lib/neuve/install.json` with the Records versions and the commit they came from. The installed command never points into the workspace. `--dry-run` runs every guard and prints the plan, writing nothing. It installs only from a clean `main` whose history contains the installed copy's commit, after the static checks of `bun run check` passed on that exact commit, and never in check mode or from tests. That guard does not show the commit was tested; tests run in CI. It also refuses to replace a copy with a higher Records schema or writer version. `--prefix <path>` (or `NEUVE_INSTALL_PREFIX`) makes a private scratch install, which skips the branch, history and receipt guards. Every install holds `<prefix>/lib/neuve/install-lock.sqlite` and replaces only what it installed, or the older symlink into the workspace. Stores never wait for this: a build opening an older store migrates it after a backup in `<store>/backups/`, and an older build uses a newer store in compatibility mode. Only a migration that declares older writers unsafe makes a worker refuse, naming the writer it needs, in `<store>/version-skew.json`, which hooks and `neuve jobs` report. The [release record](../architecture/decisions/0010-release-and-distribution.md) describes the full distribution this precedes. Neuve's own lanes no longer run this copy: they run the released one in `~/.neuve`, upgraded with `neuve upgrade` ([which Neuve runs](../process/neuve-in-the-loop.md#which-neuve-runs)) |
| Pull-request CI ([`ci.yml`](../.github/workflows/ci.yml)) | `portable` is the required check. It requires portable tests, integration, typechecks, formatting and any selected release-archive tests. The CLI uses two file shards and the harness eight, each on its own Linux runner; another group runs the remaining tests and typechecks. Each Linux group has a 15-minute limit. Graph is public and runs on fork PRs too; each native platform builds the pinned engine once and shares it with its shards. The [release checks](ci-gates.md#release-archives) run on Apple silicon and Linux x64 and arm64 for changes to release dependencies, main pushes with code and manual CI. Bun divides other release files across runners; distribution and systemd-installer cases are divided separately using recorded duration estimates because those files dominate installer coverage. The [complete CI gate list](ci-gates.md) names the retained platform exclusions and the Mac-only tests. Release publishing only builds.                                                                                                                                                                                                                                                                                                                                                                                                    |
| [Release workflow](../.github/workflows/release.yml) | Builds and verifies Neuve archives for Apple silicon and Linux x64 and arm64. Select `dry_run` to save artifacts without publishing them. |
| `bun run test:release` | Runs the release tests: the detached release build, the native archive, the installer and its private download; no other root command runs them. The [native CI jobs](ci-gates.md#release-archives) share Linux builds and run platform-specific cases                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `bun run --cwd apps/website build` | Builds the Neuve site into `apps/website/dist`, with the repository's [`scripts/install.sh`](../scripts/install.sh) copied in as `install.sh` |
| `bun run --cwd apps/website deploy:gcp headers <backend-bucket>` | Builds the site and prints the `gcloud` command that sets the security headers, including the page's Content-Security-Policy, on the Google load balancer's backend bucket. Run it, then deploy |
| `bun run --cwd apps/website deploy:gcp <bucket> --backend-bucket <name> [--dry-run]` | Builds the site and uploads it to its Cloud Storage bucket with `gcloud`, signed in as whoever runs it. It stops first if the backend bucket's headers differ from the ones this build needs. Nothing is deleted from the bucket. `--dry-run` prints the steps and uploads nothing. The [deploy script](../apps/website/scripts/deploy-gcp.ts) lists the headers and cache times |
| `bun run dev` | Starts the web app from source. Records is a library, not a service, so nothing else starts; it never builds and never uses the installed command. See [the web README](../apps/neuve-web/README.md) |
| `neuve review desk` | Starts the standalone review desk. [Configure a local agent](model-routing.md) to use Pi or a JSON adapter. |
| `neuve review export-dump --run <run-id> --root <dir> [--redaction restricted\|portable] [--repo <path>]` | Files the latest recorded close's session dump into an existing dataset folder outside Records. The [review CLI](../apps/neuve-cli/src/review-cli.ts) reads Records without a worker, network, or credentials. It refuses a failed, malformed, mismatched, or pruned capture and exits 3 when an admitted attempt has not closed. Refiling verifies and reuses the same snapshot |

Bun stays pinned to 1.4.4, the version the checks run on; older versions can hang Vite's port probe. No read depends on a closed database keeping its WAL sidecars, which Bun's `node:sqlite` removes at close on 1.4.4 and once the database's statements are garbage collected before that. [One module](../packages/records-core/src/read-only.ts) holds the read-only opens of a database that may be in WAL mode, and the [Mac-only tests](ci-gates.md#cases-kept-off-linux) run each read path against such a file, because only Apple's SQLite refuses it; Linux's reads it and writes the sidecars beside it. Review covers new code that opens one.

Run graph-native checks from `apps/neuve-graph` with its Go or mise tasks. The installed CLI uses the Graph engine copied beside it. A workspace build at `apps/neuve-cli/dist/neuve` and a run from source both use the sibling `apps/neuve-graph/entire-graph`. Set `NEUVE_GRAPH_BINARY` only to test another executable deliberately.

`neuve query` sends a natural-language question unchanged through `packages/graph-client` to Neuve Graph for retrieval, with an optional relationship plan. The [command boundary](../apps/neuve-cli/src/boundary.ts) defines its options.

## Rehearse a release

Run the [release workflow](../.github/workflows/release.yml) with `dry_run` selected. Verify the checksums in the downloaded artifact and install the target archive in a temporary prefix. The [CI gates](ci-gates.md#release-archives) list the platforms and installer checks.

### Signed-in Linux check

The [live review check](../tests/release/linux-live.ts) runs a review with model access. Only run it with authorization to spend model usage. Keep credentials out of CI.

## CLI failure output

`neuve` exits with `0` on success, `1` on a refusal or failure, `2` on misuse, and `130` when interrupted. The JSON `class` is `usage`, `refused`, `failed`, or `interrupted`. A refusal means the command declined because of a condition the caller can change. A failure means the command tried and could not finish.

Misuse is invalid regardless of machine state, such as bad syntax, an unknown command or option, or a missing or malformed argument. Conditions that depend on machine state, such as a folder outside Git, an unresolved ref, or an unavailable engine, exit `1`.

Failures go to stderr. The human format prints the message, then says when to run each recovery command. With `--json` before any `--`, stderr gets one JSON line with `status: "error"`, `class`, a stable snake_case `reason`, `message`, and optional `next`. Each recovery has a shell-ready `command`, its full `argv`, and a short `when`. The list holds up to two recoveries. Commands that print their own results keep their output. The individual command defines whether it accepts `--json`. Use the [shared failure module](../packages/runtime/src/failure.ts) to report a CLI failure.

`neuve run` reports its own failures in this JSON format with `--json` before `--` and passes through the child’s exit code unchanged.

An escaped error from a direct `neuve hook` invocation exits `1`. The installed agent hook wrapper discards output and exits `0`. `neuve relations prepare` exits `1` when Graph is unavailable. Exit `3` answers "no worker is running" for `neuve worker status` or "the capture is still pending" for `neuve review export-dump`, and both commands keep this code from before the `0`/`1`/`2`/`130` rule because scripts and the shipped `neuve` skill already read it. Exit `75` (`EX_TEMPFAIL`) from `neuve auth lease` indicates a temporary failure, with a document carrying `class: "failed"` and `reason: "lease_temporary_failure"` under `--json`. This is the only documented exception to the rule that a failure's class determines its exit code. `neuve auth lease` keeps exit `75` because the harness's OpenAI sign-in retries token commands that return it and the hosted refresher contract relies on it.

## Run tests

Run the tests of the areas your change touches; pull-request CI runs the full suites.

| What | Command |
| --- | --- |
| One package | `bun run --cwd <package folder> test` |
| One file of a package whose `test` script runs `scripts/test-budget.ts` | From the package folder: `bun ../../scripts/test-budget.ts tests/<name>.test.ts`, with one more `../` for each folder the package sits deeper |
| One file of a package whose `test` script is plain `bun test` | From the package folder: `bun test tests/<name>.test.ts` |
| One file of the root `tests/` | `bun scripts/test-budget.ts tests/<name>.test.ts` |

Run a package's tests from its folder, so its `bunfig.toml` preloads apply. In a package whose `test` script runs the [test launcher](../scripts/test-budget.ts), each test process gets its own budget directory and a 30 s limit unless the test or its caller chooses one, and a plain `bun test` there refuses and names the command. A package whose `test` script is plain `bun test` gets neither from the launcher. A package running `bun test --parallel` calls Bun directly with its own `--timeout`, since the launcher cannot watch a parallel run. The harness's `test` script splits into 4 isolated shard processes (`NEUVE_TEST_SHARDS=1` runs it as one). Tests never build into or replace the installed command.
