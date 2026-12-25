import { defaultContainerIconCache, type ContainerIconCache } from "../services/containerIcon";
import { fetchContainers } from "../services/docker";
import type { Container } from "../types/container";

export type ContainerLoader = () => Promise<Container[]>;

export interface ContainerIconParams {
  id: string;
}

const loadAllContainers: ContainerLoader = () => fetchContainers(true);

export async function getContainerIcon(
  _req: Request,
  params: ContainerIconParams,
  loadContainers: ContainerLoader = loadAllContainers,
  iconCache: ContainerIconCache = defaultContainerIconCache,
): Promise<Response> {
  try {
    const containers = await loadContainers();
    const container = containers.find((item) => item.id === params.id);
    if (!container) {
      return Response.json({ error: "Container not found" }, { status: 404 });
    }

    const result = await iconCache.resolve(container);
    if (result.kind === "none") {
      return new Response(null, {
        status: 204,
        headers: {
          "Cache-Control": "no-store",
        },
      });
    }

    return new Response(Buffer.from(result.icon.body), {
      status: 200,
      headers: {
        "Content-Type": result.icon.contentType,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    console.error("Error fetching container icon:", error);
    return Response.json(
      {
        error: "Failed to fetch container icon",
        message: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
