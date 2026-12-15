# CityWater Style Guide

A portable description of CityWater's visual system, captured so the
look can be reproduced on another project. Everything here is
copy-paste-ready — fonts, Tailwind config, global CSS, component
classes, and the design rules behind them.

---

## 1. Aesthetic vision

**Operations console.** The product is for utility supervisors and
field crews who stare at the screen for an entire shift. The look
borrows from professional command interfaces — Bloomberg terminals,
flight-ops dashboards, NOC walls — rather than consumer SaaS:

- **Dark only.** No light-mode toggle. The chrome stays out of the way
  so data + maps carry the contrast.
- **One signal colour.** Saturated cyan (`#67e8f9`) is reserved for
  *live* affordances: active tabs, primary buttons, alert dots,
  active gauge arcs. If everything is cyan, nothing is.
- **Monospace for identifiers and metrics.** Numbers, IDs, dates, and
  small caption labels are mono so eyes can scan tabular data without
  realigning. Body copy and headings stay sans-serif.
- **Hairlines, not boxes.** Dashed slate-800 rules group items
  without competing for attention. Solid borders read as containers;
  dashed reads as soft separation.
- **One editorial moment per page.** A serif display face is reserved
  for hero numerals on the dashboard. Use it sparingly — if it shows
  up twice on a screen, drop one.

**What this is NOT:** consumer-friendly purple-gradient SaaS.
Chunky shadows, soft pastels, decorative illustrations, and rainbow
status badges all break the aesthetic. If you find yourself reaching
for `from-purple-500 to-pink-500`, you're on the wrong project.

---

## 2. Typography

Three Google Fonts, loaded once in `index.html`:

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link
  href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=Instrument+Serif:ital@0;1&display=swap"
  rel="stylesheet"
/>
```

| Family | Use | Tailwind class |
|---|---|---|
| **IBM Plex Sans** | Body, buttons, headings, chrome | `font-sans` (default) |
| **IBM Plex Mono** | Section labels, IDs, timestamps, gauge numerics | `font-mono` |
| **Instrument Serif** | Hero numerals only — one per page | `font-display` |

Plex Sans is the workhorse — engineered, technical, and visually
distinct from Inter / Roboto so the site doesn't feel like a generic
SaaS template. Plex Mono keeps tabular columns aligned without
needing `tabular-nums` everywhere. Instrument Serif is the
"editorial" face for the single biggest number on a screen.

**Common weights:** 400 (body), 500 (default buttons), 600
(headings, totals), 700 (rare emphasis only).

**Section labels.** The signature texture of the operations console:

```css
font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400
```

Used on every panel header, gauge caption, and chip label. Never use
title-case for these. (`text-slate-400` clears WCAG 2.1 AA 4.5:1
contrast on `slate-900`/`slate-950`; avoid `slate-500`/`slate-600` for
readable text.)

---

## 3. Colour palette

### Base — Tailwind slate

The dark surfaces all come from Tailwind's stock `slate` scale. No
custom greys.

| Token | Use |
|---|---|
| `slate-950` | Page background, surface fills |
| `slate-900` | Cards, panels, input backgrounds |
| `slate-900/60` | Subtler surface — sections inside a panel |
| `slate-800` | Borders (solid + dashed) |
| `slate-700` | Stronger borders, scrollbar thumb |
| `slate-500` | Decorative rules, disabled hints only (do not use for readable text) |
| `slate-400` | Section labels, faint metadata, muted body text (WCAG AA compliant) |
| `slate-300` | Strong section labels |
| `slate-200` | Secondary body text |
| `slate-100` | Primary body text, headings |

### Signal — the only accent

```ts
signal: {
  DEFAULT: "#67e8f9", // cyan-300
  dim:     "#155e75", // cyan-800
}
```

Reserved for: primary buttons, active tabs, gauge "live" arcs, focus
rings, the chevron on hover-able rows, alert dots.

### Tone scale (semantic, not aesthetic)

Pick by *meaning*. A "completed" status is `success`, never `info`.

| Tone (`StatusPill` / `theme.ts`) | Colour | Foreground | Background | Ring |
|---|---|---|---|---|
| `info` (`signal` in `theme.ts`) | cyan-300 | `text-cyan-100` / `text-signal` | `bg-signal/15` | `ring-signal/30` |
| `success` | emerald-500 | `text-emerald-200` | `bg-emerald-500/15` | `ring-emerald-500/30` |
| `warning` (`warn` in `theme.ts`) | amber-500 | `text-amber-200` | `bg-amber-500/15` | `ring-amber-500/40` |
| `danger` | rose-500 | `text-rose-200` | `bg-rose-500/15` | `ring-rose-500/40` |
| `neutral` | slate-500 | `text-slate-200` | `bg-slate-500/15` | `ring-slate-500/30` |
| `muted` | slate-700 | `text-slate-400` | `bg-slate-700/30` | `ring-slate-700/50` |

`StatusPill` accepts `"neutral" | "info" | "success" | "warning" | "danger" | "muted"`;
SVG/gauge helpers in `lib/theme.ts` use `"signal" | "warn" | "danger" | "neutral"`.

### Domain-mapped accent (optional)

If your product has parallel categories that need at-a-glance
distinction (water/sewer/storm in CityWater), map each to a colour
and stick to it across the whole app. CityWater's mapping:

```ts
maintenance:   "bg-amber-400",
water_system:  "bg-cyan-400",
sewer_system:  "bg-emerald-400",
storm_system:  "bg-violet-400",
```

### Priority ramp

```ts
emergency: "bg-rose-500",   "text-rose-300"
high:      "bg-amber-500",  "text-amber-300"
normal:    "bg-signal",     "text-signal"
low:       "bg-slate-500",  "text-slate-400"
```

---

## 4. Tailwind config

Drop into `tailwind.config.ts`:

```ts
import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "'IBM Plex Sans'",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "Roboto",
          "sans-serif",
        ],
        mono: [
          "'IBM Plex Mono'",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "monospace",
        ],
        display: ["'Instrument Serif'", "ui-serif", "Georgia", "serif"],
      },
      colors: {
        signal: {
          DEFAULT: "#67e8f9",
          dim: "#155e75",
        },
      },
      animation: {
        "pulse-soft": "pulse-soft 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "ping-slow": "ping-slow 2.5s cubic-bezier(0, 0, 0.2, 1) infinite",
        "arc-draw": "arc-draw 0.9s cubic-bezier(0.16, 1, 0.3, 1) forwards",
      },
      keyframes: {
        "pulse-soft": {
          "0%, 100%": { opacity: "1" },
          "50%":      { opacity: "0.5" },
        },
        "ping-slow": {
          "75%, 100%": { transform: "scale(2.5)", opacity: "0" },
        },
        "arc-draw": {
          from: { strokeDashoffset: "var(--arc-circumference)" },
          to:   { strokeDashoffset: "var(--arc-target)" },
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
```

---

## 5. Global CSS

Drop into `src/index.css`. The `@layer base` block sets the dark
defaults; `@layer components` defines the reusable atoms.

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

/* Dark theme is permanent — no toggle. */
@layer base {
  :root { color-scheme: dark; }

  html, body, #root {
    background-color: theme("colors.slate.950");
    color: theme("colors.slate.100");
  }
  body {
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }

  /* Form controls inherit dark defaults */
  input, select, textarea {
    background-color: theme("colors.slate.900");
    color: theme("colors.slate.100");
    border-color: theme("colors.slate.700");
  }
  input::placeholder, textarea::placeholder { color: theme("colors.slate.400"); }
  :focus-visible {
    outline: 2px solid theme("colors.signal.DEFAULT");
    outline-offset: 2px;
  }
  input:not([type="checkbox"]):not([type="radio"]):focus,
  select:focus,
  textarea:focus {
    outline: 2px solid transparent;
    outline-offset: 2px;
    border-color: theme("colors.signal.DEFAULT");
    box-shadow: 0 0 0 1px theme("colors.signal.DEFAULT" / 60%);
  }
  /* Native date/time picker icons — invisible on dark; tint cyan */
  input[type="date"]::-webkit-calendar-picker-indicator,
  input[type="datetime-local"]::-webkit-calendar-picker-indicator,
  input[type="time"]::-webkit-calendar-picker-indicator {
    filter: invert(0.85) sepia(0.3) saturate(3) hue-rotate(150deg);
  }

  /* Slim signal-cyan-on-hover scrollbars */
  * {
    scrollbar-width: thin;
    scrollbar-color: theme("colors.slate.700") transparent;
  }
  *::-webkit-scrollbar { width: 8px; height: 8px; }
  *::-webkit-scrollbar-thumb {
    background-color: theme("colors.slate.700");
    border-radius: 4px;
  }
  *::-webkit-scrollbar-thumb:hover {
    background-color: theme("colors.signal.DEFAULT");
  }
}

@layer components {
  /* Section labels — the most-used atom */
  .section-label        { @apply font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400; }
  .section-label-strong { @apply font-mono text-[10px] uppercase tracking-[0.22em] text-slate-300; }
  .section-label-signal { @apply font-mono text-[10px] uppercase tracking-[0.22em] text-signal; }

  /* Hairline rules — replace solid borders for soft grouping */
  .hairline    { @apply border-dashed border-slate-800; }

  /* Console panels — the standard surface */
  .console-panel        { @apply overflow-hidden rounded-md border border-slate-800/80 bg-slate-950/40; }
  .console-panel-header { @apply flex items-baseline justify-between border-b border-dashed border-slate-800 px-4 py-2.5; }

  .surface         { @apply rounded border border-slate-800 bg-slate-900; }

  .input {
    @apply mt-1 block w-full rounded border border-slate-700 bg-slate-900
      px-2 py-1 text-sm text-slate-100 placeholder-slate-400
      focus:border-signal focus:outline-2 focus:outline-offset-2 focus:outline-transparent
      focus:ring-1 focus:ring-signal/40;
  }

  /* Optional: faint dot grid backdrop. Apply to a relative-positioned
   * outer wrapper; raise content z-index above 0. */
  .dot-grid-bg {
    background-image: radial-gradient(circle at 1px 1px, rgb(148 163 184) 1px, transparent 0);
    background-size: 32px 32px;
    @apply pointer-events-none fixed inset-0 z-0 opacity-[0.06];
  }

  /* Buttons — operations console treatment, no chunky shadows */
  .btn-primary {
    @apply rounded border border-signal/40 bg-signal/15 px-3 py-1.5 text-sm font-medium text-signal
      transition-colors hover:bg-signal/25 hover:text-cyan-100
      disabled:cursor-not-allowed disabled:border-signal/20 disabled:bg-signal/5 disabled:text-signal/40;
  }
  .btn-secondary {
    @apply rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm
      font-medium text-slate-100 transition-colors hover:border-slate-600 hover:bg-slate-800
      disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-slate-900/60 disabled:text-slate-500;
  }
  .btn-ghost {
    @apply rounded border border-slate-800 bg-transparent px-3 py-1.5 text-sm text-slate-300
      transition-colors hover:border-slate-700 hover:bg-slate-900 hover:text-slate-100
      disabled:cursor-not-allowed disabled:border-slate-900 disabled:text-slate-600;
  }
  .btn-danger {
    @apply rounded border border-rose-500/40 bg-rose-500/5 px-3 py-1.5 text-sm text-rose-200
      transition-colors hover:border-rose-500/60 hover:bg-rose-500/15
      disabled:cursor-not-allowed disabled:border-rose-500/20 disabled:text-rose-300/40;
  }
  .btn-sm { @apply px-2 py-1 text-xs; }
}

@media (pointer: coarse) {
  .btn-primary, .btn-secondary, .btn-danger, .btn-ghost, .input {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 0.01ms !important; }
  .animate-pulse-soft, .animate-ping-slow, .animate-pulse, .animate-spin { animation: none !important; }
  .animate-arc-draw { animation: none !important; stroke-dashoffset: var(--arc-target); }
}
```

> **Accessibility notes:** Global `:focus-visible` uses a 2px `signal` outline with 2px offset. Text inputs use `outline: 2px solid transparent` on `:focus` so Windows High Contrast (`forced-colors: active`) retains a visible ring, while checkboxes and radios keep the global `:focus-visible` outline. `@media (pointer: coarse)` enforces 44px minimum touch targets on buttons and inputs for gloved field crews, and `@media print` strips chrome and inverts surfaces for field packets.

---

## 6. Component patterns

### Status pill

Inline pill for status / priority / pass-fail. The colour comes from
the tone token — never hand-roll the classes.

```tsx
<span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5
                 text-[10px] font-medium uppercase tracking-wide ring-1
                 bg-emerald-500/15 text-emerald-200 ring-emerald-500/30">
  <span className="inline-block h-1.5 w-1.5 rounded-full bg-current" />
  Active
</span>
```

### Page header

Eyebrow + title + caption + trailing actions, with a dashed hairline
under it.

```tsx
<header className="flex flex-wrap items-end justify-between gap-3 border-b border-dashed border-slate-800 pb-4">
  <div className="min-w-0">
    <p className="section-label">Operations</p>
    <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-slate-100">
      Work orders
    </h1>
    <p className="mt-1 section-label">13 active · 4 overdue</p>
  </div>
  <div className="flex flex-wrap items-center gap-2">{/* actions */}</div>
</header>
```

### Detail row in a `<dl>`

```tsx
<div className="flex flex-col">
  <dt className="font-mono text-[11px] uppercase tracking-wider text-slate-400">Email</dt>
  <dd className="text-sm text-slate-200">admin@example.com</dd>
</div>
```

### Card grid section

```tsx
<section className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
  <header className="mb-3 flex items-baseline justify-between
                     border-b border-dashed border-slate-800 pb-2">
    <h2 className="section-label-strong">North Maintenance District</h2>
    <span className="font-mono text-[11px] tabular-nums text-slate-400">3</span>
  </header>
  {/* ... */}
</section>
```

### Sticky bulk-action bar

```tsx
<div className="flex flex-wrap items-center gap-2 rounded-md border
                border-signal/30 bg-signal/5 px-3 py-2 text-sm text-slate-100">
  <span className="font-medium">{selected.size} selected</span>
  <span className="flex-1" />
  <button className="rounded border border-signal/50 bg-signal/10 px-2 py-1
                     text-xs text-signal hover:border-signal hover:bg-signal/20">
    Dispatch {selected.size}
  </button>
</div>
```

---

## 7. Spacing & layout

- **Page wrapper:** `p-4 sm:p-8 space-y-4` — tighter on mobile,
  breathing room on desktop. `space-y-4` between major sections.
- **Card padding:** `p-4`. For dense info cards, `p-3`.
- **Form gaps:** `space-y-3`.
- **Button gaps within a row:** `gap-2`.
- **Max content widths:** none enforced globally — the operations
  shell uses the full viewport. Constrain individual forms with
  `max-w-lg` (modals) or `max-w-2xl` (settings forms).

---

## 8. Motion

Three animations are pre-baked. **Use them sparingly** — at most one
animated element per screen. All motion and UI transitions are
automatically suppressed under `@media (prefers-reduced-motion: reduce)`
(including `.animate-spin` and SVG arc draw-in).

```css
animate-pulse-soft   /* opacity 1 ↔ 0.5, 2s — for dimmed background dots */
animate-ping-slow    /* expanding ring, 2.5s — for emergency alerts */
animate-arc-draw     /* SVG stroke-dashoffset draw-in — gauge mount */
```

### Emergency alert pattern

```tsx
<span className="relative inline-flex items-center">
  <span className="absolute -left-1 inline-flex h-2 w-2 animate-ping-slow
                   rounded-full bg-rose-400/60" />
  <span className="relative h-2 w-2 rounded-full bg-rose-400 animate-pulse-soft" />
  <span className="ml-2 font-mono text-[10px] uppercase tracking-wider
                   text-rose-200">1 EMERGENCY</span>
</span>
```

---

## 9. Map / chart chrome

If you use **MapLibre GL JS**, reset its default light-theme controls
to match — see the bottom of `src/index.css` for the full block. Key
overrides:

- Control group: `rgba(2, 6, 23, 0.85)` background, `slate-800` border,
  `backdrop-filter: blur(6px)`.
- Icons: `filter: invert(1) hue-rotate(180deg) saturate(0.6) brightness(0.85)`.
- Hover: `rgba(103, 232, 249, 0.08)` (signal at 8% alpha).
- Scale bar + attribution: `slate-300/400`, IBM Plex Mono 10px.

Use the same approach for any third-party library that ships a light
default — Recharts, Chart.js, react-flow, etc. — rather than fighting
class names per chart.

---

## 10. Anti-patterns

Things that look fine in isolation but break the operations-console
feel. Don't:

- ❌ **Generic AI/SaaS fonts.** Inter, Roboto, system-ui as the
  primary face. They make the product feel anonymous.
- ❌ **Purple-pink gradients.** Or any gradient as a primary surface.
  The console aesthetic is flat.
- ❌ **Multiple accent colours.** Pick one signal cyan; tone the rest
  with the semantic palette.
- ❌ **Soft rounded corners on everything.** `rounded` (4px) and
  `rounded-md` (6px) only. Pills can be `rounded-full`. No
  `rounded-2xl` page cards.
- ❌ **Drop shadows.** The dark surfaces don't need elevation —
  borders and dashed rules carry separation.
- ❌ **Coloured icons that aren't statuses.** Icons should be
  `text-slate-400` or `text-slate-300`. Apply tone classes only when
  the icon encodes meaning (e.g. a green check vs. red x).
- ❌ **Title Case for section labels.** Always uppercase + mono +
  tracking-wider + slate-400.
- ❌ **Hand-rolled status badges.** Use the tone scale + the
  `StatusPill` pattern. Never `bg-green-500/20` literally.

---

## 11. Bootstrap checklist

To stamp this look onto a fresh project:

1. **Fonts.** Add the Google Fonts `<link>` to `index.html`.
2. **Tailwind.** Replace `tailwind.config.ts` with §4 above.
3. **Global CSS.** Replace `src/index.css` with §5 above.
4. **Theme tokens.** Create `src/lib/theme.ts` with the tone /
   priority / domain dictionaries from §3 (only the ones your
   product needs).
5. **Components.** Start with `StatusPill`, `PageHeader`, `Button`
   (variants composing `.btn-primary` etc.) — those three cover ~80%
   of the chrome.
6. **Verify.** A new page rendered with just a `PageHeader` and a
   `console-panel` should already feel like the operations console.
   If it feels generic, you're missing the section labels or the
   slate background.

---

*Maintainer: Kyle Cahill (kathail). When tweaking the system, update
this doc in the same PR — the colour scale is a contract.*
