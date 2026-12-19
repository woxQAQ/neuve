# Choose a model and check usage

Choose **Settings → Review model** in the [review desk](../apps/neuve-cli/SETUP.md#open-the-review-desk) or configure a command in your user settings.

## Use a local agent CLI

You can run reviews without a Neuve model account. Choose a trusted executable that can run unattended. The program receives code, tool results and the worker's environment. It can send requests to a remote service. A policy requiring local inference therefore excludes this route. Keep credentials in the program's own configuration and out of arguments.

In a repository where you have run `neuve setup`, start `neuve review desk`. Open **Settings → Review model**, choose a Pi model and select **Save review default**. The desk checks the selection against Pi again before saving it for all your repositories. This replaces any existing local CLI command and custom arguments. Return to the reviews page to see which route a new review would use. The desk queues reviews for the repository's worker. If none is running, start one with `neuve worker start`.

Neuve finds `pi` on the host's PATH and asks it for its available models and default through [Pi's RPC commands](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md#get_available_models). Neuve fills in the executable, provider argument and token limits. The output cap is the smaller of Pi's maximum output and half the context window, leaving room for input. Discovery runs offline with extensions disabled and sends no prompt.

**Refresh models** reads Pi again after a provider change. If a saved model goes missing, choose its replacement explicitly. If Neuve cannot find Pi, make sure `pi` is on the host's PATH and restart the desk.

The desk and `neuve settings` share one configuration. New reviews use the saved default unless an explicit choice or routing policy takes precedence.

For [Pi](https://pi.dev/), use its exact model ID and the limits of your deployment. This Nushell example assumes Pi already has a provider named `local` with a model named `my-model`.

```nu
let cli = {
  program: (which pi | first | get path)
  format: "pi"
  args: ["--provider" "local"]
  model: "my-model"
  window: 32768
  maxOutputTokens: 2048
}
neuve settings review.cli ($cli | to json --raw)
neuve setup --route cli
neuve doctor
neuve review HEAD~1..HEAD --route cli
```

`review.cli` lives in your user settings. Setup makes it the default review route and skips Claude Code and Codex discovery unless you pass `--agents`. On an already configured repository you can skip setup and select the CLI for just one review with `--route cli`. An explicit choice takes priority over Automatic. Doctor checks that the executable exists and can run. It sends no prompt and cannot confirm model access.

Neuve runs a fresh process per model call, with the working directory set to `/`. It passes arguments directly and sends one JSON request on standard input. Pi runs in print mode with JSON events, session storage and built-in tools disabled. Neuve reads the single completed assistant message. It checks the reported model and token counts on every call. The input must fit half the context window and leave room for the output limit. A changed configuration stops an existing run. Start a new review after changing it.

### Other agent programs

Set `format` to `json` and `program` to the absolute path of a compatible executable or wrapper. The request contains `instruction`, `systemPrompt`, `messages`, `tools`, `model`, `maxOutputTokens` and, for final generation, `outputSchema`. Return a single JSON object on standard output and exit successfully.

```json
{"model":"my-model","text":"The response","usage":{"input":120,"output":3}}
```

Report measured counts. `input` excludes optional `cacheRead` and `cacheWrite`. An optional `totalTokens` must equal their sum plus `input` and `output`. Use standard error for diagnostics. Neuve discards it.

To request a tool, put the JSON string `{"toolCall":{"name":"read","arguments":{"path":"a"}}}` in `text`, using a tool and arguments from the current request. Neuve runs the tool and supplies the result on the next call. When `outputSchema` is present, return JSON matching that schema in `text`. Tools are disabled for that call.

## Connect a server

For a keyless local server with an OpenAI-compatible Chat Completions API, use a loopback address. [Ollama](https://docs.ollama.com/api/openai-compatibility) uses the `/v1` prefix. [vLLM](https://docs.vllm.ai/en/stable/features/tool_calling/) needs the matching chat template and tool parser. Only use a proxy if you trust every upstream that can receive your code.

```sh
neuve routing discover http://127.0.0.1:8080/v1
neuve routing connect studio http://127.0.0.1:8080/v1 my-model my-revision 32768 2048
neuve routing list
```

Replace `my-model` with the served name, `my-revision` with a fixed deployment revision, and the last two values with its context window and output cap in tokens. Discovery reads the model list. Connect sends synthetic prompts to check streaming, tools, measured usage and structured JSON. These calls can incur costs. A failed check leaves the settings unchanged.

## Review a change

```sh
neuve review main..HEAD --route endpoint:studio
neuve review show main..HEAD
```

The worker checks the deployment and policy on each call. A running review keeps its deployment. Before retiring a server, remove policy references and finish reviews that depend on it. Run `neuve routing remove studio` to remove the saved connection. The [routing record](../architecture/decisions/0008-model-routes-and-budgets.md) explains how Neuve checks deployment identity and budgets.
