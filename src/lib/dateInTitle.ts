// "Date in title": topics whose main post contains an event get a suffix such as
//   "Borrel (Vrijdag 4-12-2026 @ Sociëteit)"
// Folded in from nodebb-plugin-dateintitle (same suffix format, so existing titles
// are recognised), with two changes: the date is computed in a configured time zone
// instead of the server's, and the suffix is refreshed when the main post is edited.

import { parse } from "./parse";
import { getSettings } from "./settings";
import validateEvent from "./validateEvent";
import { privilegeNames } from "./privileges";

const privileges = (require.main as NodeJS.Module).require("./src/privileges");
const slugify = (require.main as NodeJS.Module).require("./src/slugify");
const meta = (require.main as NodeJS.Module).require("./src/meta");

const MAX_LOCATION_LENGTH = 40;

const WEEKDAYS_NL = [
  "Zondag",
  "Maandag",
  "Dinsdag",
  "Woensdag",
  "Donderdag",
  "Vrijdag",
  "Zaterdag",
];

// Matches a suffix added by this feature or by the old dateintitle plugin, including
// the variants found in production titles: lowercase weekday, "@" without a space,
// brackets inside the location, 2-digit years, or no location at all.
const suffixRegExp = new RegExp(
  ` \\((?:${WEEKDAYS_NL.join("|")}) \\d{1,2}-\\d{1,2}-\\d{2,4}(?: ?@.*)?\\)$`,
  "i"
);

export const stripSuffix = (title: string): string =>
  title.replace(suffixRegExp, "");

// Calendar date parts of `ms` as seen in `timeZone`.
const datePartsIn = (ms: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "numeric",
    year: "numeric",
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  const weekdayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    get("weekday")
  );
  return {
    weekday: WEEKDAYS_NL[weekdayIndex],
    day: get("day"),
    month: get("month"),
    year: get("year"),
  };
};

export const makeSuffix = (
  startDate: number,
  location: string,
  timeZone: string
): string => {
  const { weekday, day, month, year } = datePartsIn(startDate, timeZone);
  // Titles are plain text; keep the location to one short line.
  let where = location.replace(/\s+/g, " ").replace(/[()]/g, "").trim() || "TBD";
  if (where.length > MAX_LOCATION_LENGTH) {
    where = `${where.slice(0, MAX_LOCATION_LENGTH - 1).trimEnd()}…`;
  }
  return ` (${weekday} ${day}-${month}-${year} @ ${where})`;
};

// Same conditions under which postSave keeps the event (otherwise it is stored as
// [event-invalid] and not shown): valid, the user may post events in the category,
// and mandatory events only from users who may post those.
// (These hooks only see main posts, so mainPostOnly doesn't matter here. The
// filter:plugin-calendar.event.post veto is not consulted; nothing uses it.)
// On an edit, the author or the editor (uids) may provide the privilege, as in postSave.
const eventCounts = async (
  event: NonNullable<ReturnType<typeof parse>>,
  cid: number,
  uids: number[]
): Promise<boolean> => {
  const [failed] = validateEvent(event);
  if (failed || !cid) {
    return false;
  }
  const can = async (privilege: string) => {
    for (const uid of uids.filter(Boolean)) {
      // eslint-disable-next-line no-await-in-loop
      if (await privileges.categories.can(privilege, cid, uid)) {
        return true;
      }
    }
    return false;
  };
  if (!(await can(privilegeNames.canPost))) {
    return false;
  }
  return !event.mandatory || can(privilegeNames.canMandatoryPost);
};

// Core checks the title length before this hook adds the date, and checks it again
// on every edit of the main post (the composer sends the full title). Keep
// title + date within the limit: shorten the title, and if even that doesn't
// leave room, drop the location from the date. Lengths are UTF-16 units like
// core's check, but the title is only cut between characters (no half emoji).
const MIN_TITLE = 10;
const fitTitle = (
  base: string,
  event: { startDate: number; location: string },
  timeZone: string
): string => {
  const max = parseInt(meta.config.maximumTitleLength, 10) || 255;
  let suffix = makeSuffix(event.startDate, event.location, timeZone);
  if (base.length + suffix.length <= max) {
    return base + suffix;
  }
  if (max - suffix.length - 1 < MIN_TITLE) {
    // " (Zaterdag 5-12-2026)": the old plugin's format without location
    suffix = makeSuffix(event.startDate, "", timeZone).replace(/ @ TBD\)$/, ")");
    if (base.length + suffix.length <= max) {
      return base + suffix;
    }
  }
  const room = max - suffix.length - 1;
  if (room < 1) {
    // a limit this small leaves no room for a date at all
    return base;
  }
  let cut = "";
  for (const char of graphemes(base)) {
    if (cut.length + char.length > room) {
      break;
    }
    cut += char;
  }
  return `${cut.trimEnd()}…${suffix}`;
};

// User-perceived characters, so flags and ZWJ emoji are never cut in half
// (falls back to code points without Intl.Segmenter).
function graphemes(str: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Segmenter } = Intl as any;
  if (typeof Segmenter !== "function") {
    return Array.from(str);
  }
  return Array.from(
    new Segmenter("nl", { granularity: "grapheme" }).segment(str),
    (s: { segment: string }) => s.segment
  );
}

const titleWithDate = async (
  title: string,
  content: string,
  cid: number,
  uids: number[]
): Promise<string | null> => {
  const { dateInTitle, dateInTitleTimeZone } = await getSettings();
  if (!dateInTitle || typeof title !== "string" || typeof content !== "string") {
    return null;
  }
  const base = stripSuffix(title);
  const parsed = parse(content);
  const event = parsed && (await eventCounts(parsed, cid, uids)) ? parsed : null;
  if (!event) {
    // Event removed from the main post: drop a stale suffix.
    return base !== title ? base : null;
  }
  return fitTitle(base, event, dateInTitleTimeZone);
};

interface TopicHookData {
  topic: { title?: string; slug?: string; tid?: number | string; cid?: number | string; uid?: number | string };
  data: { title?: string; content?: string; cid?: number | string; uid?: number | string };
}

const toInt = (x: unknown) => parseInt(String(x), 10) || 0;

export const topicCreate = async (data: TopicHookData): Promise<TopicHookData> => {
  const title = await titleWithDate(
    data.topic.title || "",
    data.data.content || "",
    toInt(data.topic.cid || data.data.cid),
    [toInt(data.data.uid || data.topic.uid)]
  );
  if (title !== null) {
    data.topic.title = title;
    data.data.title = title;
  }
  return data;
};

// Fired when the main post is edited; topic.title is only set if a title was sent.
export const topicEdit = async (data: TopicHookData): Promise<TopicHookData> => {
  // Only refresh titles that already carry a date: existing event topics without
  // one (e.g. from before the old plugin was installed) keep their title.
  if (!data.topic.title || stripSuffix(data.topic.title) === data.topic.title) {
    return data;
  }
  // topic.uid is the author, data.uid the editor: either may provide the
  // privilege, as in postSave
  const title = await titleWithDate(
    data.topic.title,
    data.data.content || "",
    toInt(data.topic.cid),
    [toInt(data.topic.uid), toInt(data.data.uid)]
  );
  if (title !== null) {
    data.topic.title = title;
    // core derives the slug from the title as sent (with the old date); keep it
    // based on the title without date, as on create, so links stay stable
    if (data.topic.tid && data.topic.slug) {
      data.topic.slug = `${data.topic.tid}/${slugify(stripSuffix(title)) || "topic"}`;
    }
  }
  return data;
};
