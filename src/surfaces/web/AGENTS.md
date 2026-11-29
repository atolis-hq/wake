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
Use the verification instructions in the root AGENTS.md before opening a PR.
