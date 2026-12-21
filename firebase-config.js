// ─────────────────────────────────────────────────────────────
//  STEP 1: paste your Firebase web config here.
//  Firebase console → Project settings → "Your apps" → Web app → Config.
//  (This key is meant to be public. Security comes from firestore.rules.)
// ─────────────────────────────────────────────────────────────
export const firebaseConfig = {
  apiKey: "PASTE_YOUR_API_KEY",
  authDomain: "your-project.firebaseapp.com",
  projectId: "your-project",
  storageBucket: "your-project.appspot.com",
  messagingSenderId: "000000000000",
  appId: "1:000000000000:web:0000000000000000",
};

// Rename your site here.
export const SITE_NAME = "BrickHub";

// Usernames are turned into fake emails like "bob@brickhub.local" so Firebase
// Auth can store them. No email is ever sent. If you change this, change the
// same text in firestore.rules too.
export const EMAIL_DOMAIN = "brickhub.local";
