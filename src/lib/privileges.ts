import { Event } from "./event";
import { getSetting } from "./settings";

const privileges = (require.main as NodeJS.Module).require("./src/privileges");
const { getCidByPid } = (require.main as NodeJS.Module).require("./src/posts");

// Looked up at call time: another plugin (e.g. topic-blacklist) may wrap these
// after this module has loaded.
const privilegesPostCan = (...args: unknown[]) => privileges.posts.can(...args);
const privilegesTopicCan = (...args: unknown[]) => privileges.topics.can(...args);
const filterUidsByCid = (...args: unknown[]) => privileges.categories.filterUids(...args);
const filterPids = (...args: unknown[]) => privileges.posts.filter(...args);

const privilegeNames = {
  canPost: "plugin_calendar:event:post",
  canMandatoryPost: "plugin_calendar:event:mandatory",
};

const canViewPost = (pid: number, uid: number): Promise<boolean> =>
  privilegesPostCan("topics:read", pid, uid);
const canPostEvent = (tid: number, uid: number): Promise<boolean> =>
  privilegesTopicCan(privilegeNames.canPost, tid, uid);
const canPostMandatoryEvent = (tid: number, uid: number): Promise<boolean> =>
  privilegesTopicCan(privilegeNames.canMandatoryPost, tid, uid);

const canRespond = (pid: number, uid: number): Promise<boolean> =>
  getSetting("respondIfCanReply").then((respondIfCanReply) => {
    if (respondIfCanReply) {
      return privilegesPostCan("topics:reply", pid, uid);
    }
    return canViewPost(pid, uid);
  });

const filterUidsByPid = (uids: number[], pid: number): Promise<number[]> =>
  getCidByPid(pid).then((cid: number) =>
    filterUidsByCid("topics:read", cid, uids)
  );

const filterByPid = <T extends Event>(events: T[], uid: number): Promise<T[]> =>
  filterPids(
    "topics:read",
    events.map((e) => e.pid),
    uid
  ).then((filtered: number[]) => {
    const filteredSet = new Set(filtered);
    return events.filter((e) => filteredSet.has(e.pid));
  });

// NodeBB 3+ no longer fires filter:privileges.list & co. Category privileges are
// registered on this map instead; the `groups:` variants are derived automatically.
// The names are unchanged, so grants stored by the 2.x plugin keep working.
const privilegesInit = async ({
  privileges: privilegeMap,
}: {
  privileges: Map<string, { label: string; type?: string }>;
}): Promise<void> => {
  privilegeMap.set(privilegeNames.canPost, {
    label: "[[calendar:privilege_post_event]]",
    type: "posting",
  });
  privilegeMap.set(privilegeNames.canMandatoryPost, {
    label: "[[calendar:privilege_post_mandatory]]",
    type: "posting",
  });
};

export {
  canViewPost,
  canPostEvent,
  canPostMandatoryEvent,
  filterUidsByPid,
  privilegesInit,
  filterByPid,
  canRespond,
  privilegeNames,
};
