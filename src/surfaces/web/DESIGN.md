# Web design patterns

Use the existing Wake components and tokens before adding a new layout. The
operator needs to scan status, identify work, and reach details on desktop and
mobile. The dev-only `/design` gallery provides examples without authentication
or a backend; it is illustrative, not exhaustive.

## Layout and information

- Use `PageHeader` for list pages and `DetailHeader` for detail pages. Keep
  descriptions static: counts, dates and changing status belong in the content.
- Use shared `Tabs` and `TabPanel`. Keep selection in the URL where supported.
  Show the page header and back link only on the first/Overview tab. Other tabs
  use `SectionHeader` or `Section` for their own content. Conversation is an
  exception: no content header, to preserve room for messages and the composer.
- Use `CardGrid` and `ResourceCard` for short configured collections such as
  workflows, triggers, runners and connections. Show distinguishing information
  immediately; put lengthy detail behind a detail link or borderless disclosure.
- Use `DataList` for longer operational lists. Declare column priorities once;
  mobile shows the primary information and expands secondary detail. Fields with
  `detail` priority remain expandable on desktop too. If an item
  already has a useful card, supply `renderCard`: Work items reuse `BoardCard`.
- Use `DescriptionList` for facts and `ItemList` for simple rows. State belongs at
  the top right via the component's `status` slot, level with the first facts or
  title. Category tags such as root/child stay below the title. Facts must not be
  pushed down by the status at narrow widths.
- **No nested bordered panels.** A card or disclosure supplies the outer border;
  its contents are flat, with dividers where useful. Separate adjacent rounded
  panels with the standard gap; curved borders must never touch.
- Use `Disclosure` for secondary information, not to hide the whole page. Long
  histories and editors belong on separate tabs so they do not bury later content.

## Actions, text and responsive behaviour

- Put detail actions in the summary card, matching Work item Overview. Put a
  small muted explanation directly beneath its buttons, not across the card.
- Keep a primary action visible (Connect, Edit, Save). Use `OverflowMenu` for
  secondary quick actions: desktop popover, phone bottom sheet with Cancel.
  It uses Radix for focus management and keyboard behaviour. Do not rebuild it.
- Use `SelectField`, `FieldRow`, `CopyValue`, `AutoTextArea` and `StickyActions`
  for their existing use cases. Long-text editing has a visible Edit action,
  a growing textarea and reachable Save/Cancel actions.
- JSON uses `JsonView`: syntax colours, small monospace text, **no word wrap**,
  horizontal scrolling, full content height and **no vertical height cap**.
- Use semantic colours, spacing and type tokens from `styles/tokens.css`.
  Existing small scales are `--text-xs` (labels/notes/JSON), `--text-sm` (detail),
  `--text-md` (values/card titles), and `--text-lg` (section headings).
- Shared layouts switch at 40rem of container width; action sheets switch at
  40rem of viewport width. Shell/tab navigation has its existing 48rem phone
  rule. Reuse these decisions rather than adding arbitrary breakpoints.
- Tabs have no blue focus/hover outline box; preserve the shared focus background
  and active underline. Keyboard focus must remain perceivable.

## Exceptions and review

Workflow visualisation, the board, event log, transcript viewer and conversation
have specialised layouts. Reuse the shared headers, tokens and actions around
these layouts; do not force them into tables or change the workflow diagram as
part of routine styling. If a new pattern is needed, explain why existing ones
fail and agree the behaviour before expanding it across pages.

For each UI change, check desktop and phone widths, long text, empty/error/loading
states and relevant interactions. Check overflow, status alignment, nested
borders, tab navigation and touch actions in a real browser. Use typed fixtures
for deterministic edge cases; keep real-data screenshots and credentials out of
the repository. Add or update gallery examples when introducing shared patterns.
Run focused surface tests and report the checks actually run. Before a PR use
`npm run verify:agent`, plus the relevant web/browser tests.

Significant layout, responsive CSS, shared component or interaction changes must
also run Playwright in a real browser at desktop and phone widths. Cover changed
states, not just the initial render: active connection setup, editing, expanded
details, keyboard navigation and hidden panels as applicable. Add browser
regression assertions for bugs and new behaviour; screenshots and jsdom checks
alone do not establish responsive or keyboard correctness. Report the routes,
viewports, states and commands checked, plus any limitations. Use the existing
`npm run test:web:e2e` suite, or its focused Playwright tests while iterating.
