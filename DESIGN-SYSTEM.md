# LanGo design system — round 12 report

## Principles and where they are applied

### 1. Itten / Albers color theory (60-30-10 + complementary harmony)
- **60%** warm neutrals derived from the cream #E6E4DC (surfaces #FAF8F5 / #F4F1EC / #EDE9E2, borders #E9E2D8) — backgrounds, cards, sheets.
- **30%** ink #272A2D family (text #1E2124, muted #646A70) — text, icons, structure.
- **10%** brand orange #EB5B38 — primary actions, active states, pins, badges. Restraint keeps the accent meaningful.
- **Complementary** teal-blue (hue ≈195–209°, opposite orange on the wheel): `--secondary #1B6AC9` (links, location, delivery) and `--tertiary #0E7C86` (verified-merchant badge, trust signals). Blue reads as trust next to orange energy (Albers: simultaneous contrast makes each color stronger beside its complement).

### 2. Material Design 3 color roles (from brand seed #EB5B38)
Full light + dark schemes in `css/app.css` `:root` / `html[data-theme="dark"]`: primary / on-primary, primary-container / on-primary-container, secondary, tertiary, error, success, warning, surface tiers, outline. Every text pair verified **WCAG AA ≥ 4.5:1** (measured):
- White on primary buttons: gradient `#C94727 → #B53E20` = 4.76–5.71:1 (the old #EB5B38 flat was 3.45:1 — failed AA).
- Body text #1E2124 on #FAF8F5 = 15.26:1; muted #646A70 = 4.51:1 (darkened from #6E7379).
- Badge texts: green #157347 on #E2F5E9 = 5.17:1; red #C92A2A on #FDECEC = 4.78:1; blue #1B6AC9 on #E3F0FC = 4.59:1; amber #8A5F00 on #FFF3D6 ≈ 4.9:1.
- Dark scheme mirrors roles with light-on-dark pairs ≥ 7.5:1.

### 3. Müller-Brockmann grid + type scale
- 8pt spacing tokens `--sp-1..6` (4/8/12/16/24/32) used by new components; radii scale `--r-sm/md/lg/xl/full` unified across buttons, chips, sheets, cards.
- Type scale 1.25 ratio `--fs-xs..2xl` (11 / 12.5 / 15 / 17 / 21 / 26) on Cairo.

### 4. Airbnb / Uber / Instagram surface patterns
- Cards: one elevation token set (`--elev-1/2/3`), consistent radius + border.
- Sheets: spring motion (WAAPI), grabber, sticky head — same anatomy everywhere.
- Chips/badges: single pill geometry; state colors from roles (success/error/warning/tertiary containers).
- Buttons unified: primary (brand gradient, AA), secondary (soft container), ghost, danger — same heights (≥44px), same radius, visible focus ring `--focus-ring`.

### 5. Identity restraint
Brand gradient appears only in: logo/splash (untouched), primary CTA, navigate button. Everything else is flat token color — the orange stays special. Logo shape/colors unchanged (Lotfi's rule).

## Performance
CSS-only changes (tokens + component rules); no new assets except the lazy-loaded QR library (56 KB, fetched only when a merchant opens the QR sheet) and `js/motion.js` (~4 KB, WAAPI transform/opacity only). FPS re-measured with the round-10 method (4× CPU throttle) — see handoff numbers.

## Screenshots
Before (round-11 state, `screenshots/`): phone-home-map.png (pre-token run), phone-store-list.png, phone-community.png, phone-dark-en.png.
After (round 12): design-after-home-light.png, design-after-stores-light.png, design-after-community-light.png, design-after-seller-light.png, design-after-home-dark.png, design-after-stores-dark.png, design-after-community-dark.png, design-after-seller-dark.png.
