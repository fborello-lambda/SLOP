// The default address of the app server (#36).
// Keep the host as printed: the app's session cookie belongs to that host, not to "localhost".

export const DEFAULT_APP_URL = "http://127.0.0.1:5173/";

/** The address of the app, from the environment, or null for `off` (the app is not public yet). A bad value stops the build. */
export function appUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.SLOP_APP_URL ?? DEFAULT_APP_URL;
  if (raw === "off") return null;
  if (raw === "") throw new Error("SLOP_APP_URL is empty; unset it to use the default, or give off or a full http(s) URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`SLOP_APP_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`SLOP_APP_URL must use http or https: ${raw}`);
  }
  return url.href;
}
