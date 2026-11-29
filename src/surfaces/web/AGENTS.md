# Web UI changes

Read [DESIGN.md](DESIGN.md) and the relevant shared components in
`src/components/ui/index.ts` before changing a screen. These are the agreed Wake
patterns; external design skills must work within them.

Reuse components before adding feature CSS. Keep feature CSS for specialised
content, remove obsolete selectors when migrating, and keep accessibility and
mobile behaviour in shared components. Do not introduce nested bordered panels,
dynamic header descriptions, wrapped JSON, or another hand-written tab bar.

Review desktop and mobile states and update affected tests. The development
`/design` gallery is a place to demonstrate new shared patterns without a backend.
Significant changes to layouts, shared components, responsive CSS or interactions
require a Playwright pass in a real browser at desktop and phone widths. Exercise
the changed states (including active setup/editing and expanded details), and
check keyboard focus and hidden content. Add regression assertions for bugs and
new behaviour; screenshots alone and jsdom tests are insufficient. Report routes,
viewports, states and commands actually checked, and any checks you could not run.
Use the verification instructions in the root AGENTS.md before opening a PR.
