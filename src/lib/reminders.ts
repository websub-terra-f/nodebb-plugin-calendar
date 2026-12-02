import { callbackify } from "util";

import { getAll as getResponses, getUserResponse } from "./responses";
import { getEventsEndingAfter, escapeEvent, Event } from "./event";
import { filterUidsByPid } from "./privileges";
import { getOccurencesOfRepetition, repeats } from "./repetition";
import eventTemplate from "./templates";
import { getSetting } from "./settings";

const {
  create: createNotif,
  push: pushNotif,
} = (require.main as NodeJS.Module).require("./src/notifications");
const { getPostFields } = (require.main as NodeJS.Module).require("./src/posts");
const privileges = (require.main as NodeJS.Module).require("./src/privileges");
const meta = (require.main as NodeJS.Module).require("./src/meta");
const {
  getUidsFromSet,
  getUserFields,
  getSettings: getUserSettings,
} = (require.main as NodeJS.Module).require("./src/user");
const { send: sendEmail } = (require.main as NodeJS.Module).require("./src/emailer");
const nconf = (require.main as NodeJS.Module).require("nconf");
const winston = (require.main as NodeJS.Module).require("winston");
const translator = (require.main as NodeJS.Module).require("./src/translator");

// User text as a translation argument: no nested tokens, and no commas (which would
// split the argument).
export const translationArg = (str: string): string =>
  translator.escape(String(str || "")).replace(/,/g, "&#44;");

// Email subjects are plain text, but the emailer only undoes lodash's five entities;
// event names are stored validator-escaped (&#x27; &#x2F;) and translation args
// carry &#44; and &lsqb;. Decode all of them; keep "[[" from becoming a token again
// when the emailer translates the subject.
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  lsqb: "[",
  rsqb: "]",
};
export const plainSubject = (str: string): string =>
  str
    .replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] === "#") {
        const n =
          code[1].toLowerCase() === "x"
            ? parseInt(code.slice(2), 16)
            : parseInt(code.slice(1), 10);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
      }
      return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
    })
    .replace(/\[\[/g, "[​[");

const emailNotification = async ({
  uid,
  event,
  message,
}: {
  uid: number;
  event: Event;
  message: string;
}) => {
  if (parseInt(meta.config.disableEmailSubscriptions, 10) === 1) {
    return;
  }

  const [userData, userSettings, response] = await Promise.all([
    getUserFields(uid, ["username", "userslug"]),
    getUserSettings(uid),
    // throws no-privileges for someone who may view but not respond (mandatory
    // events notify all viewers): treat that as "no response yet"
    getUserResponse({ pid: event.pid, uid, day: event.day }).catch((err) => {
      if (err && err.message === "[[error:no-privileges]]") {
        return undefined;
      }
      throw err; // logged per recipient in notify
    }),
  ]);

  if (userSettings.sendPostNotifications) {
    const parsed = await escapeEvent(event);
    parsed.responses = response ? { [uid]: response } : {};

    // The card contains [[calendar:...]]/[[moment:...]] tokens and v4's emailer only
    // renders (no translation), so translate it here in the recipient's language.
    const lang = userSettings.userLang || meta.config.defaultLang || "en-GB";
    const content = await translator.translate(
      await eventTemplate({ event: parsed, uid, isEmail: true }),
      lang
    );

    /* eslint-disable camelcase */
    await sendEmail("notif_plugin_calendar_event_reminder", uid, {
      pid: event.pid,
      // core prefixes the subject with [site title] itself
      subject: plainSubject(
        await translator.translate(
          `[[calendar:event_starting, ${message}, ${translationArg(event.name)}]]`,
          lang
        )
      ),
      content: content.replace(/"\/\//g, '"https://'),
      site_title: meta.config.title || "NodeBB",
      username: userData.username,
      userslug: userData.userslug,
      url: `${nconf.get("url")}/post/${event.pid}`,
      base_url: nconf.get("url"),
    });
    /* eslint-enable camelcase */
  }
};

const notify = async ({
  event,
  reminder,
  message,
}: {
  event: Event;
  reminder?: number;
  message: string;
}): Promise<void> => {
  let uids;

  // if event is mandatory, notify all the users who can view it
  if (event.mandatory) {
    const all = await getUidsFromSet("users:joindate", 0, -1);
    uids = await filterUidsByPid(all, event.pid);
  } else {
    let users;

    // if reminder is for the event start
    // notify 'maybe' and 'yes' responders
    // otherwise, notify only 'yes' responders
    if (reminder === 0) {
      const responses = await getResponses({
        pid: event.pid,
        selection: ["yes", "maybe"],
      });
      users = [...responses.yes, ...responses.maybe];
    } else {
      const responses = await getResponses({
        pid: event.pid,
        selection: ["yes"],
      });
      users = responses.yes;
    }
    uids = users.map((u) => u.uid);
  }

  const postData = await getPostFields(event.pid, ["tid", "content", "title"]);

  // Only people who may read the topic: the emails below don't go through
  // filter:notification.push, and topic-level rules (e.g. topic-blacklist, which
  // wraps this function) would otherwise be skipped.
  const readers: number[] = await privileges.topics.filterUids(
    "topics:read",
    postData.tid,
    uids
  );

  const notif = await createNotif({
    bodyShort: `[[calendar:event_starting, ${message}, ${translationArg(event.name)}]]`,
    bodyLong: postData.content,
    nid: `plugin-calendar:events:pid:${event.pid}:event_starting`,
    pid: event.pid,
    tid: postData.tid,
    from: event.uid,
    path: `/post/${event.pid}`,
  });
  await pushNotif(notif, readers);

  // one failing address must not stop the emails to everyone else
  await Promise.all(
    readers.map((uid) =>
      emailNotification({ uid, event, message }).catch((err) => {
        winston.warn(
          `[plugin-calendar] Reminder email to uid ${uid} for pid ${event.pid} failed: ${err.message}`
        );
      })
    )
  );
};

let daemonStarted = false;
const initNotifierDaemon = async (): Promise<void> => {
  // static:app.load is fired again when routes are reloaded; only start once
  if (daemonStarted) {
    return;
  }
  daemonStarted = true;

  // sec between checking for reminders
  // pulled from settings
  let checkingInterval = await getSetting("checkingInterval");

  winston.verbose(`[plugins/calendar] Notifier Daemon initialized with
    interval of ${checkingInterval} seconds`);

  let lastEnd = Date.now();

  const checkReminders = callbackify(async () => {
    checkingInterval = await getSetting("checkingInterval");
    // timespan we check is a checkingInterval in the future
    // so as to avoid sending notifications too late
    const start = lastEnd;
    const end = Date.now() + checkingInterval * 1000;
    lastEnd = end;

    const events = await getEventsEndingAfter(start);

    const occurences = events.flatMap((event) => {
      if (repeats(event)) {
        const max = Math.max(0, ...event.reminders);
        return getOccurencesOfRepetition(event, start, end + max);
      }
      return event;
    });

    const mapped = occurences.map((event) => {
      const reminder = [0, ...event.reminders].find((r) => {
        const remDate = event.startDate - r;
        return remDate > start && remDate <= end;
      });
      if (!Number.isFinite(reminder)) {
        return null;
      }
      const message = `[[moment:time-in, ${event.startDate - start}]]`;
      return { event, reminder, message };
    });

    // TS can't figure out that filtered can't include `null` values
    const filtered = mapped.filter(Boolean) as {
      event: Event;
      reminder?: number;
      message: string;
    }[];

    await Promise.all(filtered.map(notify));
  });

  const daemon = () => {
    checkReminders((err) => {
      if (err) {
        winston.error(err);
      }
      setTimeout(daemon, checkingInterval * 1000);
    });
  };
  daemon();
};

export { initNotifierDaemon, notify };
