import { longDate } from "../dates.js";
import { getJson } from "../http.js";
import type { Env, ExchangeCheck, SourceReport } from "../types.js";

const SITE = "European Central Bank";

export async function runExchange(env: Env, check: ExchangeCheck): Promise<SourceReport> {
  const { base: from, quote: to, date } = check;
  const bound = check.compare === "gte" ? "at least" : "at most";
  const question = `Was 1 ${from} worth ${bound} ${check.value} ${to} on ${longDate(date)}, according to the ${SITE}?`;
  const url = `https://api.frankfurter.dev/v1/${date}?base=${from}&symbols=${to}`;
  const base = { question, url, site: SITE };

  // Rates come out at about 16:00 in Frankfurt.
  const published = Date.parse(`${date}T17:00:00Z`) / 1000;
  const why = "That day's rate is not published yet.";
  if (env.now < published) return { ...base, finding: { state: "wait", why, after: published } };

  const data = await getJson<{ date: string; rates: Record<string, number> }>(env, url, SITE);
  const rate = data.rates[to];
  // For a day without a rate, this service returns the previous one instead.
  if (data.date !== date || rate === undefined) {
    const late = env.now < published + 86_400;
    return {
      ...base,
      finding: late
        ? { state: "wait", why, after: env.now + 3600 }
        : { state: "none", why: `The ${SITE} set no rate that day. It skips weekends and holidays.` },
    };
  }
  const yes = check.compare === "gte" ? rate >= check.value : rate <= check.value;
  const found = `The rate was ${rate} ${to} for 1 ${from}.`;
  return { ...base, finding: { state: yes ? "yes" : "no", found } };
}
