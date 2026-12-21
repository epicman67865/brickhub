// Shared setup for every page: Firebase, login state, nav bar, small helpers.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, collection, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, SITE_NAME, EMAIL_DOMAIN } from "./firebase-config.js";
import { DEFAULT_AVATAR, cleanAvatar, safeColor } from "./defaults.js";

// Re-export the Firestore functions pages use, so they only import from here.
export {
  collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc,
  query, where, serverTimestamp, increment,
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

export function waitForUser() {
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (u) => { stop(); resolve(u); });
  });
}

export async function getProfile(uid) {
  const snap = await getDoc(doc(db, "profiles", uid));
  return snap.exists() ? { uid, ...snap.data(), avatar: cleanAvatar(snap.data().avatar) } : null;
}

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
    profile.role === "mod" ? link("mod.html", "Mod") : null,
    el("span", { class: "spacer" }),
    el("a", { href: `profile.html?u=${encodeURIComponent(profile.username)}`, class: "me" },
      miniFig(profile.avatar, true), profile.username),
    el("button", {
      class: "secondary small",
      onclick: async () => { await signOut(auth); location.href = "login.html"; },
    }, "Log out"),
  );
  document.body.prepend(header);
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
  return el("div", { class: "card game-card" },
    el("a", { href: playUrl, class: "thumb", style: `background:linear-gradient(${sky} 62%, #5b9a3c 62%)` }, "▶"),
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
