import * as z from "zod/v4"

const envSchema = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  ALLOWED_HOSTS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((host) => host.trim())
        .filter((host) => host !== ""),
    ),
})

export function loadConfig(env: Record<string, string | undefined>) {
  const specified = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value?.trim()),
  )
  const { HOST, PORT, ALLOWED_HOSTS } = envSchema.parse(specified)
  return { host: HOST, port: PORT, allowedHosts: ALLOWED_HOSTS }
}
