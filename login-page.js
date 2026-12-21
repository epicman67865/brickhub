import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { auth, $, usernameToEmail, USERNAME_RE, ensureProfile, waitForUser, safeNext, SITE_NAME } from "./common.js";

const next = safeNext(new URLSearchParams(location.search).get("next"));
document.title = `Log in · ${SITE_NAME}`;
$("brand").textContent = SITE_NAME;

if (await waitForUser()) location.replace(next);

let mode = "login";
function setMode(m) {
  mode = m;
  $("tabIn").className = m === "login" ? "" : "secondary";
  $("tabUp").className = m === "signup" ? "" : "secondary";
  $("submit").textContent = m === "login" ? "Log in" : "Create account";
  $("password").autocomplete = m === "login" ? "current-password" : "new-password";
  $("signupHint").hidden = m === "login";
  $("msg").textContent = "";
}
$("tabIn").onclick = () => setMode("login");
$("tabUp").onclick = () => setMode("signup");

const friendly = {
  "auth/email-already-in-use": "That username is taken.",
  "auth/invalid-credential": "Wrong username or password.",
  "auth/wrong-password": "Wrong username or password.",
  "auth/user-not-found": "Wrong username or password.",
  "auth/weak-password": "Password must be at least 6 characters.",
  "auth/too-many-requests": "Too many tries. Wait a minute and try again.",
};

$("form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("username").value.trim();
  const pw = $("password").value;
  if (!USERNAME_RE.test(name)) {
    $("msg").textContent = "Usernames are 3–20 letters, numbers or underscores.";
    return;
  }
  $("submit").disabled = true;
  $("msg").textContent = "";
  try {
    if (mode === "signup") {
      const cred = await createUserWithEmailAndPassword(auth, usernameToEmail(name), pw);
      await ensureProfile(cred.user, name);
    } else {
      await signInWithEmailAndPassword(auth, usernameToEmail(name), pw);
    }
    location.replace(next);
  } catch (err) {
    console.error(err);
    $("msg").textContent = friendly[err.code] || err.message;
    $("submit").disabled = false;
  }
};
