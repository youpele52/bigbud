# Moment presentation

`@bigbud/moments-ui` renders home moments (see `docs/plans/2026-12-25-home-moments-plan.md`) for every surface. Import explicit subpaths only:

- `presets.css` (all presets) or `presets/base.css` plus `presets/<name>.css`: framework-free CSS for the effects `snow`, `confetti-burst`, `glow`, `shimmer`, `sparkle` and the logo ornaments `santa-hat`, `party-hat`, `sparkle-badge`. A preset's resting styles are its still variant: `prefers-reduced-motion: reduce` and `data-moment-still="true"` turn animation off, `data-moment-paused="true"` freezes it, and `data-moment-faded="true"` fades the effect and ornament (never the banner).
- `react`: `MomentLayer` (decorative effect + ornament) and `MomentBanner` (title, body, CTA through `renderAction`; not dismissible). React is a peer dependency.
- `dom`: `renderMomentMarkup()` for framework-free hosts such as the marketing site, with every value escaped.
- `model`: preset resolution, deterministic particles (at most 80 per moment) and the data attributes the CSS reads.

Every preset is CSS-only; there is no canvas preset in v1. Unknown presets render nothing, so newer feeds degrade to message only. Hosts own eligibility, the CTA matrix (`@bigbud/shared/moments/cta`) and positioning: place the layer and banner in a positioned container whose centre is the logo.

Run `bun run --cwd packages/moments-ui typecheck` and `bun run --cwd packages/moments-ui vitest run`.
