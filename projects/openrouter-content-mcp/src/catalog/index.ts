import { type Catalog, KINDS } from "../shared/contract"
import { fetchCosts } from "./costMaster"
import { type Fetch, reasonOf } from "./fetchJson"
import { fetchModels } from "./openrouter"

type CatalogOptions = { fetch?: Fetch; timeoutMs?: number }

export type LoadCatalog = ReturnType<typeof createCatalogLoader>

export function createCatalogLoader({
  fetch: send = fetch,
  timeoutMs = 10_000,
}: CatalogOptions = {}) {
  return async (costMasterUrl: string): Promise<Catalog> => {
    const errors: Catalog["errors"] = {}
    const orReport = <T>(source: keyof typeof errors, loading: Promise<T>) =>
      loading.catch((error: unknown) => {
        errors[source] = reasonOf(error)
        return undefined
      })

    const [cost, ...lists] = await Promise.all([
      costMasterUrl === ""
        ? undefined
        : orReport("cost", fetchCosts(send, costMasterUrl, timeoutMs)),
      ...KINDS.map((kind) =>
        orReport(kind, fetchModels(send, kind, timeoutMs)),
      ),
    ])

    const [image = [], speech = [], bgm = []] = lists.map((models) =>
      models?.map((model) => ({ ...model, ...cost?.costs.get(model.id) })),
    )
    return {
      models: { image, speech, bgm },
      costFetchedAt: cost?.fetchedAt,
      errors,
    }
  }
}
