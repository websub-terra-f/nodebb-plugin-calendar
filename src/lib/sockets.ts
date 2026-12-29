import {
  getAll as getAllResponses,
  submitResponse,
  getUserResponse,
  getHistory,
  Response,
  ResponseCollection,
  ResponseHistoryItem,
} from "./responses";
import { getEventsByDate, escapeEvent, EventWithDeleted } from "./event";
import { filterByPid, privilegeNames } from "./privileges";
import { getOccurencesOfRepetition, repeats } from "./repetition";
import { getSetting } from "./settings";
import { getGoogleEvents, GoogleEvent } from "./googleCalendar";

const privileges = (require.main as NodeJS.Module).require("./src/privileges");
const pluginSockets = (require.main as NodeJS.Module).require("./src/socket.io/plugins");
const posts = (require.main as NodeJS.Module).require("./src/posts");
const topics = (require.main as NodeJS.Module).require("./src/topics");

// looked up at call time, so wrappers added later by other plugins apply
const can = {
  posts: (...args: unknown[]) => privileges.posts.can(...args),
  topics: (...args: unknown[]) => privileges.topics.can(...args),
  categories: (...args: unknown[]) => privileges.categories.can(...args),
};
const tidFromPid = (pid: number) => posts.getPostField(pid, "tid");
const topicIsDeleted = (tid: number) => topics.getTopicField(tid, "deleted");

export interface SocketReqRes {
  "plugins.calendar.canPostEvent": {
    Request: { pid?: number; tid?: number; cid?: number; isMain?: boolean };
    Response: { canPost: boolean; canPostMandatory: boolean };
  };
  "plugins.calendar.getResponses": {
    Request: { pid: number; day?: string };
    Response: ResponseCollection;
  };
  "plugins.calendar.submitResponse": {
    Request: { pid: number; value: Response; day?: string };
    Response: void;
  };
  "plugins.calendar.getUserResponse": {
    Request: { pid: number; day?: string };
    Response: Response;
  };
  "plugins.calendar.getResponseHistory": {
    Request: { pid: number; day?: string };
    Response: ResponseHistoryItem[];
  };
  "plugins.calendar.getEventsByDate": {
    Request: { startDate: number; endDate: number };
    Response: EventWithDeleted[];
  };
  "plugins.calendar.getGoogleEvents": {
    Request: { startDate: number; endDate: number };
    Response: GoogleEvent[];
  };
}

export type SocketNamespaces = keyof SocketReqRes;

interface SocketHandler<K extends SocketNamespaces> {
  (socket: { uid: number }, data: SocketReqRes[K]["Request"]): Promise<
    SocketReqRes[K]["Response"]
  >;
}

const canPostEventSocket: SocketHandler<
  "plugins.calendar.canPostEvent"
> = async ({ uid }, { pid, tid, cid, isMain }) => {
  const neither = {
    canPost: false,
    canPostMandatory: false,
  };

  if (!isMain && (await getSetting("mainPostOnly"))) {
    return neither;
  }

  if (!(pid || tid || cid)) {
    return neither;
  }

  let promises: Promise<boolean>[] = [];

  if (pid) {
    promises = [
      can.posts(privilegeNames.canPost, pid, uid),
      can.posts(privilegeNames.canMandatoryPost, pid, uid),
    ];
  }
  if (tid) {
    promises = [
      can.topics(privilegeNames.canPost, tid, uid),
      can.topics(privilegeNames.canMandatoryPost, tid, uid),
    ];
  }
  if (cid) {
    promises = [
      can.categories(privilegeNames.canPost, cid, uid),
      can.categories(privilegeNames.canMandatoryPost, cid, uid),
    ];
  }

  const [canPost, canPostMandatory] = await Promise.all(promises);
  return {
    canPost,
    canPostMandatory,
  };
};

const getResponsesSocket: SocketHandler<
  "plugins.calendar.getResponses"
> = async ({ uid }, { pid, day }) => await getAllResponses({ uid, pid, day });

const submitResponseSocket: SocketHandler<
  "plugins.calendar.submitResponse"
> = async ({ uid }, { pid, value, day }) =>
  await submitResponse({ uid, pid, value, day });

const getUserResponseSocket: SocketHandler<
  "plugins.calendar.getUserResponse"
> = async ({ uid }, { pid, day }) => await getUserResponse({ uid, pid, day });

const getResponseHistorySocket: SocketHandler<
  "plugins.calendar.getResponseHistory"
> = async ({ uid }, { pid, day }) => await getHistory({ uid, pid, day });

// Repeating events are expanded per occurrence, so an unbounded range would let
// a client make the server generate millions of occurrences.
const MAX_RANGE = 1000 * 60 * 60 * 24 * 400; // a year view plus margin
const checkRange = (startDate: number, endDate: number) => {
  if (
    !Number.isFinite(startDate) ||
    !Number.isFinite(endDate) ||
    endDate < startDate ||
    endDate - startDate > MAX_RANGE
  ) {
    throw Error("[[error:invalid-data]]");
  }
};

const getEventsByDateSocket: SocketHandler<
  "plugins.calendar.getEventsByDate"
> = async ({ uid }, { startDate, endDate }) => {
  checkRange(startDate, endDate);
  const events = await getEventsByDate(startDate, endDate);
  const filtered = await filterByPid(events, uid);

  const occurences = filtered.flatMap((event) => {
    if (repeats(event)) {
      return getOccurencesOfRepetition(event, startDate, endDate);
    }
    return event;
  }, []);

  const withResponses = await Promise.all(
    occurences.map(async (event) => {
      const { pid, day } = event;
      const [response, topicDeleted, escaped] = await Promise.all([
        getUserResponse({ pid, uid, day }).catch(() => null),
        tidFromPid(pid).then(topicIsDeleted),
        escapeEvent(event),
      ]);

      return {
        ...escaped,
        responses: response
          ? {
              [uid]: response,
            }
          : {},
        topicDeleted: !!parseInt(topicDeleted, 10),
      };
    })
  );

  return withResponses;
};

// Members only, like the page
const getGoogleEventsSocket: SocketHandler<
  "plugins.calendar.getGoogleEvents"
> = async ({ uid }, { startDate, endDate }) => {
  if (!(uid > 0)) {
    throw Error("[[error:not-logged-in]]");
  }
  checkRange(startDate, endDate);
  return await getGoogleEvents(startDate, endDate);
};

pluginSockets.calendar = {
  canPostEvent: canPostEventSocket,
  getResponses: getResponsesSocket,
  submitResponse: submitResponseSocket,
  getUserResponse: getUserResponseSocket,
  getResponseHistory: getResponseHistorySocket,
  getEventsByDate: getEventsByDateSocket,
  getGoogleEvents: getGoogleEventsSocket,
};
