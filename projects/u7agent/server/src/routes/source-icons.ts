import type { Context } from "hono";
import type { PutSourceIconBody } from "../schema";
import type { SourceIconsService } from "../source-icons";

export function createSourceIconRoutes({ sourceIcons }: { sourceIcons: SourceIconsService }) {
  const idOf = (c: Context): string => c.req.param("id") ?? "";
  return {
    get: (c: Context) => {
      const icon = sourceIcons.get(idOf(c));
      if (!icon) return c.json({ error: "Source icon not found" }, 404);
      return c.body(new Uint8Array(icon.data), 200, {
        "Content-Type": icon.mime,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
    },
    put: (c: Context, body: PutSourceIconBody) => {
      sourceIcons.put(idOf(c), body);
      return c.json({ ok: true as const });
    },
    remove: (c: Context) => {
      sourceIcons.remove(idOf(c));
      return c.json({ ok: true as const });
    },
  };
}
