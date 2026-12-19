import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import { chooseReviewModel } from "./review-model.server"

const fingerprint = z.string().regex(/^[a-f0-9]{20}$/)

// Discovery starts a local process, so both actions require a same-origin POST.
export const reviewModel = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({ version: fingerprint, key: fingerprint }).nullable()
  )
  .handler(({ data }) => chooseReviewModel(data))
