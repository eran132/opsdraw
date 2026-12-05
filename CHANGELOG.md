# Changelog

All notable changes to OpsDraw. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions are those of the desktop app and the git tags. The `opsdraw` CLI and `opsdraw-mcp` server are
versioned separately on npm (`cli-v*` tags publish the CLI, `mcp-v*` tags the server).

## 0.2.1 - 2026-12-05

Desktop app 0.2.1, the `opsdraw` CLI 0.2.1 and `opsdraw-mcp` 0.1.2. No changes to the file format.

### Fixed

- Core: the importers no longer hang on crafted input. Regular expressions in the Ansible,
  cluster config, Terraform and Terraform JSON importers and in file-type detection, which could
  take seconds to minutes on a hostile file, now run in linear time (#42).
- Core: Terraform, Terraform JSON (plan and state) and CloudFormation imports are linear in the
  number of resources; 10,000 resources import in well under a second instead of about 7 s
  (#45, #47). Resources nested in more than 32 Terraform modules are skipped, matching the
  existing limit on nested `child_modules` (#45).
- CLI and MCP server: a file is checked and read through one handle, so it can't be swapped
  between the check and the read; the MCP server writes through a temp file with an
  unpredictable name that must not already exist (#41).
- App: `aria-keyshortcuts` names every backslash in a shortcut, not just the first (#41).

### Added

- `examples/imported/`: six diagrams generated from public sample projects (Docker's voting app,
  an awesome-compose stack, Google's Online Boutique, the terraform-aws-modules EKS module and two
  AWS CloudFormation samples), with their sources and licenses (#46).

## 0.2.0 - 2026-12-05

### Added

- App: the canvas works from the keyboard (#14). Tab and Shift+Tab move through the nodes in
  reading order (mirrored in right-to-left languages) and then the connections; Enter or Space
  selects the focused item and Enter on a selected one edits its label; Alt+arrow goes to the
  nearest node in that direction; the arrow keys still nudge the selection as one undo step.
  **Connect to…** (context menu, properties panel and command palette) connects the selected
  node to one picked from a searchable list, on the sides auto layout would choose; groups and
  nodes with no free side are listed but disabled, with the reason. Nodes and connections have
  screen-reader names ("Service Orders DB, Database, in VPC, 2 connections"), selection changes
  are announced, and connection handles have a 24 px hit area.
- App: auto layout shows that it is working. The → and ↓ buttons wait (the running one with a
  spinner, a still hourglass with reduced motion) and the status bar says "Laying out 500
  nodes…"; the context menu and command palette entries wait too, and a second request is
  ignored. Typing goes on meanwhile; if the text changes before the layout finishes, the stale
  result is dropped instead of overwriting the edits. A failed layout says so.
- Core: auto layout wraps a very long result. Top-level groups and ungrouped nodes are packed
  into rows (→) or columns (↓) so the diagram keeps roughly the stage's aspect ratio (16:10 in
  the CLI and MCP server) instead of one 60,000 px strip; edge sides are kept and edges between
  rows get new `%% @route` lines. Diagrams that already fit are laid out as before.
- App: a **Problems** panel under the code editor lists parse errors, warnings and info from
  the same checks as `opsdraw validate`, with a count badge, Diagram and GitHub groups, and a
  one-click fix for unknown icons ("Use lucide:server", undoable in the editor). A row jumps to its
  line; the editor marks the same lines in its gutter with a squiggle, and nodes with a warning get
  an amber corner badge with the message as a tooltip. Lint runs in a Web Worker after each parse.
- App: while the text has parse errors, the canvas keeps the last valid diagram at 60 % opacity
  under a "Showing the last valid version · 1 problem" badge that jumps to the first error.
  The dimmed canvas is read-only (selection, pan and zoom still work), so no edit can write the
  old diagram over the text being fixed.
- App: selection is linked between the code editor and the canvas. Selecting nodes or a
  connection marks their statement lines with a bar and dims their `@pos`, `@style` and `@route`
  lines, scrolling the editor only when the line is out of view and the editor is not in use;
  putting the cursor on a statement or directive line selects its node or connection, panning
  the canvas only when it is out of view.
- App: six diagram templates (three-tier web app, Kubernetes platform, event-driven, data
  platform, homelab, hybrid on-premises and cloud) under **File › New from template…** and in
  the command palette. Each is a laid-out, colored `.mmd` file in `packages/app/src/templates/`
  that passes `opsdraw validate --strict` in CI, and opens as a new untitled document (asking
  first when there are unsaved changes).
- App: an empty canvas shows a card with **Start from a template**, Import infrastructure…,
  Open a .mmd file, and how to add a first node from the palette or Ctrl+K.
- App: Find in diagram (Ctrl+F, ⌘F on macOS, or View › Find…) opens a search box over the
  canvas that matches node ids, labels and connection labels, case- and accent-insensitively.
  Enter selects and centres the first match and then the next one ("2 of 5"), Shift+Enter the
  previous; Escape closes it and keeps the selection. The command palette also lists nodes and
  groups under "Go to". (#7)
- Isometric export: `renderIsometricSvg` in core, `opsdraw export --iso [--angle 0|90|180|270]`
  in the CLI, and **Export → Isometric SVG / Isometric PNG** in the app (also in the command
  palette). Groups are drawn as plates, nested groups stand on their parents, services are blocks
  with the icon on the top face, and edges follow their 2D routes. Like the flat export, the
  file embeds the diagram source and reopens as the diagram.
- `%% @z <id> <n>` lines raise a node, or a group with its contents, by whole tiers (-8 to 8,
  relative to the parent) in the isometric view. They are presentation like `@pos` and `@style`:
  re-imports and the git merge driver keep them, and `opsdraw validate` warns about ids that don't
  exist (`unknown-z`).
- App: a context menu on the canvas (right-click, Shift+F10 or the Menu key). Nodes and
  selections get Edit label, Change icon…, Color, Move to group, Duplicate, Delete and Reveal in
  code; connections get Edit label, Arrows, Reverse, Delete and Reveal in code; the empty canvas
  gets Paste, Add…, both auto layouts and Fit diagram. Each change is one undo step.
- App: an **As GitHub renders it** toggle in the Mermaid preview draws the diagram without icon
  packs, as GitHub and GitLab do, and says how many icons they can't draw; the setting is kept.
- CLI/MCP `validate`: a `multi-hop-edge` warning for edges whose ends stock Mermaid (GitHub,
  GitLab) would place more than one grid step apart, which makes its layout unstable
  (mermaid-js/mermaid#6166). Core exports `stockMermaidGrid` and `asGitHubRenders`.
- App: unsaved work is kept as a draft in the browser (IndexedDB) and offered back after a crash
  or a closed tab; the status bar says whether the document is saved, unsaved but kept, or
  unsaved.
- A hosted demo at <https://eran132.github.io/opsdraw/>, deployed from `main` by GitHub Pages;
  three example diagrams in `examples/` with SVG exports, and `npm run demo:record` to
  re-record the README demo.
- MCP: `update_node` sets colors (`style: { fill, stroke, color }`, palette names or hex) and
  `read_diagram` returns them; all 16 tools carry the four annotation hints (read-only,
  destructive, idempotent, open-world).
- MCP: a Claude Code plugin (`claude plugin marketplace add eran132/opsdraw`) bundling the server
  with the `architecture-diagram` skill, which is also shipped in the npm package; a
  `server.json` for the MCP Registry (`io.github.eran132/opsdraw`); a publish workflow with npm
  provenance.
- MCP README: install snippets for Cursor, VS Code and Windsurf.
- Desktop: a `.mmd` file double-clicked or passed on the command line opens at launch; on macOS,
  files opened while the app runs replace the current document.
- Repository: Dependabot, a security policy with private vulnerability reporting, Discussions.
- App: automated accessibility checks. The e2e suite runs axe-core on the main screen, the
  command palette, the inspector, the Mermaid preview and the Hebrew UI in both themes, and fails
  on serious or critical violations (#13).

### Changed

- CLI help and README list `.tofu` and `.tfstate` and mention `terraform show -json` input.
- MCP tool descriptions mention plan/state JSON and point `validate` at `describe_format`.
- App: Shift+1, Shift+2, Shift+0 and Fit diagram glide to the new view in 200 ms, and jump
  straight there when the OS asks for reduced motion (#12, WCAG 2.3.3).

### Fixed

- App: groups on the canvas no longer sit inside React Flow's default group frame, which drew a
  second border around them and a gray box behind them in dark mode.
- Documentation described the desktop app and git merge driver as planned; they ship.
- A flaky e2e test on macOS (shift-drag selection box starting on a node).

## 0.1.4 - 2026-10-20

### Added

- Resizable, collapsible panes and a View menu; the layout is remembered.
- Disk array, SAN, NAS and tape library icons.

### Fixed

- Start in English unless the user picked a language.

## 0.1.3 - 2026-10-20

### Added

- Refreshed UI with menus, a command palette and themes.
- Install instructions for the CLI and MCP server from npm; a comparison with draw.io,
  Excalidraw and Mermaid.

## 0.1.2 - 2026-10-20

### Added

- Duplicate and copy/paste, straight lines after aligning, named palette icons.
- `opsdraw` and `opsdraw-mcp` published to npm.

## 0.1.1 - 2026-10-20

### Fixed

- Desktop: palette icons can be dragged onto the canvas.

## 0.1.0 - 2026-10-20

First release: the architecture-as-code editor (Mermaid `architecture-beta` text and a canvas in
two-way sync), importers for Terraform/OpenTofu (HCL, plan and state JSON), CloudFormation,
Kubernetes, cluster configs, Docker Compose, Ansible and Nomad, canvas-faithful SVG/PNG export, the
`opsdraw` CLI with a drift check and GitHub Action, a git merge driver, diagram linting, the MCP
server, and the Tauri desktop app.
