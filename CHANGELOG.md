# Changelog

All notable changes to OpsDraw. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions are those of the desktop app and the git tags. The `opsdraw` CLI and `opsdraw-mcp` server are
versioned separately on npm (`cli-v*` tags publish the CLI, `mcp-v*` tags the server).

## Unreleased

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
- App: a context menu on the canvas (right-click, Shift+F10 or the Menu key). Nodes and
  selections get Edit label, Change icon…, Color, Move to group, Duplicate, Delete and Reveal in
  code; connections get Edit label, Arrows, Reverse, Delete and Reveal in code; the empty canvas
  gets Paste, Add…, both auto layouts and Fit diagram. Each change is one undo step.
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

### Changed

- CLI help and README list `.tofu` and `.tfstate` and mention `terraform show -json` input.
- MCP tool descriptions mention plan/state JSON and point `validate` at `describe_format`.

### Fixed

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
