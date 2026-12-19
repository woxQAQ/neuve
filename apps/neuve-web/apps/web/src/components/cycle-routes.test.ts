/**
 * `/cycles/<cycle>` shows every batch and the whole cycle's lanes.
 * `/cycles/<cycle>/desk` opens the unit chosen across all its batches.
 * The loaders run with the BFF's reads replaced to cover cycles with
 * and without a unit to open, and a malformed cycle.
 * The replacement is a module mock, which Bun never undoes in a process, so
 * the loaders run in a child process (`fixtures/cycle-route-loaders.ts`) and
 * this file reads what each one did.
 */
import { beforeAll, describe, expect, test } from "bun:test"
import { join } from "node:path"

import { CYCLE } from "./fixtures/cycle-route-loaders"
import type { Results } from "./fixtures/cycle-route-loaders"

let results: Results

beforeAll(async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "fixtures/cycle-route-loaders.ts"),
    ],
    { stdout: "pipe", stderr: "pipe" }
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect(exitCode, stderr).toBe(0)
  const line = stdout.split("\n").find((each) => each.startsWith("{"))
  results = JSON.parse(line ?? "{}") as Results
  // A cold child loads the web app's modules: about 20 s of disk wait was measured on a busy machine.
}, 120_000)

describe("/cycles/<cycle>", () => {
  test("is the home list scoped to the cycle, not a redirect to its first batch", () => {
    expect(results.cycle).toEqual({
      returned: {
        status: "ready",
        data: { lists: { all: { reviews: [{ id: CYCLE }] } } },
      },
    })
    expect(results.cycleAsked).toEqual({ data: { page: 1, cycle: CYCLE } })
  })

  test("a malformed cycle, or one Records doesn't hold, is not found", () => {
    expect(results.cycleMalformed).toEqual({ notFound: true })
    expect(results.cycleUnknown).toEqual({ notFound: true })
  })
})

describe("/cycles/<cycle>/desk", () => {
  test("opens the unit the cycle's desk entry chooses", () => {
    expect(results.deskWithUnit).toMatchObject({
      redirect: {
        to: "/review/$unitId",
        params: { unitId: "unit-3" },
        replace: true,
      },
    })
  })

  test("with no unit to open, goes to the cycle's address", () => {
    expect(results.deskWithoutUnit).toMatchObject({
      redirect: {
        to: "/cycles/$cycle",
        params: { cycle: CYCLE },
        replace: true,
      },
    })
  })
})

describe("/", () => {
  // Why: the router keys a page's load by these deps; were the filter one of
  // them, a press on All or "Waiting on you" would wait on a new load again.
  test("a switch between the lists keeps the page's load: the filter is no part of its key", () => {
    const [first, firstAll, second, secondAll] = results.homeKeys
    expect(firstAll).toEqual(first)
    expect(secondAll).toEqual(second)
    expect(second).not.toEqual(first)
  })
})
