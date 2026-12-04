import threeTier from './three-tier-web-app.mmd?raw';
import kubernetes from './kubernetes-platform.mmd?raw';
import eventDriven from './event-driven.mmd?raw';
import dataPlatform from './data-platform.mmd?raw';
import homelab from './homelab.mmd?raw';
import hybrid from './hybrid-cloud.mmd?raw';

/**
 * Starter diagrams for File › New from template (UX-DECISIONS D10). Each is a laid-out, colored
 * `.mmd` file in this folder; its name and description are translated (`templates.<id>`), its
 * contents stay English. A test checks that every one passes `opsdraw validate --strict`.
 */
export const TEMPLATES = [
  { id: 'threeTier', file: 'three-tier-web-app.mmd', text: threeTier },
  { id: 'kubernetes', file: 'kubernetes-platform.mmd', text: kubernetes },
  { id: 'eventDriven', file: 'event-driven.mmd', text: eventDriven },
  { id: 'dataPlatform', file: 'data-platform.mmd', text: dataPlatform },
  { id: 'homelab', file: 'homelab.mmd', text: homelab },
  { id: 'hybrid', file: 'hybrid-cloud.mmd', text: hybrid },
] as const;

export type Template = (typeof TEMPLATES)[number];
export type TemplateId = Template['id'];
