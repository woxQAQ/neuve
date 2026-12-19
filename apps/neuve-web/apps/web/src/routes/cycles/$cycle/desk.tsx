import { createFileRoute, redirect } from "@tanstack/react-router"
import { Ulid } from "@neuve/records-schema"

import { loadCycleEntry } from "@/server/review-cycle"

/**
 * A review cycle's review desk (the review card's second link), at
 * `/cycles/<cycle>/desk` under the app's base: across all the cycle's
 * batches, its first human-required unit that waits, else its first unit
 * that waits, else its first unit (`cycleEntry`). A cycle with no unit to
 * open yet shows the cycle's own address.
 */
export const Route = createFileRoute("/cycles/$cycle/desk")({
  loader: async ({ params }) => {
    const unitId = Ulid.safeParse(params.cycle).success
      ? await loadCycleEntry({ data: { cycle: params.cycle } })
      : undefined
    if (unitId)
      throw redirect({
        to: "/review/$unitId",
        params: { unitId },
        replace: true,
      })
    throw redirect({
      to: "/cycles/$cycle",
      params: { cycle: params.cycle },
      replace: true,
    })
  },
})
