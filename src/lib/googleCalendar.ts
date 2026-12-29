// Page /google-calendar: one or more Google calendars, for members only.
// The calendars can stay private: the server reads them through Google's "secret
// address in iCal format" (ACP setting) and sends only the events to the browser,
// never the address.
import ICAL from "ical.js";

import { getSetting } from "./settings";

const winston = (require.main as NodeJS.Module).require("winston");

const DAY = 24 * 60 * 60 * 1000;
const REFRESH = 15 * 60 * 1000;
const RETRY = 60 * 1000; // after a failed download
const MAX_AGE = DAY; // how long an old copy is used when Google cannot be reached
const TIMEOUT = 10 * 1000;
const MAX_SIZE = 5 * 1024 * 1024;
const MAX_OCCURRENCES = 20000; // per series, counted from its start
// Repeating events are expanded for this period only, once per download
const PAST = 366 * DAY;
const FUTURE = 2 * 366 * DAY;

export interface GoogleEvent {
  id: string;
  title: string;
  location: string;
  description: string;
  allDay: boolean;
  // all-day: YYYY-MM-DD, otherwise ISO 8601 in UTC; the end is exclusive
  start: string;
  end: string;
}

interface Series {
  event: ICAL.Event;
  // start times (epoch) of the occurrences that `changed` replaces
  replaced: Set<number>;
  changed: ICAL.Event[];
}

interface Feed {
  events: GoogleEvent[] | null;
  text: string; // of the last download, to skip the work when nothing changed
  expandedAt: number;
  fetchedAt: number;
  triedAt: number;
  loading: Promise<void> | null;
}

// One address per line. Only Google's iCal addresses, so the setting cannot be used
// to make the server request something else.
const ADDRESS = /^https:\/\/calendar\.google\.com\/calendar\/ical\/[^\s?#\\]+\.ics$/;
export const parseAddresses = (value: string): { valid: string[]; invalid: number } => {
  const all = [...new Set(value.split(/[\s,]+/).filter(Boolean))];
  const valid = all.filter((x) => ADDRESS.test(x) && !/\.\.|%2e/i.test(x));
  return { valid, invalid: all.length - valid.length };
};

const isCancelled = (event: ICAL.Event): boolean =>
  String(event.component.getFirstPropertyValue("status") || "").toUpperCase() === "CANCELLED";

export const parseCalendar = (text: string): Series[] => {
  const root = new ICAL.Component(ICAL.parse(text));
  const masters = new Map<string, Series>();
  const changes: ICAL.Event[] = [];
  root.getAllSubcomponents("vevent").forEach((component) => {
    // without `exceptions` ical.js searches all events for them, for every event
    const event = new ICAL.Event(component, { exceptions: [] });
    if (!event.startDate) {
      return;
    }
    if (event.isRecurrenceException()) {
      changes.push(event);
    } else {
      masters.set(event.uid, { event, replaced: new Set(), changed: [] });
    }
  });

  const loose: Series[] = [];
  changes.forEach((event) => {
    const master = masters.get(event.uid);
    if (master) {
      master.replaced.add(event.recurrenceId.toJSDate().getTime());
      master.changed.push(event);
    } else {
      loose.push({ event, replaced: new Set(), changed: [] });
    }
  });
  return [...masters.values(), ...loose];
};

const pad = (n: number) => String(n).padStart(2, "0");
const toText = (time: ICAL.Time) =>
  time.isDate
    ? `${time.year}-${pad(time.month)}-${pad(time.day)}`
    : time.toJSDate().toISOString();

const expand = ({ event, replaced, changed }: Series, from: number, to: number): GoogleEvent[] => {
  const result: GoogleEvent[] = [];

  const add = (event: ICAL.Event, start: ICAL.Time, end: ICAL.Time) => {
    if (isCancelled(event)) {
      return;
    }
    const startMs = start.toJSDate().getTime();
    const endMs = end.toJSDate().getTime();
    if (startMs >= to || (endMs <= from && startMs < from)) {
      return;
    }
    result.push({
      id: `${event.uid}-${startMs}`,
      title: event.summary || "",
      location: event.location || "",
      description: event.description || "",
      allDay: start.isDate,
      start: toText(start),
      end: toText(end),
    });
  };

  changed.forEach((change) => add(change, change.startDate, change.endDate));
  if (event.isRecurrenceException() || !event.isRecurring()) {
    add(event, event.startDate, event.endDate);
    return result;
  }
  const { duration } = event;
  const iterator = event.iterator();
  for (let i = 0; i < MAX_OCCURRENCES; i += 1) {
    const start = iterator.next();
    if (!start) {
      break;
    }
    const startMs = start.toJSDate().getTime();
    if (startMs >= to) {
      break;
    }
    if (!replaced.has(startMs)) {
      const end = start.clone();
      end.addDuration(duration);
      add(event, start, end);
    }
  }
  return result;
};

const pause = () => new Promise<void>((resolve) => { setImmediate(resolve); });

// Old weekly series have hundreds of occurrences, which takes ical.js a while in total;
// the forum can do other work between two series. A series that cannot be expanded (an
// impossible rule in an imported event) is left out instead of taking the page down.
export const expandAll = async (series: Series[], from: number, to: number) => {
  const events: GoogleEvent[] = [];
  let skipped = 0;
  for (let i = 0; i < series.length; i += 1) {
    try {
      events.push(...expand(series[i], from, to));
    } catch (err) {
      skipped += 1;
    }
    await pause(); // eslint-disable-line no-await-in-loop
  }
  return { events, skipped };
};

const feeds = new Map<string, Feed>();

// Google no longer knows the address (e.g. it was reset): do not keep showing a copy
class RefusedError extends Error {}

const download = async (address: string): Promise<string> => {
  const response = await fetch(address, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if ([401, 403, 404, 410].includes(response.status)) {
    throw new RefusedError(`HTTP ${response.status}`);
  }
  if (!response.ok || !response.body) {
    throw Error(`HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read(); // eslint-disable-line no-await-in-loop
    if (done || !value) {
      break;
    }
    size += value.length;
    if (size > MAX_SIZE) {
      reader.cancel().catch(() => undefined);
      throw Error("calendar too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const refresh = async (feed: Feed, address: string, name: string): Promise<void> => {
  const text = await download(address);
  const now = Date.now();
  if (!feed.events || text !== feed.text || now - feed.expandedAt > DAY) {
    let series: Series[];
    try {
      series = parseCalendar(text);
    } catch (err) {
      throw Error("not a valid iCal file"); // ical.js quotes the calendar in its error
    }
    const { events, skipped } = await expandAll(series, now - PAST, now + FUTURE);
    if (skipped) {
      winston.warn(`[plugin-calendar] ${name}: ${skipped} event(s) skipped`);
    }
    Object.assign(feed, { events, text, expandedAt: now });
  }
  feed.fetchedAt = now; // eslint-disable-line no-param-reassign
};

// An outdated copy is used right away while a new one is downloaded.
const getEvents = async (address: string, index: number): Promise<GoogleEvent[] | null> => {
  const feed: Feed = feeds.get(address) || {
    events: null, text: "", expandedAt: 0, fetchedAt: 0, triedAt: 0, loading: null,
  };
  feeds.set(address, feed);
  const now = Date.now();
  if (feed.events && now - feed.fetchedAt > MAX_AGE) {
    feed.events = null;
  }
  if (!feed.loading && now - feed.fetchedAt > REFRESH && now - feed.triedAt > RETRY) {
    const name = `Google calendar ${index + 1}`;
    feed.triedAt = now;
    feed.loading = refresh(feed, address, name)
      .catch((err: Error & { cause?: Error }) => {
        if (err instanceof RefusedError) {
          feed.events = null;
        }
        // never log the address: whoever has it can read the calendar
        const reason = [err.message, err.cause && err.cause.message].filter(Boolean).join(": ");
        winston.warn(
          `[plugin-calendar] ${name} not loaded: ${reason.split(address).join("[address]")}`
        );
      })
      .then(() => {
        feed.loading = null;
      });
  }
  if (!feed.events && feed.loading) {
    await feed.loading;
  }
  return feed.events;
};

export const getStatus = async (): Promise<{ configured: boolean; invalid: number }> => {
  const { valid, invalid } = parseAddresses(await getSetting("googleCalendars"));
  return { configured: valid.length > 0, invalid };
};

export const getGoogleEvents = async (from: number, to: number): Promise<GoogleEvent[]> => {
  const { valid } = parseAddresses(await getSetting("googleCalendars"));
  // forget calendars that were removed from the setting
  [...feeds.keys()].filter((x) => !valid.includes(x)).forEach((x) => feeds.delete(x));

  const loaded = await Promise.all(valid.map(getEvents));
  if (valid.length && loaded.every((x) => x === null)) {
    throw Error("[[calendar:google_unavailable]]");
  }
  // all-day dates count as UTC midnight here; a day of margin covers the difference
  return loaded
    .flatMap((events) => events || [])
    .filter((e) => Date.parse(e.start) < to + DAY && Date.parse(e.end) > from - DAY);
};
