# Neuve · woxqaq

[![License: MIT](https://img.shields.io/badge/license-MIT-1C1A16)](LICENSE)

This fork of [Neuve](https://github.com/NeuveAI/neuve) runs code reviews from the CLI and the standalone review desk. Choose a local [Pi](https://pi.dev/) model in the desk or connect a [JSON adapter](docs/model-routing.md#other-agent-programs) from the terminal.

> [!NOTE]
> Neuve is early. Expect rough edges and changing commands.

Neuve reads a Git range, groups related changes into review units and shows the findings beside the code in the review desk. It assigns each unit to one of four lanes, from automated checks to required human review. You can see where a reviewer needs to make a decision and what evidence supports each finding.

The CLI, worker and desk run on your machine. The agent you choose may send code to a remote model. Neuve does not post findings to GitHub.

## Quick start

Build this fork from a checkout with Bun 1.4.4 and Go 1.27. The [source install guide](apps/neuve-cli/SETUP.md) covers custom install directories and upgrades.

```sh
git clone --recurse-submodules https://github.com/woxQAQ/neuve.git
cd neuve
bun install --frozen-lockfile
bun run build:graph
bun run install:cli --prefix ~/.neuve-src
export PATH="$HOME/.neuve-src/bin:$PATH"
```

In the Git repository you want to review, run `neuve setup --agents none` and `neuve review desk`. For Pi, choose **Settings → Review model**, select a model and save the review default. Start `neuve worker start` in that repository if the desk has no running worker.

Setup offers four routes. You can also [connect a local Chat Completions server](docs/model-routing.md#connect-a-server) for an individual review.

- **A local agent CLI.** After repository setup, open `neuve review desk` and choose **Settings → Review model** to select a Pi model. The [local CLI guide](docs/model-routing.md#use-a-local-agent-cli) also covers setup from the terminal and JSON adapters. The program manages its own model access. You can use this route without signing in to Codex or Claude Code.

- **An Anthropic API key**, the default. Put it in the shell you run `neuve review` in:

  ```sh
  export ANTHROPIC_API_KEY=...
  ```

- **A Claude subscription**, through Claude Code. Install Claude Code, then sign in with its own login if you haven't yet. Neuve runs reviews through Claude Code and never reads your sign-in. Choose it with `neuve setup --route claude`.

  ```sh
  claude auth login
  ```

  If you installed Neuve before it offered this choice, update it first: run `neuve upgrade`, or the install line again if your `neuve` has no `upgrade`. An older `neuve` refuses a settings file that names `claude`.

- **A ChatGPT subscription.** Choose it with `neuve setup --route openai`, then sign in:

  ```sh
  neuve auth login openai
  ```

Run `neuve setup` in your repository. At a terminal it asks which route to use. Pass `--route` to choose directly. Setup checks the selected route. `neuve doctor` names anything that's missing and how to fix it. For a Claude subscription, doctor checks only that Claude Code is installed; `neuve auth status claude --check` checks the sign-in once Claude Code is installed, without spending usage.

```sh
cd /path/to/your/repository
neuve setup
```

In the same repository, point Neuve at a commit range, then open the review in the review desk:

```sh
neuve review main..my-branch
neuve review desk
```

`neuve review` starts a review and follows its run. A background worker runs the review, so closing the terminal doesn't stop it. Without `neuve setup`, `neuve review` and `neuve review desk` stop and print the setup command to run. `neuve review desk` prints the desk's address, such as `http://127.0.0.1:4141/`. The desk stays open until you press Ctrl-C. While it's open, `neuve review` also prints a link to the review. The [CLI guide](apps/neuve-cli/SETUP.md) covers setup, review settings, the desk and the other commands, and `neuve --help` lists them all.

### Upgrade and uninstall

To update a source install, rebuild Graph and repeat the install command with the same prefix. The installer below applies to [binary releases of this fork](https://github.com/woxQAQ/neuve/releases) when available.

```sh
curl -fsSL https://raw.githubusercontent.com/woxQAQ/neuve/main/scripts/install.sh | sh
neuve upgrade
curl -fsSL https://raw.githubusercontent.com/woxQAQ/neuve/main/scripts/install.sh | sh -s -- --uninstall
```

### If an install was cut off

If you close the terminal or press Ctrl-C during an install, upgrade or uninstall, the installer puts the previous version back. Run the same command again.

If the machine lost power or the install was stopped with `kill -9`, the next run may stop with "Another install holds …/.install.lock". The folder is in your install folder, `~/.neuve` by default. If none is running, delete that empty folder. Then run the same command again, adding `--force` after `sh -s --`:

```sh
rmdir ~/.neuve/.install.lock
curl -fsSL https://raw.githubusercontent.com/woxQAQ/neuve/main/scripts/install.sh | sh -s -- --force
curl -fsSL https://raw.githubusercontent.com/woxQAQ/neuve/main/scripts/install.sh | sh -s -- --uninstall --force
```

The second line is for an install or upgrade, and the third for an uninstall. After an upgrade, use the install line above, because `neuve upgrade` has no `--force`.

If you installed into another folder with `NEUVE_INSTALL_DIR`, delete `.install.lock` in that folder instead. The installer's message gives the lock's full path, so you can copy it from there. Keep `NEUVE_INSTALL_DIR` set when you run the command again. Without it, the installer uses `~/.neuve`.

`--force` also lets the installer replace a copy built from source. Use it only when no other install is running.

Each user account has one launchd agent on macOS, or one systemd timer on Linux, that starts background workers. If you install into two folders, the install that finishes last takes it over. Running two installs into different folders at the same time isn't supported.

Use `--no-agent` to skip registration. On Linux without a systemd user manager, installation continues without the timer. Run `neuve worker start` in your repository to start its worker.

### Working on Neuve itself

To build Neuve from source or work from a checkout, see [CONTRIBUTING.md](CONTRIBUTING.md).

## How it works

```
commit range ─▶ goal, batches and parts ─▶ one reviewer per batch looks for problems ─▶ each finding checked again ─▶ you record your review in the review desk
```

| Step                    | What happens                                                                                                                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Goal, batches and parts | Neuve states the change's goal and what done means, from the ticket or plan it can fetch, and says when there isn't one. Each changed line belongs to one part, even when a run is cut off                                                                                                                      |
| Looking for problems    | One reviewer reads each batch, riskiest parts first, and checks four things. Scope fit says whether the change meets what done means, or that a person must judge it. Correctness follows the changed code to a failure you could see. Risky edges checks data, auth and interfaces such as exports, config and wire formats. Tests checks whether tests or other proof show what done means |
| Checking                | The check runs against evidence that Neuve's code gathers, with no lookup tools for the model. A finding that couldn't be checked is counted, never shown as a comment                                                                                                                                          |
| Your call               | From the overview of a batch, open one of its parts. The checked findings sit beside the lines they're about, and you record your review in the review desk                                                                                                                                                     |

The [product vocabulary](vocabulary.md) defines Neuve's terms, including the review unit, its name for a part, and the [architecture overview](architecture/README.md) describes the six layers behind them: harness, system of records, graph, CLI, MCP and web app.

## Documentation

- [Contributing](CONTRIBUTING.md): building Neuve from a checkout, the contributor check and how review works
- [CLI guide](apps/neuve-cli/SETUP.md): setting Neuve up in a repository, review settings, the desk and the other `neuve` commands
- [Architecture](architecture/README.md) and its records: how the system is built, and why
- [Packages](CONTRIBUTING.md#packages): the repository's packages and what each one is
- [Product vocabulary](vocabulary.md) and [foundations](foundations): what Neuve's terms and ideas mean
- [Design decisions](process/decisions.md): Neuve's product decisions, which override older text

## Contributing

Neuve is built by coding agents under independent review, and contributions go through the same review. [Contributing](CONTRIBUTING.md) explains how to propose a change, how review works and what a pull request needs. Please read the [code of conduct](CODE_OF_CONDUCT.md), and report security problems privately as the [security policy](SECURITY.md) describes.

## Credits

Neuve Graph derives from [Entire Graph](https://github.com/entireio/entire-graph) under MIT. The review desk uses a modified copy of Pierre’s [`@pierre/diffs`](https://github.com/pierrecomputer/pierre) under Apache-2.0. See the [third-party notices](THIRD_PARTY_NOTICES.md) for the upstream revisions and licenses.

Other third-party components, icons and fonts keep their own licenses. Some packages list them in a notice, such as the web app's interface package ([`apps/neuve-web/packages/ui`](apps/neuve-web/packages/ui/NOTICE.md)).

## License

[MIT License](LICENSE) · Copyright (c) 2026 Neuve AI and woxqaq
