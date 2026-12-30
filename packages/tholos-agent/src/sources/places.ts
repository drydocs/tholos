import { getJson } from "../http.js";
import { NeedsDetail, type Env, type PlaceName } from "../types.js";

const SITE = "Open-Meteo";
const API = "https://geocoding-api.open-meteo.com/v1";

export interface Place {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  timezone: string;
  population?: number;
  country?: string;
  country_code?: string;
  admin1?: string;
}

export function getPlace(env: Env, id: number): Promise<Place> {
  return getJson<Place>(env, `${API}/get?id=${id}`, SITE);
}

/** "Lagos, Nigeria", or "Portland, Oregon, United States". */
export function placeLabel(place: Place): string {
  const parts = [place.name, place.admin1, place.country].filter((p) => p !== undefined);
  return [...new Set(parts)].join(", ");
}

/** For comparing names: no accents, no capitals. */
export function plain(text: string | undefined): string {
  return (text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export async function findPlace(env: Env, wanted: PlaceName): Promise<Place> {
  const { results = [] } = await getJson<{ results?: Place[] }>(
    env,
    `${API}/search?name=${encodeURIComponent(wanted.name)}&count=20`,
    SITE,
  );
  const country = plain(wanted.country ?? "");
  const [first, second] = results
    .filter((p) => !country || [p.country, p.country_code, p.admin1].some((c) => plain(c) === country))
    .sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
  if (!first) {
    const where = wanted.country ? `${wanted.name}, ${wanted.country}` : wanted.name;
    throw new NeedsDetail(`I can't find a place called ${where}. Which city do you mean?`);
  }
  // Two places of similar size share the name: a guess could answer the wrong question.
  if (!country && second && (second.population ?? 0) * 4 > (first.population ?? 0)) {
    throw new NeedsDetail(
      `Do you mean ${placeLabel(first)} or ${placeLabel(second)}? Add the country or state.`,
    );
  }
  return first;
}
