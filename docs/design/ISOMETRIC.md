# Isometric view

How OpsDraw draws a diagram in 2.5D: services as blocks on raised group plates, seen from above at an
angle, as Cloudcraft and FossFLOW do. This document decides the scope, the file format change, the
rendering approach and the order of work. Phases A and B are tracked as #29 and #30.

## Why isometric, not 3D

People asked for "3D" diagrams, but what they want is the isometric look:

- In the December 2026 research on homelab diagrams (see [INFRA-COMPONENTS.md](INFRA-COMPONENTS.md)),
  the isometric tool FossFLOW drew 809 upvotes on r/homelab, more than any other diagram-tool post.
- Cloudcraft, the best-known commercial architecture tool with a "3D" view, is isometric. It has no
  free camera.
- In an isometric drawing, a projected point's position depends only on its x, y and z. Nothing gets
  smaller with distance. Labels stay readable and the picture is deterministic, so it can be checked
  into a repository and compared in CI like the 2D SVG.

A real 3D scene (three.js or WebGL) is out of scope. It would add a large bundle and a camera for users
to fight with. It is hard to make accessible, it cannot be rendered by the CLI without a GPU, and its
output is a screenshot, not a file that diffs.

## Principles

1. **Same file, new projection.** The isometric view is computed from the diagram's existing `%% @pos`
   layout. A diagram never needs to be laid out twice, and every `.mmd` file that works today gets an
   isometric view for free.
2. **Stock Mermaid is unaffected.** Anything new in the file is a `%%` comment, which Mermaid ignores.
   GitHub keeps rendering the 2D diagram.
3. **Core first.** The renderer lives in `packages/core` next to `renderDiagramSvg`, so the app, the
   CLI and the MCP server share one implementation and one set of tests.
4. **Read-only before editable.** Users edit in 2D and look at the result in isometric. Editing in the
   isometric view is a separate, later decision (Phase C).

## Projection

The view uses the 2:1 dimetric projection that "isometric" usually means in technical illustration and
pixel art. The ground grid's lines rise at atan(1/2) ≈ 26.57° rather than true isometric's 30°. Edges
at that angle land on whole pixels, so rasterized PNGs stay crisp.

For a ground point (x, y) at height z, in diagram units:

```
sx = (x - y)
sy = (x + y) / 2 - z
```

Before projection, the diagram is rotated about its centre by the selected view angle (0°, 90°, 180°
or 270°, default 0°). The rotation lets users look at the diagram from any of its four corners. It
also rescues layouts where a tall block hides something behind it.

## What gets drawn

| 2D element          | Isometric element                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Group               | A plate: a thin slab with the group's colour, its title on the front edge. A nested group sits one level higher than its parent, so nesting reads as stacking.                                                                                                                 |
| Service             | A block with the node's `w × h` footprint and a fixed height (default 24 units). The top face carries the icon, skewed onto the face. The label is drawn upright in front of the block, never skewed, so it stays readable and RTL text keeps working.                         |
| Junction            | A small post at the junction point.                                                                                                                                                                                                                                            |
| Edge                | A line on the plate it starts on, following the same route as in 2D (`routePoints`, including `%% @route`). If the two ends are at different heights, the line climbs vertically at the target end. Line jumps are off: crossings in isometric are already separated by depth. |
| Edge label          | Upright, at the same point along the route as in 2D.                                                                                                                                                                                                                           |
| `%% @style` colours | The top face uses the fill colour. The two side faces use the same colour darkened by 15% and 30%, so the light seems to come from the top left in every theme.                                                                                                                |
| Legend              | Unchanged, drawn flat in a corner.                                                                                                                                                                                                                                             |

**Draw order.** Faces are drawn back to front (painter's algorithm). Each solid is sorted by the
projected depth of its nearest bottom corner (`x + y` after rotation, then z). Plates go before
everything that stands on them. The diagram model has no overlapping solids (siblings never
overlap in a valid layout), so a per-solid sort is enough. No polygon splitting is needed.

**Themes.** Light, dark and auto reuse the 2D palette and the same `prefers-color-scheme` handling.

**Metadata.** Like the 2D export, the SVG embeds the Mermaid source (`SOURCE_METADATA_ID`), so an
isometric image dropped into the app or `opsdraw` reopens as the original diagram.

## File format: optional tiers

One optional directive lets users stack things vertically when the plan view does not say enough, for
example a data tier underneath an app tier:

```
%% @z <id> <n>
```

- `n` is a whole number of tiers, from -8 to 8. Each tier adds the plate thickness plus a gap
  (default 40 units). `@z` on a group lifts the group and everything in it.
- A tier is relative to the node's parent, like `@pos`.
- `@z` is presentation, like `@pos` and `@style`. `merge` and `merge3` treat it the same way: never
  part of the structure, kept from the previous version when the structure changes.
- The parser keeps the line and the serializer writes it after the `@style` lines. Ids that do not
  exist are reported by `opsdraw lint` (new rule `unknown-z`, warning).
- The 2D canvas ignores `@z`, apart from the Inspector, which shows and edits it in an "Isometric"
  section (Phase B).

## Phases

### Phase A: isometric SVG export (M)

1. `packages/core/src/iso.ts`: `renderIsometricSvg(diagram, options)`.
   - The options extend `SvgOptions` with `angle: 0 | 90 | 180 | 270` and `blockHeight`.
   - It reuses `absoluteRects`, `routePoints`, `humanizeIcon`/`legendEntries` and the icon resolver.
   - Exported from `packages/core/src/index.ts`.
2. `@z` in `mermaid.ts` (parse and serialize), `merge.ts`, `merge3.ts` and `lint.ts`, with unit tests
   for the round trip and both merges.
3. CLI: `opsdraw export <in.mmd> -o <out.svg> --iso [--angle 0|90|180|270]`. The help text and README
   are updated.
4. App: **Export → Isometric SVG** and **Isometric PNG** in the menu and the command palette. PNG reuses
   `png.ts`.
5. Tests:
   - Snapshot tests on three fixture diagrams (flat, nested groups, `@z` tiers) at every angle. The
     snapshots are SVG text, so a change shows up in review as a diff.
   - A test that the exported SVG reopens as the same diagram.
   - An e2e test that the menu item downloads a file containing the embedded source.

Done when `opsdraw export --iso` produces a correct image for every sample in the repository, in
both themes, and the app can export it.

### Phase B: isometric preview tab (M)

1. A third view, **Isometric**, after **Canvas** and **Mermaid preview** (`View` in `App.tsx`). It
   renders `renderIsometricSvg` live as the diagram changes, with pan and zoom like the Mermaid preview.
2. A toolbar in the view with rotate left and right (also `[` and `]`) and a block-height slider. The
   chosen angle is stored per browser, like the wheel mode.
3. Clicking a block or plate selects that node, and the selection is highlighted in the isometric view
   too. Switching back to Canvas keeps the selection.
4. The Inspector gets an "Isometric" section with the tier (`@z`) field.
5. Accessibility: the view's SVG has `role="img"` and an `aria-label` that names the diagram. Each
   selectable solid is a focusable element with the node's label, so Tab moves between nodes as on the
   canvas.
6. i18n strings in all eight locales. RTL layouts keep the toolbar mirrored, but not the drawing.
7. Tests: e2e for switching views, rotating, click-to-select, and keyboard selection.

Done when a user can edit in 2D, look at the result in isometric, click a block to select it, and
switch back without losing anything.

### Phase C: editing in the isometric view (L, not planned)

Dragging blocks on the isometric plane, resizing, and connecting would need inverse projection,
hit-testing on skewed faces, and a second set of interactions to keep in step with the canvas. We will
decide on this only if users ask for it after Phase B ships.

## Not doing

- A three.js or WebGL scene, a free camera, perspective, or lighting beyond the fixed face shading.
- 3D models or isometric icon packs. Icons are the same flat icons, skewed onto the top face. A vendor
  isometric icon set can be considered later as an icon pack.
- Isometric output from the MCP server. It has no export tool today. If one is added, it takes an
  `iso` flag.

## Open questions

- **Block height.** One fixed height for all blocks, or should `@z` also accept a height
  (`%% @z <id> <tier> h=<n>`)? Start fixed and add height only if users ask.
- **Edges between tiers.** The line climbs vertically at the target end. If that reads badly with
  many tiers, an alternative is a sloped ramp from source to target.
- **Large diagrams.** The renderer has no culling. Diagrams with more than about 500 nodes may need it in the
  preview tab. Phase B will measure this.
