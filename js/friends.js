// Friend requests and friendships (Firestore). See firestore.rules for what's allowed.
import {
  db, doc, getDoc, getDocs, setDoc, deleteDoc, collection, query, where, writeBatch, serverTimestamp,
} from "./common.js";

export const pairId = (a, b) => [a, b].sort().join("_");

// "friends" | "sent" | "incoming" | "none"
export async function friendStatus(me, otherUid) {
  const [f, sent, incoming] = await Promise.all([
    getDoc(doc(db, "friends", pairId(me.uid, otherUid))),
    getDoc(doc(db, "friendRequests", `${me.uid}_${otherUid}`)),
    getDoc(doc(db, "friendRequests", `${otherUid}_${me.uid}`)),
  ]);
  if (f.exists()) return "friends";
  if (incoming.exists()) return "incoming";
  if (sent.exists()) return "sent";
  return "none";
}

export async function sendRequest(me, other) {
  // If they already asked us, just accept instead.
  const theirs = await getDoc(doc(db, "friendRequests", `${other.uid}_${me.uid}`));
  if (theirs.exists()) return acceptRequest(me, { from: other.uid, fromName: other.username });
  await setDoc(doc(db, "friendRequests", `${me.uid}_${other.uid}`), {
    from: me.uid, fromName: me.username, to: other.uid, toName: other.username, createdAt: serverTimestamp(),
  });
}

export async function acceptRequest(me, req) {
  const users = [me.uid, req.from].sort();
  const names = { [me.uid]: me.username, [req.from]: req.fromName };
  const batch = writeBatch(db);
  batch.set(doc(db, "friends", users.join("_")), { users, names, createdAt: serverTimestamp() });
  batch.delete(doc(db, "friendRequests", `${req.from}_${me.uid}`));
  await batch.commit();
}

export const declineRequest = (me, fromUid) => deleteDoc(doc(db, "friendRequests", `${fromUid}_${me.uid}`));
export const cancelRequest = (me, toUid) => deleteDoc(doc(db, "friendRequests", `${me.uid}_${toUid}`));
export const unfriend = (me, otherUid) => deleteDoc(doc(db, "friends", pairId(me.uid, otherUid)));

// [{ uid, name }] for anyone's friends (friend lists are public).
export async function listFriends(uid) {
  const snap = await getDocs(query(collection(db, "friends"), where("users", "array-contains", uid)));
  return snap.docs.map((d) => {
    const data = d.data();
    const other = data.users.find((u) => u !== uid);
    return { uid: other, name: data.names?.[other] || "?" };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listRequests(me) {
  const [inc, out] = await Promise.all([
    getDocs(query(collection(db, "friendRequests"), where("to", "==", me.uid))),
    getDocs(query(collection(db, "friendRequests"), where("from", "==", me.uid))),
  ]);
  return { incoming: inc.docs.map((d) => d.data()), outgoing: out.docs.map((d) => d.data()) };
}
