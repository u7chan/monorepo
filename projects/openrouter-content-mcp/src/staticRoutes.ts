export const staticRoutes = {
  "/manifest.webmanifest": asset(
    "manifest.webmanifest",
    "application/manifest+json",
    "no-cache",
  ),
  "/favicon.ico": asset("assets/favicon.ico", "image/x-icon"),
  "/apple-touch-icon.png": asset("assets/apple-touch-icon.png", "image/png"),
  "/icons/icon-192.png": asset("assets/icon-192.png", "image/png"),
  "/icons/icon-512.png": asset("assets/icon-512.png", "image/png"),
  "/icons/icon-maskable-512.png": asset(
    "assets/icon-maskable-512.png",
    "image/png",
  ),
}

function asset(
  path: string,
  contentType: string,
  cacheControl = "public, max-age=86400",
) {
  return new Response(Bun.file(new URL(`client/${path}`, import.meta.url)), {
    headers: { "content-type": contentType, "cache-control": cacheControl },
  })
}
