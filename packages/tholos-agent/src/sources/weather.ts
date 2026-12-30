import { addDays, dayIn, endOfDay, longDate } from "../dates.js";
import { getJson } from "../http.js";
import {
  SourceUnavailable,
  type Env,
  type Measure,
  type SourceReport,
  type WeatherCheck,
} from "../types.js";
import { getPlace, placeLabel } from "./places.js";

const SITE = "Open-Meteo";
/** How far back this address keeps past days. */
const DAYS_KEPT = 90;

const MEASURES: Record<Measure, { field: string; unit: string; label: string }> = {
  rain: { field: "rain_sum", unit: "mm", label: "the total rainfall" },
  snow: { field: "snowfall_sum", unit: "cm", label: "the total snowfall" },
  high: { field: "temperature_2m_max", unit: "°C", label: "the highest temperature" },
  low: { field: "temperature_2m_min", unit: "°C", label: "the lowest temperature" },
  wind: { field: "wind_speed_10m_max", unit: "km/h", label: "the strongest wind" },
};

export async function runWeather(env: Env, check: WeatherCheck): Promise<SourceReport> {
  const place = await getPlace(env, check.placeId);
  const { field, unit, label } = MEASURES[check.measure];
  const where = placeLabel(place);
  const when = longDate(check.date);
  const bound = check.compare === "gte" ? "at least" : "at most";
  const question =
    check.measure === "rain" && check.compare === "gte" && check.value === 0.1
      ? `Did it rain in ${where} on ${when} (0.1 mm or more, according to ${SITE})?`
      : `Was ${label} in ${where} ${bound} ${check.value} ${unit} on ${when}, according to ${SITE}?`;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude.toFixed(2)}` +
    `&longitude=${place.longitude.toFixed(2)}&daily=${field}&timezone=auto` +
    `&start_date=${check.date}&end_date=${check.date}`;
  const base = { question, url, site: SITE };

  const over = endOfDay(check.date, place.timezone);
  if (env.now < over) {
    const why = `${when} is not over in ${place.name} yet.`;
    return { ...base, finding: { state: "wait", why, after: over } };
  }
  if (check.date < addDays(dayIn(env.now, place.timezone), -DAYS_KEPT)) {
    const why = `Weather can only be checked for the last ${DAYS_KEPT} days.`;
    return { ...base, finding: { state: "none", why } };
  }
  const { daily } = await getJson<{ daily?: Record<string, unknown[]> }>(env, url, SITE);
  const value = daily?.[field]?.[0];
  if (daily?.["time"]?.[0] !== check.date || typeof value !== "number") {
    throw new SourceUnavailable(`${SITE} has no value for that day yet.`);
  }
  const yes = check.compare === "gte" ? value >= check.value : value <= check.value;
  const found = `${SITE} gives ${label} as ${value} ${unit}.`;
  return { ...base, finding: { state: yes ? "yes" : "no", found } };
}
