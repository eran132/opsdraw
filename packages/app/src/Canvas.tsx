import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  ConnectionMode,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  applyEdgeChanges,
  applyNodeChanges,
  getViewportForBounds,
  useReactFlow,
  useStoreApi,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type OnSelectionChangeParams,
} from '@xyflow/react';
import {
  SERVICE_SIZE,
  JUNCTION_SIZE,
  descendantsOf,
  makeId,
  removeNode,
  sidesFor,
  type ArchNode,
  type Diagram,
  type NodeLayout,
  type Side,
} from '@opsdraw/core';
import { CanvasActionsContext, nodeTypes, type ArchFlowNode } from './nodes';
import { edgeTypes } from './edges';
import { LabelEditContext, cleanLabelInput, type EditTarget } from './LabelEditor';
import { useTheme } from './theme';
import { copySelection, cutSelection, duplicateSelection, pasteClipboard } from './clipboard';

export type Selection =
  | { type: 'node'; id: string }
  | { type: 'nodes'; ids: string[] }
  | { type: 'edge'; index: number }
  | null;

/** Ids of the selected nodes, whatever the kind of selection. */
export const selectedNodeIds = (s: Selection): string[] =>
  s?.type === 'node' ? [s.id] : s?.type === 'nodes' ? s.ids : [];

/** True when two selections pick the same things, whatever their order or shape. */
export function sameSelection(a: Selection, b: Selection): boolean {
  if (a?.type === 'edge' || b?.type === 'edge')
    return a?.type === 'edge' && b?.type === 'edge' && a.index === b.index;
  const x = selectedNodeIds(a);
  const y = new Set(selectedNodeIds(b));
  return x.length === y.size && x.every((id) => y.has(id));
}

/** Selection for a list of node ids: none, one node or several. */
const nodesSelection = (ids: string[]): Selection =>
  ids.length > 1 ? { type: 'nodes', ids } : ids.length ? { type: 'node', id: ids[0]! } : null;

/** Diagrams bigger than this only draw what is in view. */
export const LARGE_DIAGRAM = 200;

const NUDGE_COMMIT_MS = 400;
const DELETE_KEYS = ['Delete', 'Backspace'];
/**
 * Held while clicking, these add a node to the selection or take it out. Key lists are constants:
 * React Flow re-subscribes its key listeners whenever it gets a new array, and a re-subscription
 * between keydown and keyup leaves the key "held", so later plain clicks toggled nodes.
 */
const MULTI_SELECT_KEYS = ['Shift', 'Meta', 'Control'];
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** What the palette puts on the drag payload. */
export interface PaletteItem {
  kind: ArchNode['kind'];
  icon?: string;
  label: string;
}

export const DRAG_MIME = 'application/x-opsdraw';

export const GROUP_DEFAULT = { w: 320, h: 220 };

/** Fitting the view never zooms out further than this; a bigger diagram shows its top left. */
export const MIN_FIT_ZOOM = 0.75;
const FIT_PADDING = 0.15;
/** Space left between the canvas edge and a group too big to centre. */
const FIT_MARGIN = 24;

/** A label edited in place on the canvas, as typed so far. */
export interface LabelDraft {
  target: EditTarget;
  value: string;
}

/** An edit the app announces with an Undo button; other edits need no name. */
export type CanvasAction = 'paste';

interface Props {
  diagram: Diagram;
  onChange(d: Diagram, action?: CanvasAction): void;
  selection: Selection;
  onSelect(s: Selection): void;
  /** Changes when a new document is loaded, to re-fit the view. */
  fitKey: number;
  /** The label being typed in place, for the inspector to show; null when no edit is open. */
  onLabelDraft?(draft: LabelDraft | null): void;
  /** False while another view (the Mermaid preview) covers the canvas: it ignores keys then. */
  active?: boolean;
}

function depthOf(d: Diagram, n: ArchNode, byId?: Map<string, ArchNode>): number {
  const find = (id: string) => byId?.get(id) ?? d.nodes.find((x) => x.id === id);
  let depth = 0;
  for (let p = n.parent; p && depth < 64; p = find(p)?.parent) depth++;
  return depth;
}

function toFlowNodes(d: Diagram, selected: ReadonlySet<string>): ArchFlowNode[] {
  const fallbackIndex = new Map<string | undefined, number>();
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const depth = new Map(d.nodes.map((n) => [n.id, depthOf(d, n, byId)]));
  // Parents must come before children for the canvas to nest them.
  const ordered = [...d.nodes].sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
  return ordered.map((n) => {
    let l = d.layout[n.id];
    if (!l) {
      // Not positioned yet (typed in the editor): place on a simple grid inside the parent.
      const i = fallbackIndex.get(n.parent) ?? 0;
      fallbackIndex.set(n.parent, i + 1);
      l = { x: 24 + (i % 4) * 128, y: 48 + Math.floor(i / 4) * 120 };
    }
    const node: ArchFlowNode = {
      id: n.id,
      type: n.kind,
      position: { x: l.x, y: l.y },
      data: { label: n.label ?? n.id, icon: n.icon, style: n.style },
      selected: selected.has(n.id),
    };
    if (n.parent && byId.has(n.parent)) node.parentId = n.parent;
    if (n.kind === 'group') {
      node.width = l.w ?? GROUP_DEFAULT.w;
      node.height = l.h ?? GROUP_DEFAULT.h;
      node.zIndex = -1;
    }
    return node;
  });
}

function toFlowEdges(d: Diagram, selectedIndex: number | null): Edge[] {
  return d.edges.map((e, i) => ({
    id: `e${i}`,
    source: e.from,
    target: e.to,
    sourceHandle: e.fromSide,
    targetHandle: e.toSide,
    label: e.label,
    // Auto-layout's stored route when there is one; it is dropped once an end moves.
    ...(e.route?.length ? { type: 'routed', data: { route: e.route } } : { type: 'smoothstep' }),
    selected: i === selectedIndex,
    // A click within 6px of the line selects it.
    interactionWidth: 12,
    markerEnd: e.arrowEnd ? { type: MarkerType.ArrowClosed, width: 18, height: 18 } : undefined,
    markerStart: e.arrowStart ? { type: MarkerType.ArrowClosed, width: 18, height: 18 } : undefined,
  }));
}

/** The parts of a keyboard event the canvas uses; satisfied by React and DOM events alike. */
type CanvasKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'preventDefault'
> & { target: EventTarget | null };

export function Canvas({
  diagram,
  onChange,
  selection,
  onSelect,
  fitKey,
  onLabelDraft,
  active = true,
}: Props) {
  // Lets the e2e suite check the error boundary around the stage.
  if ((window as { opsdrawCrashCanvas?: boolean }).opsdrawCrashCanvas)
    throw new Error('Canvas crash requested for testing');
  const rf = useReactFlow<ArchFlowNode>();
  const store = useStoreApi<ArchFlowNode>();
  const theme = useTheme().resolved;
  const selectedKey = selectedNodeIds(selection).join('\n');
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedEdge = selection?.type === 'edge' ? selection.index : null;
  const [nodes, setNodes] = useState<ArchFlowNode[]>(() =>
    toFlowNodes(diagram, new Set(selectedNodeIds(selection))),
  );
  const [edges, setEdges] = useState<Edge[]>(() => toFlowEdges(diagram, selectedEdge));
  const diagramRef = useRef(diagram);
  diagramRef.current = diagram;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const container = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const next = toFlowNodes(diagram, new Set(selectedKey ? selectedKey.split('\n') : []));
    // Keep each node's measured size: React Flow hides a node it has no size for until it is
    // measured again, which flickers and takes the focus from a label being edited in place.
    setNodes((prev) => {
      const measured = new Map(prev.map((n) => [n.id, n.measured]));
      return next.map((n) => {
        const m = measured.get(n.id);
        return m ? { ...n, measured: m } : n;
      });
    });
  }, [diagram, selectedKey]);

  useEffect(() => {
    setEdges(toFlowEdges(diagram, selectedEdge));
  }, [diagram, selectedEdge]);

  /** Absolute rectangle of a node as the canvas currently draws it. */
  const rectOf = useCallback(
    (id: string) => {
      const n = rf.getInternalNode(id);
      if (!n) return null;
      const { x, y } = n.internals.positionAbsolute;
      return { x, y, w: n.measured.width ?? n.width ?? 0, h: n.measured.height ?? n.height ?? 0 };
    },
    [rf],
  );

  // Fit the view to a newly loaded diagram. Node sizes, the startup layout and the panel widths
  // settle over several renders, so keep re-fitting for a short while, and again whenever the
  // canvas is resized, until the user pans, zooms or drags something themselves. Clicks and key
  // presses end the first, timed phase but not the re-fit on resize.
  const fitting = useRef(true);
  const userMoved = useRef(false);
  /**
   * Fits the diagram into the canvas, but not below MIN_FIT_ZOOM: small text is unreadable and
   * the minimap shows the rest. A diagram that does not fit at that zoom is centred on its
   * top-left group (or its top-left node when it has no groups).
   */
  const fit = useCallback(() => {
    const el = container.current;
    const all = rf.getNodes();
    if (!el || !el.clientWidth || !el.clientHeight || !all.length) {
      void rf.fitView({ padding: FIT_PADDING });
      return;
    }
    const { clientWidth: w, clientHeight: h } = el;
    const whole = getViewportForBounds(rf.getNodesBounds(all), w, h, 0.1, 2, FIT_PADDING);
    if (whole.zoom >= MIN_FIT_ZOOM) {
      void rf.setViewport(whole);
      return;
    }
    const topLevel = all.filter((n) => !n.parentId);
    const groups = topLevel.filter((n) => n.type === 'group');
    let anchor: { x: number; y: number; w: number; h: number } | null = null;
    for (const n of groups.length ? groups : topLevel) {
      const r = rectOf(n.id);
      if (r && (!anchor || r.x + r.y < anchor.x + anchor.y)) anchor = r;
    }
    if (!anchor) return;
    const z = MIN_FIT_ZOOM;
    // Centred along each axis where the anchor fits, else its start edge just inside the canvas.
    const along = (start: number, size: number, room: number) =>
      size * z <= room - 2 * FIT_MARGIN
        ? room / 2 - (start + size / 2) * z
        : FIT_MARGIN - start * z;
    void rf.setViewport({
      x: along(anchor.x, anchor.w, w),
      y: along(anchor.y, anchor.h, h),
      zoom: z,
    });
  }, [rf, rectOf]);

  useEffect(() => {
    fitting.current = true;
    userMoved.current = false;
    const stop = setTimeout(() => (fitting.current = false), 1500);
    return () => clearTimeout(stop);
  }, [fitKey]);

  useEffect(() => {
    if (!fitting.current) return;
    // Re-check when the timer fires: the user may have started interacting in the meantime.
    const t = setTimeout(() => fitting.current && fit(), 60);
    return () => clearTimeout(t);
  }, [nodes, fitKey, fit]);

  useEffect(() => {
    const el = container.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      if (userMoved.current) return;
      clearTimeout(t);
      t = setTimeout(() => !userMoved.current && fit(), 60);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(t);
    };
  }, [fit]);

  const stopFitting = useCallback(() => {
    fitting.current = false;
  }, []);

  const onUserMove = useCallback(() => {
    fitting.current = false;
    userMoved.current = true;
  }, []);

  const onNodesChange = useCallback(
    (changes: NodeChange<ArchFlowNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns)),
    [],
  );

  // Only selection is taken from the canvas; removals go through onDelete into the diagram.
  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const select = changes.filter((c) => c.type === 'select');
    if (select.length) setEdges((es) => applyEdgeChanges(select, es));
  }, []);

  /** Deepest group under a point, skipping `exclude` and everything inside it. */
  const groupAt = useCallback(
    (point: { x: number; y: number }, exclude?: string) => {
      const d = diagramRef.current;
      const skip = exclude ? descendantsOf(d, exclude) : new Set<string>();
      let best: { id: string; depth: number; area: number } | null = null;
      for (const g of d.nodes) {
        if (g.kind !== 'group' || skip.has(g.id)) continue;
        const r = rectOf(g.id);
        if (!r || point.x < r.x || point.y < r.y || point.x > r.x + r.w || point.y > r.y + r.h)
          continue;
        const cand = { id: g.id, depth: depthOf(d, g), area: r.w * r.h };
        if (
          !best ||
          cand.depth > best.depth ||
          (cand.depth === best.depth && cand.area < best.area)
        )
          best = cand;
      }
      return best?.id;
    },
    [rectOf],
  );

  const onNodeDragStop = useCallback(
    (_: unknown, __: unknown, dragged: ArchFlowNode[]) => {
      const d = diagramRef.current;
      const layout = { ...d.layout };
      const parents = new Map<string, string | undefined>();
      for (const n of dragged) {
        const r = rectOf(n.id);
        if (!r) continue;
        const parent = groupAt({ x: r.x + r.w / 2, y: r.y + r.h / 2 }, n.id);
        const pr = parent ? rectOf(parent) : null;
        const prev = layout[n.id];
        const next: NodeLayout = { x: r.x - (pr?.x ?? 0), y: r.y - (pr?.y ?? 0) };
        if (prev?.w !== undefined) Object.assign(next, { w: prev.w, h: prev.h });
        if (d.nodes.find((x) => x.id === n.id)?.kind === 'group') {
          next.w ??= r.w;
          next.h ??= r.h;
        }
        layout[n.id] = next;
        parents.set(n.id, parent);
      }
      const nodes = d.nodes.map((n) => {
        if (!parents.has(n.id)) return n;
        const { parent: _old, ...rest } = n;
        const parent = parents.get(n.id);
        return parent ? { ...rest, parent } : rest;
      });
      onChange({ ...d, nodes, layout });
    },
    [groupAt, onChange, rectOf],
  );

  /** Set when Escape cancels a connection being dragged, so letting go creates nothing. */
  const connectionCancelled = useRef(false);

  const cancelConnection = useCallback(() => {
    connectionCancelled.current = true;
    // React Flow ends a connection drag on mouseup anywhere in the document.
    document.dispatchEvent(new MouseEvent('mouseup'));
  }, []);

  const onConnect = useCallback(
    (c: Connection) => {
      if (connectionCancelled.current) return;
      if (!c.source || !c.target || c.source === c.target) return;
      const d = diagramRef.current;
      const a = rectOf(c.source);
      const b = rectOf(c.target);
      const guess =
        a && b
          ? sidesFor({ x: a.x + a.w / 2, y: a.y + a.h / 2 }, { x: b.x + b.w / 2, y: b.y + b.h / 2 })
          : { fromSide: 'R' as Side, toSide: 'L' as Side };
      onChange({
        ...d,
        edges: [
          ...d.edges,
          {
            from: c.source,
            to: c.target,
            fromSide: (c.sourceHandle as Side | null) ?? guess.fromSide,
            toSide: (c.targetHandle as Side | null) ?? guess.toSide,
            arrowEnd: true,
          },
        ],
      });
      onSelect({ type: 'edge', index: d.edges.length });
    },
    [onChange, onSelect, rectOf],
  );

  const onDelete = useCallback(
    ({ nodes: gone, edges: goneEdges }: { nodes: ArchFlowNode[]; edges: Edge[] }) => {
      let d = diagramRef.current;
      const drop = new Set(goneEdges.map((e) => Number(e.id.slice(1))));
      d = { ...d, edges: d.edges.filter((_, i) => !drop.has(i)) };
      for (const n of gone) d = removeNode(d, n.id);
      onChange(d);
      onSelect(null);
    },
    [onChange, onSelect],
  );

  const onSelectionChange = useCallback(
    ({ nodes: ns, edges: es }: OnSelectionChangeParams) => {
      // Nodes win over edges picked up with them; only one edge can be shown at a time.
      const next: Selection = ns.length
        ? nodesSelection(ns.map((n) => n.id))
        : es.length
          ? { type: 'edge', index: Number(es[es.length - 1]!.id.slice(1)) }
          : null;
      // The canvas reports again whenever its nodes are rebuilt; passing an unchanged selection
      // back up would rebuild them once more, without end.
      if (sameSelection(next, selectionRef.current)) return;
      onSelect(next);
    },
    [onSelect],
  );

  /** A plain click on a node of a multi-selection selects only that node. */
  const onNodeClick = useCallback(
    (e: React.MouseEvent, node: ArchFlowNode) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey) return;
      const next: Selection = { type: 'node', id: node.id };
      if (sameSelection(next, selectionRef.current)) return;
      selectionRef.current = next;
      onSelect(next);
    },
    [onSelect],
  );

  /** Shift+1 fits the diagram, Shift+2 the selection, Shift+0 zooms to 100%. */
  const viewKey = useCallback(
    (code: string) => {
      if (code === 'Digit1') {
        // Back to automatic fitting, as on load.
        userMoved.current = false;
        fit();
        return true;
      }
      if (code === 'Digit2') {
        const ids = selectedNodeIds(selectionRef.current);
        if (!ids.length) return false;
        userMoved.current = true;
        void rf.fitView({ nodes: ids.map((id) => ({ id })), padding: 0.15 });
        return true;
      }
      if (code === 'Digit0') {
        userMoved.current = true;
        void rf.zoomTo(1);
        return true;
      }
      return false;
    },
    [fit, rf],
  );

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      const raw = event.dataTransfer.getData(DRAG_MIME);
      if (!raw) return;
      event.preventDefault();
      const item = JSON.parse(raw) as PaletteItem;
      const d = diagramRef.current;
      const point = rf.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const parent = groupAt(point);
      const pr = parent ? rectOf(parent) : null;
      const size =
        item.kind === 'group'
          ? GROUP_DEFAULT
          : item.kind === 'junction'
            ? JUNCTION_SIZE
            : SERVICE_SIZE;
      const id = makeId(
        item.kind === 'junction' ? 'junction' : item.label.toLowerCase(),
        d.nodes.map((n) => n.id),
      );
      const node: ArchNode = { id, kind: item.kind };
      if (item.kind !== 'junction') node.label = item.label;
      if (item.icon) node.icon = item.icon;
      if (parent) node.parent = parent;
      const layout: NodeLayout = {
        x: point.x - size.w / 2 - (pr?.x ?? 0),
        y: point.y - size.h / 2 - (pr?.y ?? 0),
      };
      if (item.kind === 'group') Object.assign(layout, { w: size.w, h: size.h });
      onChange({ ...d, nodes: [...d.nodes, node], layout: { ...d.layout, [id]: layout } });
      onSelect({ type: 'node', id });
    },
    [groupAt, onChange, onSelect, rectOf, rf],
  );

  const actions = useMemo(
    () => ({
      resizeGroup(id: string, box: { x: number; y: number; width: number; height: number }) {
        const d = diagramRef.current;
        onChange({
          ...d,
          layout: { ...d.layout, [id]: { x: box.x, y: box.y, w: box.width, h: box.height } },
        });
      },
    }),
    [onChange],
  );

  /**
   * Arrow-key nudges move the selection right away and are written to the diagram once the keys
   * go quiet, so a burst of presses is a single undo step.
   */
  const nudge = useRef<{
    start: Map<string, { x: number; y: number }>;
    dx: number;
    dy: number;
    timer: ReturnType<typeof setTimeout> | undefined;
  } | null>(null);

  const commitNudge = useCallback(() => {
    const n = nudge.current;
    if (!n) return;
    clearTimeout(n.timer);
    nudge.current = null;
    if (!n.dx && !n.dy) return;
    const d = diagramRef.current;
    const layout = { ...d.layout };
    for (const [id, p] of n.start) layout[id] = { ...layout[id], x: p.x + n.dx, y: p.y + n.dy };
    onChange({ ...d, layout });
  }, [onChange]);

  const commitNudgeRef = useRef(commitNudge);
  commitNudgeRef.current = commitNudge;
  useEffect(() => () => commitNudgeRef.current(), []);

  /** Pointer position on the canvas (flow coordinates), or null when it is elsewhere. */
  const pointer = useRef<{ x: number; y: number } | null>(null);

  /** Ctrl/Cmd+D duplicates, +C copies, +X cuts and +V pastes the canvas selection. */
  const clipboardAction = useCallback(
    async (key: 'd' | 'c' | 'x' | 'v') => {
      const d = diagramRef.current;
      let ids = nodesRef.current.filter((n) => n.selected).map((n) => n.id);
      // A shortcut pressed right after a click can arrive before the canvas state re-renders.
      if (!ids.length) ids = selectedNodeIds(selectionRef.current);
      if (key === 'd') {
        if (!ids.length) return;
        const out = duplicateSelection(d, ids);
        onChange(out.diagram);
        onSelect(out.selection);
      } else if (key === 'c') {
        await copySelection(d, ids);
      } else if (key === 'x') {
        const out = await cutSelection(d, ids);
        if (!out) return;
        onChange(out);
        onSelect(null);
        // The focused node is gone; keep the focus on the canvas so a paste can follow.
        container.current?.focus({ preventScroll: true });
      } else {
        const box = container.current?.getBoundingClientRect();
        const fallback = box
          ? rf.screenToFlowPosition({ x: box.x + box.width / 3, y: box.y + box.height / 3 })
          : { x: 0, y: 0 };
        const out = await pasteClipboard(d, {
          pointer: pointer.current,
          fallback,
          groupAt: (p) => groupAt(p),
        });
        // The diagram may have changed while the clipboard was read; paste into the current one.
        if (!out || diagramRef.current !== d) return;
        onChange(out.diagram, 'paste');
        onSelect(out.selection);
      }
    },
    [groupAt, onChange, onSelect, rf],
  );

  /** The node or connection whose label is being edited in place. */
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const onLabelDraftRef = useRef(onLabelDraft);
  onLabelDraftRef.current = onLabelDraft;

  /** Opens the in-place editor on a node (not a junction: it has no label) or a connection. */
  const startEdit = useCallback(
    (target: EditTarget) => {
      commitNudge();
      if (target.type === 'node') {
        const n = diagramRef.current.nodes.find((x) => x.id === target.id);
        if (!n || n.kind === 'junction') return false;
        if (!sameSelection(selectionRef.current, { type: 'node', id: n.id }))
          onSelect({ type: 'node', id: n.id });
        onLabelDraftRef.current?.({ target, value: n.label ?? n.id });
      } else {
        const index = Number(target.id.slice(1));
        const e = diagramRef.current.edges[index];
        if (!e) return false;
        if (!sameSelection(selectionRef.current, { type: 'edge', index }))
          onSelect({ type: 'edge', index });
        onLabelDraftRef.current?.({ target, value: e.label ?? '' });
      }
      setEditing(target);
      return true;
    },
    [commitNudge, onSelect],
  );

  /** Edits the label of the selected node or connection, for F2 and Enter. */
  const editSelection = useCallback(() => {
    const s = selectionRef.current;
    if (s?.type === 'node') return startEdit({ type: 'node', id: s.id });
    if (s?.type === 'edge') return startEdit({ type: 'edge', id: `e${s.index}` });
    return false;
  }, [startEdit]);

  const labelEditing = useMemo(
    () => ({
      target: editing,
      onDraft(value: string) {
        const target = editingRef.current;
        if (target) onLabelDraftRef.current?.({ target, value });
      },
      onFinish(value: string | null, byKey: boolean) {
        const target = editingRef.current;
        setEditing(null);
        onLabelDraftRef.current?.(null);
        // After Enter or Escape the keyboard stays on the canvas; a click elsewhere keeps its focus.
        if (byKey) container.current?.focus({ preventScroll: true });
        if (!target || value === null) return;
        const label = cleanLabelInput(value);
        const d = diagramRef.current;
        if (target.type === 'node') {
          const n = d.nodes.find((x) => x.id === target.id);
          // A node always shows a label; an emptied field leaves it as it was.
          if (!n || !label || label === (n.label ?? n.id)) return;
          onChange({ ...d, nodes: d.nodes.map((x) => (x === n ? { ...x, label } : x)) });
        } else {
          const index = Number(target.id.slice(1));
          const e = d.edges[index];
          // An emptied field takes the label off the connection.
          if (!e || (label || undefined) === e.label) return;
          const edges = d.edges.map((x, i) => {
            if (i !== index) return x;
            const { label: _old, ...rest } = x;
            return label ? { ...rest, label } : rest;
          });
          onChange({ ...d, edges });
        }
      },
    }),
    [editing, onChange],
  );

  // The node or connection went away while being edited (typed out in the code editor, undone).
  useEffect(() => {
    if (!editing) return;
    const gone =
      editing.type === 'node'
        ? !diagram.nodes.some((n) => n.id === editing.id)
        : !diagram.edges[Number(editing.id.slice(1))];
    if (gone) {
      setEditing(null);
      onLabelDraftRef.current?.(null);
    }
  }, [diagram, editing]);

  const onKeyDown = useCallback(
    (e: CanvasKeyEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const dir = ARROWS[e.key];
      const mod = e.ctrlKey || e.metaKey;
      if (!dir || mod || e.altKey) {
        commitNudge();
        if (mod && !e.altKey && !e.shiftKey) {
          const key = e.key.toLowerCase();
          if (key === 'd' || key === 'c' || key === 'x' || key === 'v') {
            e.preventDefault();
            void clipboardAction(key);
          } else if (key === 'a') {
            e.preventDefault();
            const next = nodesSelection(diagramRef.current.nodes.map((n) => n.id));
            if (!sameSelection(next, selectionRef.current)) onSelect(next);
          }
        } else if ((e.key === 'F2' || e.key === 'Enter') && !mod && !e.altKey && !e.shiftKey) {
          if (editSelection()) e.preventDefault();
        } else if (e.key === 'Escape' && !mod && !e.altKey) {
          // First cancel a connection being drawn, then clear the selection. With neither, the
          // key goes on (to leave focus mode).
          if (store.getState().connection.inProgress) {
            e.preventDefault();
            cancelConnection();
          } else if (selectionRef.current) {
            e.preventDefault();
            onSelect(null);
          }
        } else if (e.shiftKey && !mod && !e.altKey && e.code && viewKey(e.code)) {
          e.preventDefault();
        }
        return;
      }
      const all = nodesRef.current;
      const selected = new Set(all.filter((n) => n.selected).map((n) => n.id));
      const byId = new Map(all.map((n) => [n.id, n]));
      // A child already moves with its group; moving it too would double the step.
      const hasSelectedAncestor = (n: ArchFlowNode) => {
        for (let p = n.parentId, i = 0; p && i < 64; p = byId.get(p)?.parentId, i++)
          if (selected.has(p)) return true;
        return false;
      };
      const moving = all.filter((n) => n.selected && !hasSelectedAncestor(n));
      if (!moving.length) return;
      e.preventDefault();
      const ids = moving.map((n) => n.id).join('\n');
      if (nudge.current && [...nudge.current.start.keys()].join('\n') !== ids) commitNudge();
      const burst = (nudge.current ??= {
        start: new Map(moving.map((n) => [n.id, { ...n.position }])),
        dx: 0,
        dy: 0,
        timer: undefined,
      });
      const step = e.shiftKey ? 1 : 8;
      burst.dx += dir[0] * step;
      burst.dy += dir[1] * step;
      setNodes((ns) =>
        ns.map((n) => {
          const s = burst.start.get(n.id);
          return s ? { ...n, position: { x: s.x + burst.dx, y: s.y + burst.dy } } : n;
        }),
      );
      clearTimeout(burst.timer);
      burst.timer = setTimeout(commitNudge, NUDGE_COMMIT_MS);
    },
    [cancelConnection, clipboardAction, commitNudge, editSelection, onSelect, store, viewKey],
  );

  // A re-render can replace the focused node's element, dropping focus to <body>. Keys pressed
  // then would reach nothing, so route them to the canvas while it has a selection or the
  // pointer is over it. Inputs and the code editor keep their own keys (focus is not on body).
  useEffect(() => {
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !activeRef.current) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body) return;
      const hasSelection = nodesRef.current.some((n) => n.selected);
      if (!hasSelection && !pointer.current) return;
      onKeyDown(e);
      if (e.defaultPrevented) container.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, [onKeyDown]);

  return (
    <CanvasActionsContext.Provider value={actions}>
      <LabelEditContext.Provider value={labelEditing}>
        <div
          ref={container}
          className="canvas"
          data-active={active}
          // Hidden behind the preview: out of the tab order and the accessibility tree.
          inert={!active}
          dir="ltr"
          // Focusable so arrow keys reach it after a click on the empty pane, not only on a node.
          tabIndex={-1}
          onMouseDownCapture={() => {
            const el = container.current;
            if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
          }}
          onKeyDown={onKeyDown}
          onMouseMove={(e) => {
            pointer.current = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          }}
          onMouseLeave={() => {
            pointer.current = null;
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commitNudge();
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={onDrop}
          // Any interaction with the canvas (click, key, drop) ends the timed fitting after a load,
          // so pasting or adding a node right away never moves the view under the user.
          onPointerDownCapture={stopFitting}
          onKeyDownCapture={stopFitting}
          onDropCapture={stopFitting}
        >
          <ReactFlow<ArchFlowNode>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onNodeDragStop={onNodeDragStop}
            onNodeDragStart={onUserMove}
            // Only user gestures carry an event; programmatic fitView calls don't. onMove, not
            // onMoveStart: a plain click on the pane starts a move that never changes the view.
            onMove={(event) => event && onUserMove()}
            onConnectStart={() => (connectionCancelled.current = false)}
            onConnectEnd={() => (connectionCancelled.current = false)}
            onConnect={onConnect}
            onDelete={onDelete}
            onSelectionChange={onSelectionChange}
            onNodeDoubleClick={(_, node) => startEdit({ type: 'node', id: node.id })}
            onEdgeDoubleClick={(_, edge) => startEdit({ type: 'edge', id: edge.id })}
            connectionMode={ConnectionMode.Loose}
            // React Flow listens for Delete on the whole document; not while the canvas is hidden.
            deleteKeyCode={active ? DELETE_KEYS : null}
            multiSelectionKeyCode={MULTI_SELECT_KEYS}
            // Arrow keys are handled above, in grid steps and as one undoable change.
            disableKeyboardA11y
            onlyRenderVisibleElements={diagram.nodes.length > LARGE_DIAGRAM}
            colorMode={theme}
            snapToGrid
            snapGrid={[8, 8]}
            fitView
            fitViewOptions={{ padding: FIT_PADDING, minZoom: MIN_FIT_ZOOM }}
            // The default floor (0.5) can't fit a wide diagram into a narrow canvas pane.
            minZoom={0.1}
            proOptions={{ hideAttribution: false }}
          >
            <Background gap={16} />
            <Controls />
            <MiniMap pannable zoomable style={{ width: 168, height: 112 }} />
          </ReactFlow>
        </div>
      </LabelEditContext.Provider>
    </CanvasActionsContext.Provider>
  );
}
