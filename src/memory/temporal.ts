import type { TimeRef } from "../types.js";

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

const WEEKDAYS: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};

function partsInZone(date: Date, timezone: string) {
  const dtf = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(date)) p[part.type] = part.value;
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second),
  };
}

function zoneOffsetMs(date: Date, timezone: string): number {
  const p = partsInZone(date, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - date.getTime();
}

export function localDayStart(year: number, month0: number, day: number, timezone: string): Date {
  const guess = Date.UTC(year, month0, day, 0, 0, 0);
  const offset = zoneOffsetMs(new Date(guess), timezone);
  return new Date(guess - offset);
}

export function dayRef(year: number, month0: number, day: number, timezone: string, label?: string): TimeRef {
  const start = localDayStart(year, month0, day, timezone);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1);
  return {
    start: start.toISOString(),
    end: end.toISOString(),
    label: label ?? `${day} ${["January","February","March","April","May","June","July","August","September","October","November","December"][month0]} ${year}`,
  };
}

/**
 * Turns "3 November", "on 3 Nov 2026", "last Tuesday", "Monday", "yesterday",
 * "today", "last week" into an absolute instant range in the user's zone.
 *
 * Deliberately deterministic: the model never sees the raw phrase and never
 * decides what day it was. Returns null when the text carries no time reference.
 */
export function resolveTimeReference(text: string, now: Date, timezone: string): TimeRef | null {
  const t = text.toLowerCase();
  const nowParts = partsInZone(now, timezone);

  const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  const dmy = t.match(new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+" + MONTH_RE + "\\b(?:\\s+(\\d{4}))?"));
  const mdy = t.match(new RegExp("\\b" + MONTH_RE + "\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:\\s+(\\d{4}))?"));

  if (dmy || mdy) {
    const day = dmy ? Number(dmy[1]) : Number(mdy![2]);
    const month0 = MONTHS[dmy ? dmy[2] : mdy![1]];
    const yearText = dmy ? dmy[3] : mdy![3];
    let year = yearText ? Number(yearText) : nowParts.year;
    if (!yearText) {
      const candidate = localDayStart(year, month0, day, timezone);
      if (candidate.getTime() > now.getTime()) year -= 1;
    }
    return dayRef(year, month0, day, timezone);
  }

  if (/\byesterday\b/.test(t)) {
    const d = new Date(localDayStart(nowParts.year, nowParts.month - 1, nowParts.day, timezone).getTime() - 86400000);
    const p = partsInZone(d, timezone);
    return dayRef(p.year, p.month - 1, p.day, timezone, "yesterday");
  }
  if (/\btoday\b/.test(t)) {
    return dayRef(nowParts.year, nowParts.month - 1, nowParts.day, timezone, "today");
  }

  const wd = t.match(/\b(?:(last|this)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (wd) {
    const target = WEEKDAYS[wd[2]];
    const today = localDayStart(nowParts.year, nowParts.month - 1, nowParts.day, timezone);
    const todayDow = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day)).getUTCDay();
    let back = (todayDow - target + 7) % 7;
    if (back === 0) back = 7; // "Monday" said on a Monday means the one before
    if (wd[1] === "this" && back === 7) back = 0;
    const d = new Date(today.getTime() - back * 86400000);
    const p = partsInZone(d, timezone);
    return dayRef(p.year, p.month - 1, p.day, timezone, wd[0]);
  }

  if (/\blast week\b/.test(t)) {
    const today = localDayStart(nowParts.year, nowParts.month - 1, nowParts.day, timezone);
    const start = new Date(today.getTime() - 7 * 86400000);
    const p = partsInZone(start, timezone);
    const s = localDayStart(p.year, p.month - 1, p.day, timezone);
    return { start: s.toISOString(), end: new Date(today.getTime() - 1).toISOString(), label: "last week" };
  }

  return null;
}
