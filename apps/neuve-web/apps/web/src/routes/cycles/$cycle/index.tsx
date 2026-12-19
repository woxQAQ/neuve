import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router"
import { Ulid } from "@neuve/records-schema"
import { HomePage } from "@workspace/ui/neuve/home/home-screen"
import { ReviewsSkeleton } from "@workspace/ui/neuve/states/skeletons"

import { useChosenList } from "@/components/chosen-list"
import { PENDING, RouteError } from "@/components/route-states"
import { loadHome } from "@/server/home-load"

/**
 * The home list scoped to one review shows every batch, the lane counts
 * across all batches and "Open next" on the first human-required unit
 * that waits. The live stream reloads it as Records moves.
 */
export const Route = createFileRoute("/cycles/$cycle/")({
  loader: async ({ params }) => {
    if (!Ulid.safeParse(params.cycle).success) throw notFound()
    const load = await loadHome({ data: { page: 1, cycle: params.cycle } })
    // A cycle Records doesn't hold here is not found, as any unknown address.
    if (load.status !== "ready" || load.data.lists.all.reviews.length === 0)
      throw notFound()
    return load
  },
  head: () => ({ meta: [{ title: "Review · Neuve" }] }),
  ...PENDING,
  pendingMs: 1000,
  pendingComponent: ReviewsSkeleton,
  errorComponent: RouteError,
  component: CycleRoute,
})

function CycleRoute() {
  const navigate = useNavigate()
  // Once a filter is pressed, the control shows it while the list loads.
  const chosen = useChosenList()
  return (
    <HomePage
      load={Route.useLoaderData()}
      filter="all"
      chosen={chosen?.filter}
      // Either filter leaves the one review for the whole list.
      onFilterChange={(filter) =>
        void navigate({
          to: "/",
          search: { filter: filter === "all" ? "all" : undefined },
          resetScroll: false,
        })
      }
    />
  )
}
