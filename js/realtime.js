// Firebase Realtime Database: live player positions, chat, "who's playing" counts.
// (Firestore stores games/profiles; this is for fast-changing data.)
import {
  getDatabase, ref, set, update, remove, push, get, onValue, onChildAdded, onChildChanged,
  onChildRemoved, onDisconnect, serverTimestamp, query, limitToLast, runTransaction,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { app, setBanned } from "./common.js";

export const rtdb = getDatabase(app);
export {
  ref, set, update, remove, push, get, onValue, onChildAdded, onChildChanged,
  onChildRemoved, onDisconnect, serverTimestamp, query, limitToLast, runTransaction,
};

export const CHAT_MAX = 200;

// Clean up chat text before sending AND before showing it (someone could skip our page and
// write to the database directly, so display never trusts what's stored).
// Removes control characters, invisible/zero-width characters, text-direction tricks,
// and piles of stacked accent marks ("Zalgo" text). Text is always shown as plain text, never HTML.
export function cleanChatText(s, max = CHAT_MAX) {
  return String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]/g, "")
    .replace(/[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]{3,}/g, (m) => m.slice(0, 2))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

// Ban/unban in both databases: Firestore (creating/editing) and Realtime Database (chat).
export async function banEverywhere(uid, banned) {
  await setBanned(uid, banned);
  try {
    if (banned) await set(ref(rtdb, `banned/${uid}`), true);
    else await remove(ref(rtdb, `banned/${uid}`));
  } catch {
    throw new Error("The ban was saved, but chat couldn't be updated. Make sure your account is listed under \"mods\" in the Realtime Database (see README).");
  }
}
