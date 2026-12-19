import { atom, useAtomValue, useSetAtom } from "jotai"
import { reviewModel } from "@/server/review-model"

const routeNames = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  claude: "Claude Code",
  cli: "Local CLI",
}

type Picker = Extract<
  Awaited<ReturnType<typeof reviewModel>>,
  { ok: true }
>["picker"]

type View = {
  picker?: Picker
  selection?: string
  state: "loading" | "ready" | "saving" | "saved" | "error"
  error?: string
}

const viewAtom = atom<View>({ state: "loading" })
type Action = { select: string } | { load: AbortSignal | null } | "save"

const modelAtom = atom(
  (get) => get(viewAtom),
  async (get, set, action: Action) => {
    const { picker, selection } = get(viewAtom)
    if (action !== "save" && "select" in action) {
      set(viewAtom, { picker, state: "ready", selection: action.select })
      return
    }
    const saving = action === "save"
    const signal = saving ? undefined : (action.load ?? undefined)
    if (saving && (!selection || !picker)) return
    set(viewAtom, { picker, selection, state: saving ? "saving" : "loading" })
    try {
      const result = await reviewModel({
        data:
          saving && picker && selection
            ? { version: picker.version, key: selection }
            : null,
        signal,
      })
      if (signal?.aborted) return
      if (result.ok) {
        set(viewAtom, {
          picker: result.picker,
          selection: result.picker.selected ?? undefined,
          state: saving ? "saved" : "ready",
        })
      } else {
        set(viewAtom, {
          picker,
          selection,
          error: result.message,
          state: "error",
        })
      }
    } catch {
      if (!signal?.aborted)
        set(viewAtom, {
          picker,
          selection,
          state: "error",
          error:
            "Could not reach the review desk. Refresh models to try again.",
        })
    }
  }
)

// Only an open Settings page asks Pi for models. Preloading a link must not start it.
modelAtom.onMount = (dispatch) => {
  const controller = new AbortController()
  void dispatch({ load: controller.signal })
  return () => controller.abort()
}

export function ReviewModel() {
  const { picker, state, error, selection } = useAtomValue(modelAtom)
  const dispatch = useSetAtom(modelAtom)
  const model = picker?.models.find((m) => m.key === selection)
  const busy = state === "loading" || state === "saving"
  const disabled = busy || state === "error"
  const current =
    picker?.route === "cli" && picker.saved
      ? `Pi / ${picker.saved}`
      : picker && routeNames[picker.route]

  return (
    <section
      id="review-model"
      aria-labelledby="review-model-title"
      className="flex max-w-[640px] scroll-mt-6 flex-col gap-5"
    >
      <h2
        id="review-model-title"
        className="m-0 text-[32px] leading-[38px] font-semibold tracking-[-0.025em]"
      >
        Review model
      </h2>
      <div
        className="flex min-w-0 flex-col gap-3 rounded-xl bg-surface px-4 py-3.5 shadow-[0_0_0_1px_var(--nv-line)]"
        aria-busy={busy}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="pi-model" className="text-sm font-medium">
            Pi model
          </label>
          <button
            type="button"
            className="rounded-md px-3 py-1.5 text-[13px] shadow-[0_0_0_1px_var(--nv-line)] hover:bg-raised-2 disabled:opacity-50 pointer-coarse:min-h-11"
            disabled={busy}
            onClick={() => void dispatch({ load: null })}
          >
            Refresh models
          </button>
        </div>
        {state === "loading" && (
          <p role="status" className="m-0 text-ink-muted">
            Looking for Pi and its models…
          </p>
        )}
        {state === "error" && (
          <p role="alert" className="m-0 text-destructive">
            {error}
          </p>
        )}
        {picker && (
          <>
            <select
              id="pi-model"
              value={selection ?? ""}
              disabled={disabled || !picker.models.length}
              className="w-full min-w-0 rounded-md border border-line bg-paper px-2 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:min-h-11"
              onChange={(event) =>
                void dispatch({ select: event.target.value })
              }
            >
              {!model && (
                <option disabled value="">
                  {picker.models.length ? "Choose a model" : "No models found"}
                </option>
              )}
              {picker.models.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.provider} / {m.id}
                  {m.current && " (Pi default)"}
                </option>
              ))}
            </select>
            <div className="flex flex-col gap-1 text-[13px] leading-[19px] text-ink-muted">
              {!picker.models.length ? (
                <span>Configure a provider in Pi, then refresh models.</span>
              ) : (
                picker.saved &&
                !model && (
                  <span>
                    The saved model is unavailable. Choose a replacement.
                  </span>
                )
              )}
              {model && (
                <span>
                  Context window {model.window.toLocaleString()} tokens · Output
                  cap {model.output.toLocaleString()} tokens
                </span>
              )}
              <code className="text-xs break-all" translate="no">
                {picker.program}
              </code>
            </div>
            <p className="m-0 text-[13px] leading-[19px] text-ink-muted">
              This default applies to new reviews across your repositories
              unless a routing rule or explicit choice overrides it. Pi may send
              code to a remote provider.
            </p>
            {picker.replace && (
              <p className="m-0 text-[13px]">
                Saving replaces your existing CLI command and custom arguments
                with the Pi installation shown here.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={disabled || !model}
                onClick={() => void dispatch("save")}
                className="rounded-md bg-ink px-3 py-2 text-[13px] font-medium text-paper hover:opacity-85 disabled:opacity-50 pointer-coarse:min-h-11"
              >
                {state === "saving" ? "Saving…" : "Save review default"}
              </button>
              <span
                role="status"
                className="text-[13px] break-all text-ink-muted"
              >
                {state === "saved" ? "Saved" : "Current default"} · {current}
              </span>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
