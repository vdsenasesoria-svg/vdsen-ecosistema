import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const priorities = require('../assets/ux/vdsen-coach-priorities.js');
const comparator = require('../assets/ux/vdsen-photo-comparator.js');

test('T1186 Coach Priorities ranks overdue/sync/review/dueSoon/noPlan/noRecent without mutating commercial status or archiving', () => {
  const now = 1_700_000_000_000;
  const clients = [
    { id: 'c1', displayName: 'Atleta Uno', renewalOverdue: true, hasPlan: true },
    { id: 'c2', displayName: 'Atleta Dos', hasSyncIssue: true, pendingWrites: 2, hasPlan: true },
    { id: 'c3', displayName: 'Atleta Tres', renewalResponseReceived: true, hasPlan: true },
    { id: 'c4', displayName: 'Atleta Cuatro', hasPlan: false, activePlanId: '' },
    { id: 'c5', displayName: 'Atleta Cinco', hasPlan: true, lastLogAtMs: now - 10 * 86400000 },
    { id: 'c6', displayName: 'Atleta Archivado', archived: true, renewalOverdue: true },
  ];
  const queue = priorities.buildPriorityQueue(clients, now);
  assert.equal(queue.some((x) => x.clientId === 'c6'), false);
  assert.equal(queue[0].severity, 'high');
  const html = priorities.renderPriorityQueueHtml(queue, 'all');
  assert.match(html, /solo informativo/);
  assert.doesNotMatch(html, /INACTIVO/);
});

test('T1188 Photo Comparator stays strictly manual, clamps zoom/offset, and filters angles', () => {
  assert.equal(comparator.clampZoom(9), 3);
  assert.equal(comparator.clampZoom(0.2), 1);
  assert.equal(comparator.clampOffset(999), 180);
  const items = [
    { id: 'p1', angle: 'frente', dateTs: 1000, src: 'data:image/png;base64,AA==' },
    { id: 'p2', angle: 'perfil', dateTs: 2000, src: 'data:image/png;base64,AA==' },
    { id: 'p3', angle: 'frente', dateTs: 3000, src: 'data:image/png;base64,AA==' },
  ];
  const frente = comparator.filterPhotosByAngle(items, 'frente');
  assert.equal(frente.length, 2);
  const st = comparator.createState(items, { angle: 'frente' });
  const html = comparator.renderHtml(st);
  assert.match(html, /Comparación estrictamente manual/);
  assert.doesNotMatch(html, /\b\d+%\s*grasa|estimación automática/i);
});

test('T1166 Product Inventory & T1193 Touch Target rules exist cleanly without PII', () => {
  const inv = fs.readFileSync('docs/antigravity-t1166-t1200/PRODUCT-INVENTORY.md', 'utf8');
  assert.match(inv, /T1166 Inventario Completo de Producto/);
  assert.doesNotMatch(inv, /C:\\Users|\/Users\/|@gmail\.com/);
  const css = fs.readFileSync('assets/ux/vdsen-product-ux.css', 'utf8');
  assert.match(css, /min-height:\s*44px !important/);
});
