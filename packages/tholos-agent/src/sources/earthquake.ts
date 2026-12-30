import { addDays, endOfDay, longDate } from "../dates.js";
import { getJson } from "../http.js";
import type { EarthquakeCheck, Env, SourceReport } from "../types.js";
import { getPlace, placeLabel } from "./places.js";

const SITE = "USGS";

interface Quakes {
  features: { properties: { mag: number; place: string | null } }[];
}

export async function runEarthquake(env: Env, check: EarthquakeCheck): Promise<SourceReport> {
  const { near } = check;
  const place = near ? await getPlace(env, near.placeId) : null;
  const where = near && place ? `within ${near.km} km of ${placeLabel(place)}` : "anywhere on Earth";
  const when = longDate(check.date);
  const question = `Was there an earthquake of magnitude ${check.magnitude} or more ${where} on ${when} (UTC), according to ${SITE}?`;
  const url =
    `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson` +
    `&start=${check.date}&end=${addDays(check.date, 1)}&minmag=${check.magnitude}` +
    (near && place
      ? `&lat=${place.latitude.toFixed(2)}&lon=${place.longitude.toFixed(2)}&maxradiuskm=${near.km}`
      : "");
  const base = { question, url, site: SITE };

  const over = endOfDay(check.date, "UTC");
  if (env.now < over) {
    return { ...base, finding: { state: "wait", why: `${when} is not over yet (UTC).`, after: over } };
  }
  const { features } = await getJson<Quakes>(env, url, SITE);
  const [strongest] = features.map((f) => f.properties).sort((a, b) => b.mag - a.mag);
  if (!strongest) return { ...base, finding: { state: "no", found: `${SITE} lists none.` } };
  const found =
    `${SITE} lists ${features.length}. ` +
    `The strongest was magnitude ${strongest.mag}, ${strongest.place ?? "with no place given"}.`;
  return { ...base, finding: { state: "yes", found } };
}
