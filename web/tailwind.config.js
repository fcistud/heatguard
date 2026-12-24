/** @type {import('tailwindcss').Config} */
const grey = {
  50: "#f7f7f5", 100: "#f0f0ee", 200: "#e3e4e6", 300: "#c9cbcf", 400: "#6b6e76",
  500: "#5c5f66", 600: "#50535a", 700: "#3a3c42", 800: "#26282c", 900: "#17181b", 950: "#0e0f11",
};

/** Ink on white, with colour kept for heat. The live board's four signal colours are in src/index.css. */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    colors: {
      transparent: "transparent",
      current: "currentColor",
      white: "#ffffff",
      ink: { DEFAULT: "#17181b", soft: "#3a3c42" },
      mid: "#50535a",
      rule: "#d9dadd",
      line: "#8d9097", // the edge of a control: 3 to 1 on white
      wash: "#f5f5f3",
      heat: "#ce4425",
      alert: "#a12026",
      // The engine view's own colour names, held to the same palette.
      slate: grey,
      indigo: grey,
      work: "#3a3c42",
      rest: "#f3a548",
      drink: "#8d9097",
      stop: "#a12026",
      amber: { 50: "#fdf6e8", 100: "#fbecd0", 200: "#f8e5bc", 300: "#f3a548", 400: "#f3a548", 500: "#e67530", 600: "#b4521a", 700: "#8f3f12", 800: "#6f300d", 900: "#4f2209" },
      orange: { 50: "#fdf6e8", 100: "#fbecd0", 200: "#f8e5bc", 300: "#f3a548", 400: "#e67530", 500: "#e67530", 600: "#b4521a", 700: "#8f3f12", 800: "#6f300d", 900: "#4f2209" },
      red: { 50: "#fbeeec", 100: "#f6dad6", 200: "#eab5ae", 300: "#d98177", 400: "#ce4425", 500: "#ce4425", 600: "#a12026", 700: "#8a1b21", 800: "#6a1224", 900: "#4d0d1a" },
      emerald: grey,
      sky: grey,
    },
    borderRadius: { none: "0", DEFAULT: "0", sm: "0", md: "0", lg: "0", xl: "0", "2xl": "0", full: "9999px" },
    boxShadow: { DEFAULT: "none", sm: "none", md: "none", lg: "none", card: "none", none: "none" },
    fontFamily: {
      sans: ["Archivo", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans Bengali", "Helvetica Neue", "Arial", "sans-serif"],
      display: ["Archivo", "Helvetica Neue", "Arial", "sans-serif"],
      mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
    },
    extend: {
      // Wide enough for every column of the shift sheet, and for the form beside the plan.
      screens: { sheet: "820px", side: "1180px" },
      fontSize: {
        xs: ["13px", "18px"], sm: ["14px", "20px"], base: ["15px", "22px"], lg: ["18px", "25px"],
        xl: ["21px", "27px"], "2xl": ["26px", "31px"], "3xl": ["32px", "37px"],
      },
      fontWeight: { semibold: "650" },
    },
  },
  plugins: [],
};
