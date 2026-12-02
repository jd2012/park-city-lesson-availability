const LIMIT = 5 * 1024 * 1024;
const CODES = new Map([["18190", "ski"], ["18195", "snowboard"]]);
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

function* rows(text) {
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
  let row = [];
  let offset = 0;
  while (offset < text.length) {
    field.lastIndex = offset;
    const match = field.exec(text);
    if (!match) throw new Error("Malformed CSV.");
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    offset = field.lastIndex;
    if (match[3] !== ",") {
      if (row.some(Boolean)) yield row;
      row = [];
    }
  }
  if (row.length) yield [...row, ""];
}

function dateKey(year, month, day) {
  const key = [year, month, day].map((n, i) => String(n).padStart(i ? 2 : 4, "0")).join("-");
  const parsed = new Date(key + "T00:00:00Z");
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== key) {
    throw new Error("Invalid date in the report.");
  }
  return key;
}

function reportDate(value) {
  const match = /^([A-Za-z]{3}) (\d{1,2}) (\d{4})$/.exec(value);
  if (!match) throw new Error("Invalid report date range.");
  return dateKey(+match[3], MONTHS.indexOf(match[1]) + 1, +match[2]);
}

export function parseReport(text, range = {}) {
  const records = rows(text.replace(/^\uFEFF/, ""));
  const header = records.next().value ?? [];
  const columns = new Map(header.map((name, i) => [name, i]));
  if (!["begindate", "enddate", "category_or_activity_code", "day1", "date1"].every(key => columns.has(key))) {
    throw new Error("Choose a Ski School Summary CSV with daily dates and counts.");
  }
  const days = new Map();
  for (const row of records) {
    const value = name => row[columns.get(name)]?.trim() ?? "";
    const discipline = CODES.get(value("category_or_activity_code"));
    if (!discipline) continue;
    const begin = reportDate(value("begindate"));
    const end = reportDate(value("enddate"));
    if (begin > end) throw new Error("Invalid report date range.");
    if (range.begin && (range.begin !== begin || range.end !== end)) throw new Error("Inconsistent report date range.");
    range.begin = begin;
    range.end = end;
    for (let n = 1; n <= 25; n++) {
      const raw = value("date" + n);
      if (!raw) continue;
      const parts = /^(\d{1,2})\/(\d{1,2})$/.exec(raw);
      if (!parts) throw new Error("Invalid daily date.");
      const monthDay = parts.slice(1).map(part => part.padStart(2, "0")).join("-");
      const year = +begin.slice(0, 4) + Number(monthDay < begin.slice(5));
      const day = dateKey(year, +parts[1], +parts[2]);
      if (day < begin || day > end) throw new Error(`A daily date is outside the report range. Invalid date: ${day}. Expected range: ${begin} to ${end}.`);
      const count = value("day" + n);
      if (!/^\d+$/.test(count) || !Number.isSafeInteger(+count)) {
        throw new Error("Invalid " + discipline + " count for " + day + ".");
      }
      const entry = days.get(day) ?? {};
      if (discipline in entry) throw new Error("Duplicate " + discipline + " count for " + day + ".");
      entry[discipline] = +count;
      days.set(day, entry);
    }
  }
  const dates = [...days.keys()].sort();
  if (!dates.length || [...days.values()].some(day => Object.keys(day).length !== 2)) {
    throw new Error("Both ski and snowboard counts are required for every date.");
  }
  if ((Date.parse(dates.at(-1)) - Date.parse(dates[0])) / 86400000 + 1 !== dates.length) {
    throw new Error("The report has missing dates.");
  }
  return Object.fromEntries(dates.map(day => [day, days.get(day)]));
}

function json(data, status = 200) {
  return Response.json(data, {status, headers: {"Cache-Control": "no-store"}});
}

export async function onRequestGet({request, env}) {
  if (!env.AVAILABILITY_DB) return json({error: "Upload storage is unavailable."}, 503);
  const baseline = await env.ASSETS.fetch(new URL("/data.json", request.url));
  if (!baseline.ok) return json({error: "Calendar data is unavailable."}, 503);
  const data = await baseline.json();
  const {results} = await env.AVAILABILITY_DB.prepare("SELECT base, report FROM availability_reports").all();
  for (const {base, report} of results) {
    const payload = JSON.parse(report);
    if (base === "canyons") Object.assign(data, payload);
    if (base === "mountain") data.mountainVillage = {...data.mountainVillage, ...payload};
  }
  return json(data);
}

export async function onRequestPost({request, env}) {
  const url = new URL(request.url);
  const base = url.searchParams.get("base");
  const duration = url.searchParams.get("duration") ?? "full";
  if (!["half", "full"].includes(duration)) return json({error: "Select a report duration."}, 400);
  if (request.headers.get("Origin") !== url.origin) return json({error: "Open the calendar to upload."}, 403);
  if (!["canyons", "mountain"].includes(base)) return json({error: "Select a village."}, 400);
  if (!/^text\/csv(?:;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
    return json({error: "Choose a CSV file."}, 415);
  }
  if (!env.AVAILABILITY_DB) return json({error: "Upload storage is unavailable."}, 503);
  if (!request.body) return json({error: "Choose a CSV file."}, 400);
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let bytes = 0;
  let csv = "";
  let availability;
  const range = {};
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > LIMIT) {
        await reader.cancel();
        return json({error: "CSV exceeds the 5 MB limit."}, 413);
      }
      csv += decoder.decode(value, {stream: true});
    }
    availability = parseReport(csv + decoder.decode(), range);
  } catch (error) {
    await reader.cancel().catch(() => {});
    return json({error: error instanceof TypeError ? "Choose a UTF-8 CSV file." : error.message}, 400);
  }
  const lastDate = Object.keys(availability).sort().at(-1);
  if (lastDate < range.end && url.searchParams.get("confirmEarlyEnd") !== "1") {
    return json({confirmationRequired: true, lastDate, expectedEnd: range.end, error: `The last CSV date (${lastDate}) is before the report end date (${range.end}). Publishing will replace this village's selected duration report with the uploaded dates only.`}, 409);
  }
  const report = {updatedAt: new Date().toISOString(), source: "Site CSV upload", availability};
  const stored = duration === "half" ? {halfDay: report} : report;
  await env.AVAILABILITY_DB.prepare(
    "INSERT INTO availability_reports (base, report) VALUES (?, ?) ON CONFLICT(base) DO UPDATE SET report = CASE WHEN json_type(excluded.report, '$.halfDay') IS NOT NULL THEN json_set(availability_reports.report, '$.halfDay', json_extract(excluded.report, '$.halfDay')) ELSE json_set(availability_reports.report, '$.availability', json_extract(excluded.report, '$.availability'), '$.updatedAt', json_extract(excluded.report, '$.updatedAt'), '$.source', json_extract(excluded.report, '$.source')) END"
  ).bind(base, JSON.stringify(stored)).run();
  return json({report, duration});
}
