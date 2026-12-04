import { describe, expect, it } from 'vitest';
import { parseArchitecture } from '@opsdraw/core';
import { nearestInDirection, readingOrder, stepItem, tabOrder, type Box } from '../src/keyboard';

const box = (id: string, x: number, y: number, w = 96, h = 88): Box => ({ id, x, y, w, h });

describe('readingOrder', () => {
  it('reads rows top to bottom and each row left to right', () => {
    const boxes = [box('c', 0, 200), box('b', 200, 4), box('a', 0, 0), box('d', 200, 196)];
    expect(readingOrder(boxes)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('mirrors each row in right-to-left layouts', () => {
    const boxes = [box('a', 0, 0), box('b', 200, 0), box('c', 0, 200)];
    expect(readingOrder(boxes, true)).toEqual(['b', 'a', 'c']);
  });

  it('starts a new row once a top is half a node lower', () => {
    expect(readingOrder([box('low', 0, 50), box('high', 300, 0)])).toEqual(['high', 'low']);
    expect(readingOrder([box('a', 300, 0), box('b', 0, 40)])).toEqual(['b', 'a']);
  });

  it('is stable for equal positions', () => {
    expect(readingOrder([box('b', 0, 0), box('a', 0, 0)])).toEqual(['a', 'b']);
  });
});

describe('nearestInDirection', () => {
  const grid = [box('a', 0, 0), box('b', 200, 0), box('c', 0, 200), box('d', 400, 30)];

  it('picks the closest node that way, preferring nodes in line', () => {
    expect(nearestInDirection(grid[0]!, grid, 'right')).toBe('b');
    expect(nearestInDirection(grid[1]!, grid, 'right')).toBe('d');
    expect(nearestInDirection(grid[0]!, grid, 'down')).toBe('c');
    expect(nearestInDirection(grid[1]!, grid, 'left')).toBe('a');
  });

  it('returns null at the edge of the diagram', () => {
    expect(nearestInDirection(grid[0]!, grid, 'up')).toBeNull();
    expect(nearestInDirection(grid[0]!, grid, 'left')).toBeNull();
  });

  it('weighs being off to the side more than distance', () => {
    const boxes = [box('o', 0, 0), box('diag', 150, 150), box('far', 400, 0)];
    expect(nearestInDirection(boxes[0]!, boxes, 'right')).toBe('far');
  });

  it('skips the group around the node and the nodes inside it', () => {
    const group = box('g', -40, -40, 600, 400);
    const boxes = [group, box('a', 0, 0), box('b', 200, 0)];
    expect(nearestInDirection(boxes[1]!, boxes, 'left')).toBeNull();
    expect(nearestInDirection(boxes[1]!, boxes, 'right')).toBe('b');
    expect(nearestInDirection(group, boxes, 'right')).toBeNull();
  });
});

describe('tabOrder', () => {
  const { diagram } = parseArchitecture(`architecture-beta
  service web(server)[Web]
  service api(server)[API]
  service db(database)[DB]
  db:L --> R:api
  web:R --> L:api
`);
  const boxes = [box('db', 400, 0), box('web', 0, 0), box('api', 200, 0)];

  it('lists nodes in reading order, then connections by where their ends come', () => {
    expect(tabOrder(diagram, boxes)).toEqual([
      { type: 'node', id: 'web' },
      { type: 'node', id: 'api' },
      { type: 'node', id: 'db' },
      { type: 'edge', index: 1 },
      { type: 'edge', index: 0 },
    ]);
  });

  it('steps through the order and stops past either end', () => {
    const order = tabOrder(diagram, boxes);
    expect(stepItem(order, null, 1)).toEqual({ type: 'node', id: 'web' });
    expect(stepItem(order, null, -1)).toEqual({ type: 'edge', index: 0 });
    expect(stepItem(order, { type: 'node', id: 'db' }, 1)).toEqual({ type: 'edge', index: 1 });
    expect(stepItem(order, { type: 'edge', index: 0 }, 1)).toBeNull();
    expect(stepItem(order, { type: 'node', id: 'web' }, -1)).toBeNull();
    expect(stepItem([], null, 1)).toBeNull();
  });
});
