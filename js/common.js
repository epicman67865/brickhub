// Shared setup for every page: Firebase, login state, nav bar, small helpers.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, collection, serverTimestamp, getDocs, query, where, increment, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, SITE_NAME, EMAIL_DOMAIN } from "./firebase-config.js";
import { DEFAULT_AVATAR, cleanAvatar, safeColor } from "./defaults.js";

// Re-export the Firestore functions pages use, so they only import from here.
export {
  collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc,
  query, where, serverTimestamp, increment, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export { SITE_NAME };

export const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
export const usernameToEmail = (name) => `${name.toLowerCase()}@${EMAIL_DOMAIN}`;
export const $ = (id) => document.getElementById(id);

// Build DOM safely (text is never parsed as HTML, so usernames/titles can't inject code).
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") e.style.cssText = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : String(c));
  }
  return e;
}

// Like parent.replaceChildren(...), but skips null/false (handy with "cond ? x : null").
export function fill(parent, ...children) {
  parent.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
}

export function waitForUser() {
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (u) => { stop(); resolve(u); });
  });
}

// Tidy a profile doc: missing Brickbux/items/equipped become safe defaults.
export function normalizeProfile(uid, d) {
  const eq = d.equipped && typeof d.equipped === "object" ? d.equipped : {};
  return {
    uid, ...d,
    avatar: cleanAvatar(d.avatar),
    bux: Number.isFinite(d.bux) ? d.bux : 0,
    owned: Array.isArray(d.owned) ? d.owned.filter((x) => typeof x === "string") : [],
    equipped: { hat: typeof eq.hat === "string" ? eq.hat : "", face: typeof eq.face === "string" ? eq.face : "" },
  };
}
export async function getProfile(uid) {
  const snap = await getDoc(doc(db, "profiles", uid));
  return snap.exists() ? normalizeProfile(uid, snap.data()) : null;
}

export const CURRENCY = "Brickbux";
export const fmtBux = (n) => `🧱 ${Number(n || 0).toLocaleString()}`;

// Every account gets a profile doc. Created at sign-up (or on first login if that failed).
export async function ensureProfile(user, usernameHint) {
  const existing = await getProfile(user.uid);
  if (existing) return existing;
  const username = usernameHint || user.email.split("@")[0];
  await setDoc(doc(db, "profiles", user.uid), {
    username,
    usernameLower: username.toLowerCase(),
    role: "user",
    banned: false,
    avatar: { ...DEFAULT_AVATAR },
    createdAt: serverTimestamp(),
  });
  return getProfile(user.uid);
}

// Only allow redirects to our own pages (e.g. "play.html?id=abc").
export function safeNext(raw, fallback = "games.html") {
  return raw && /^[\w-]+\.html(\?[\w=&%.-]*)?$/.test(raw) ? raw : fallback;
}

// Call at the top of every page. Sends logged-out users to the login page.
export async function initPage({ requireLogin = true, nav = true } = {}) {
  document.title = document.title ? `${document.title} · ${SITE_NAME}` : SITE_NAME;
  const user = await waitForUser();
  if (!user) {
    if (requireLogin) {
      const here = location.pathname.split("/").pop() + location.search;
      location.replace("login.html?next=" + encodeURIComponent(here));
      await new Promise(() => {}); // wait here while the browser navigates away
    }
    return { user: null, profile: null };
  }
  const profile = await ensureProfile(user);
  const header = nav ? renderNav(profile) : null;
  if (profile.banned) {
    const banner = el("div", { class: "banner" },
      "Your account is banned. You can look around, but you can't create, edit or report anything.");
    header ? header.after(banner) : document.body.prepend(banner);
  }
  return { user, profile };
}

function renderNav(profile) {
  const here = location.pathname.split("/").pop() || "index.html";
  const link = (href, text) => el("a", { href, class: here === href ? "active" : null }, text);
  const header = el("header", { class: "nav" },
    el("a", { href: "games.html", class: "brand" }, SITE_NAME),
    link("games.html", "Games"),
    link("create.html", "Create"),
    link("avatar.html", "Avatar"),
    link("profile.html", "Players"),
    el("a", { href: "friends.html", class: here === "friends.html" ? "active" : null }, "Friends", el("span", { id: "friendBadge", class: "nav-badge", hidden: true })),
    link("shop.html", "Shop"),
    profile.role === "mod" || profile.scripter ? link("docs.html", "Docs") : null,
    profile.role === "mod" ? link("mod.html", "Mod") : null,
    el("span", { class: "spacer" }),
    el("a", { href: "shop.html", class: "bux", id: "navBux", title: CURRENCY }, fmtBux(profile.bux)),
    el("a", { href: `profile.html?u=${encodeURIComponent(profile.username)}`, class: "me" },
      miniFig(profile.avatar, true), profile.username),
    el("button", {
      class: "secondary small",
      onclick: async () => { await signOut(auth); location.href = "login.html"; },
    }, "Log out"),
  );
  document.body.prepend(header);
  // Pending friend requests badge (doesn't hold up the page).
  getDocs(query(collection(db, "friendRequests"), where("to", "==", profile.uid))).then((s) => {
    const b = document.getElementById("friendBadge");
    if (b && s.size) { b.textContent = s.size; b.hidden = false; }
  }).catch(() => {});
  return header;
}

// Tiny flat avatar made of colored boxes, for lists.
export function miniFig(avatar, small = false) {
  const a = cleanAvatar(avatar);
  const b = (cls, color) => el("div", { class: cls, style: `background:${safeColor(color)}` });
  return el("div", { class: "minifig" + (small ? " small" : "") },
    b("mf-head", a.head),
    el("div", { class: "mf-row" }, b("mf-arm", a.rightArm), b("mf-torso", a.torso), b("mf-arm", a.leftArm)),
    el("div", { class: "mf-row" }, b("mf-leg", a.rightLeg), b("mf-leg", a.leftLeg)),
  );
}

export const toMs = (t) => (t && t.toMillis ? t.toMillis() : 0);
export const fmtDate = (t) => (t && t.toDate ? t.toDate().toLocaleDateString() : "—");

export function gameCard(g, me, playing = 0) {
  let sky = "#87ceeb";
  try { sky = safeColor(JSON.parse(g.data).sky, sky); } catch { /* ignore */ }
  const playUrl = `play.html?id=${encodeURIComponent(g.id)}`;
  const thumbOk = typeof g.thumb === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(g.thumb);
  return el("div", { class: "card game-card" },
    thumbOk
      ? el("a", { href: playUrl, class: "thumb has-img" }, el("img", { src: g.thumb, alt: "", loading: "lazy" }))
      : el("a", { href: playUrl, class: "thumb", style: `background:linear-gradient(${sky} 62%, #5b9a3c 62%)` }, "▶"),
    el("h3", {}, g.title || "Untitled"),
    el("div", { class: "muted small" },
      "by ", el("a", { href: `profile.html?u=${encodeURIComponent(g.ownerName)}` }, g.ownerName),
      ` · ${g.plays || 0} plays`,
      playing ? el("span", { class: "live" }, ` · ● ${playing} playing`) : null),
    g.removed ? el("div", { class: "badge danger" }, "Removed by a mod") : null,
    g.description ? el("p", { class: "small desc" }, g.description) : null,
    el("div", { class: "row" },
      el("a", { class: "btn small", href: playUrl }, "Play"),
      me && g.ownerUid === me.uid
        ? el("a", { class: "btn secondary small", href: `create.html?id=${encodeURIComponent(g.id)}` }, "Edit")
        : null),
  );
}

export async function submitReport(me, targetType, targetId, targetLabel, suggested = "") {
  if (me.banned) return alert("Banned accounts can't send reports.");
  const reason = prompt(`What's wrong with ${targetLabel}?`, suggested);
  if (!reason || !reason.trim()) return;
  try {
    await addDoc(collection(db, "reports"), {
      reporterUid: me.uid,
      reporterName: me.username,
      targetType, targetId, targetLabel,
      reason: reason.trim().slice(0, 500),
      createdAt: serverTimestamp(),
    });
    alert("Report sent to the mods. Thanks!");
  } catch (err) {
    alert("Couldn't send the report: " + err.message);
  }
}

export const setBanned = (uid, banned) => updateDoc(doc(db, "profiles", uid), { banned });
export const setRemoved = (gameId, removed) => updateDoc(doc(db, "games", gameId), { removed });

// ── Brickbux rewards (from scripts in mods' games) ──
// Claims one reward for us: once per reward per day. The Firestore rules check everything
// (the game's owner is a mod, the amount, the 24 hours by the server's clock); this just asks.
const DAY_MS = 24 * 60 * 60 * 1000;
export async function claimReward(profile, gameId, name, amount) {
  const id = `${profile.uid}_${gameId}_${name}`;
  const claimRef = doc(db, "rewardClaims", id);
  try {
    const prev = await getDoc(claimRef);
    const at = prev.exists() ? toMs(prev.data().at) : 0;
    if (at && Date.now() - at < DAY_MS) return { ok: false, waitMs: DAY_MS - (Date.now() - at) };
  } catch { /* can't read it: just try */ }
  try {
    const batch = writeBatch(db);
    batch.set(claimRef, { uid: profile.uid, game: gameId, name, at: serverTimestamp() });
    batch.update(doc(db, "profiles", profile.uid), { bux: increment(amount), lastReward: id });
    await batch.commit();
    profile.bux = (profile.bux || 0) + amount;
    return { ok: true };
  } catch (err) {
    console.warn("Reward not given:", err);
    return { ok: false, error: err };
  }
}
export function waitText(ms) {
  const total = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(total / 60), m = total % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
