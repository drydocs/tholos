import { SourceUnavailable, type Env } from "./types.js";

/** Addresses are always built by this package, never taken from a user. */
export async function getJson<T>(env: Env, url: string, site: string): Promise<T> {
  let response: Response;
  try {
    response = await env.fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error" });
  } catch {
    throw new SourceUnavailable(`${site} did not answer. Try again in a minute.`);
  }
  if (!response.ok) {
    throw new SourceUnavailable(`${site} answered with an error (${response.status}).`);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new SourceUnavailable(`${site} sent something that could not be read.`);
  }
}
