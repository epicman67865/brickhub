export const DEFAULT_AVATAR = {
  head: "#f5cd30",
  torso: "#0d69ac",
  leftArm: "#f5cd30",
  rightArm: "#f5cd30",
  leftLeg: "#a4bd47",
  rightLeg: "#a4bd47",
};

export const BODY_PARTS = [
  ["head", "Head"],
  ["torso", "Torso"],
  ["leftArm", "Left arm"],
  ["rightArm", "Right arm"],
  ["leftLeg", "Left leg"],
  ["rightLeg", "Right leg"],
];

export const PALETTE = [
  "#f5cd30", "#ffc9a1", "#cc8e69", "#a0603f", "#69402a", "#3b2416",
  "#c4281c", "#ff6b6b", "#da8541", "#ffd60a", "#a4bd47", "#34c759",
  "#287f47", "#0d69ac", "#4f8cff", "#6ec5ff", "#8e5bd6", "#e276d9",
  "#ffffff", "#c7c7c7", "#a3a2a5", "#636366", "#2c2c2e", "#111111",
];

// Color names scripts can use instead of "#rrggbb".
export const COLOR_NAMES = {
  red: "#e5322d", orange: "#ff8c1a", yellow: "#ffd60a", lime: "#8ae234", green: "#2fa84f", darkgreen: "#1f5c33", teal: "#1aa6a6", cyan: "#38d9f5",
  lightblue: "#8ecbff", blue: "#1f6fe5", darkblue: "#15307a", purple: "#8e44c9", magenta: "#e03fd8", pink: "#ff8ac4", brown: "#7c5c46", tan: "#d2b48c",
  gold: "#e8b923", silver: "#c0c4cc", white: "#ffffff", lightgray: "#cfd3da", gray: "#8a8f98", darkgray: "#4a4e57", black: "#111111",
  lightgrey: "#cfd3da", grey: "#8a8f98", darkgrey: "#4a4e57",
};
export function safeColor(c, fallback = "#888888") {
  return typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback;
}

export function cleanAvatar(a) {
  const out = {};
  for (const [key] of BODY_PARTS) out[key] = safeColor(a?.[key], DEFAULT_AVATAR[key]);
  return out;
}
