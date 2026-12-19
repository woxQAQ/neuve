import { getRequest } from "@tanstack/react-start/server"
import { PiUnavailable, reviewPi } from "@neuve/harness/pi-catalog"

export async function chooseReviewModel(
  edit: { version: string; key: string } | null
) {
  try {
    const picker = await reviewPi(edit ?? undefined, getRequest().signal)
    return { ok: true as const, picker }
  } catch (error) {
    // Filesystem and settings validation errors may contain unrelated user settings.
    return {
      ok: false as const,
      message:
        error instanceof PiUnavailable
          ? error.message
          : "Could not access review settings. Check permissions and refresh models.",
    }
  }
}
