import { expect, it } from "vitest";
import {
  DEFAULT_SOL_PREFERENCES as defaults, nameLength, parseSolPreferences, solPreferenceKey, solThemeInk, validName,
} from "../src/components/owned-canvas/sol-personal";

it("allows 16 visible graphemes, including composite emoji, but no invisible or bidi-only names", () => {
  const name = "🚵🏽‍♀️".repeat(16);
  expect(nameLength(name)).toBe(16);
  expect(validName(name)).toBe(true);
  expect(validName(name + "甲")).toBe(false);
  for (const bad of ["", "  ", "\u200b", "Sol\n", "Sol\u202e", "\u2066abc\u2069"]) {
    expect(validName(bad)).toBe(false);
  }
});

it("restores only display and keyboard choices from the user's own settings", () => {
  expect(solPreferenceKey("a")).not.toEqual(solPreferenceKey("b"));
  const restored = parseSolPreferences(JSON.stringify({
    name: "   露西   ", color: "#EF042F", icon: "cat", photo: "https://localhost/evil",
    width: 0, density: 2, bubble: 1, size: 0, send: "ctrl", expanded: true,
    permissions: "auto", model: "other", userId: "b", agent: true,
  }));
  expect(restored).toEqual({ ...defaults, name: "露西", color: "#ef042f", icon: "cat",
    width: 0, density: 2, bubble: 1, size: 0, send: "ctrl", expanded: true });
});

it("rejects broken site data, untrusted URLs, active content and out-of-range settings", () => {
  for (const raw of [null, "bad", "[]", "null", "1", JSON.stringify({
    name: 4, icon: "__proto__", color: "url(https://localhost)", width: [1], widthPx: 10000, size: "0", bubble: -1, expanded: "false",
  }), ...["https://localhost/photo.jpg", "data:image/svg+xml;base64,ZXZpbA==", "data:image/png;base64,ZmFrZQ=="]
    .map(photo => JSON.stringify({ icon: "photo", photo }))]) {
    expect(parseSolPreferences(raw)).toEqual(defaults);
  }
});

it("keeps theme text legible even with white or fluorescent custom colors", () => {
  for (const hex of ["#fffffa", "#ffff00", "#00ff00", "#ff00ff", "#7255ef", "#000000"]) {
    const rgb = solThemeInk(hex).match(/\d+/g)!.map(Number);
    const linear = rgb.map(n => n <= 10 ? n / 3294.6 : ((n / 255 + .055) / 1.055) ** 2.4);
    const luminance = linear[0]! * .2126 + linear[1]! * .7152 + linear[2]! * .0722;
    expect(1.05 / (.05 + luminance)).toBeGreaterThanOrEqual(4.5);
  }
});
