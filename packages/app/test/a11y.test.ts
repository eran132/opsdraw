import { describe, expect, it } from 'vitest';
import { parseArchitecture } from '@opsdraw/core';
import i18n from 'i18next';
import en from '../src/i18n/en';
import { edgeName, nodeName, selectionMessage, type Translate } from '../src/a11y';

await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
const t: Translate = (key, options) => i18n.t(key, options ?? {});

const { diagram, errors } = parseArchitecture(`architecture-beta
  group vpc(cloud)[VPC]
  service web(server)[Web] in vpc
  service db(database)[Orders DB] in vpc
  junction j
  web:R --> L:db
  db:B -- T:j
  web:B -[calls]-> T:j
`);

describe('accessible names', () => {
  it('reads the fixture', () => expect(errors).toEqual([]));

  it('names a node with its kind, icon, group and connections', () => {
    expect(nodeName(diagram, 'db', t, (ref) => (ref === 'database' ? 'Database' : ref))).toBe(
      'Service Orders DB, Database, in VPC, 2 connections',
    );
    expect(nodeName(diagram, 'j', t)).toBe('Junction j, 2 connections');
  });

  it('counts what a group holds instead of connections', () => {
    expect(nodeName(diagram, 'vpc', t)).toBe('Group VPC, cloud, holds 2 nodes');
  });

  it('uses the singular for one', () => {
    const one = { ...diagram, edges: diagram.edges.slice(0, 1) };
    expect(nodeName(one, 'web', t)).toBe('Service Web, server, in VPC, 1 connection');
  });

  it('names a connection by its ends and reads its label', () => {
    expect(edgeName(diagram, 0, t)).toBe('Connection from Web to Orders DB');
    expect(edgeName(diagram, 2, t)).toBe('Connection from Web to j, label reads calls');
    expect(edgeName(diagram, 9, t)).toBe('');
  });

  it('announces selection changes', () => {
    expect(selectionMessage(diagram, { type: 'node', id: 'web' }, t)).toBe('Selected Web');
    expect(selectionMessage(diagram, { type: 'nodes', ids: ['web', 'db'] }, t)).toBe(
      '2 nodes selected',
    );
    expect(selectionMessage(diagram, { type: 'edge', index: 0 }, t)).toBe(
      'Selected Connection from Web to Orders DB',
    );
    expect(selectionMessage(diagram, null, t)).toBe('Selection cleared');
  });
});
