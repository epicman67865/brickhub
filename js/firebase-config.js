// ─────────────────────────────────────────────────────────────
//  STEP 1: paste your Firebase web config here.
//  Firebase console → Project settings → "Your apps" → Web app → Config.
//  (This key is meant to be public. Security comes from firestore.rules.)
// ─────────────────────────────────────────────────────────────
export const firebaseConfig = {
  apiKey: "AIzaSyAFsQioj-wxWk8HKwZjZzKSD8dBXzM9PyM",
  authDomain: "brickhub-8bc19.firebaseapp.com",
  projectId: "brickhub-8bc19",
  storageBucket: "brickhub-8bc19.firebasestorage.app",
  messagingSenderId: "700221755473",
  appId: "1:700221755473:web:30c9b3209b0b67170de870",
  databaseURL: "https://brickhub-8bc19-default-rtdb.firebaseio.com",
};

// Rename your site here.
export const SITE_NAME = "BrickHub";

// Usernames are turned into fake emails like "bob@brickhub.local" so Firebase
// Auth can store them. No email is ever sent. If you change this, change the
// same text in firestore.rules too.
export const EMAIL_DOMAIN = "brickhub.local";
