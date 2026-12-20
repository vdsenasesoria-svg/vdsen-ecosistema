import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nc = require('../assets/ux/vdsen-nutrition-checkin.js');

test('T1167/T1179 nutrition sanitizes GAP label and preserves exact original vs alternative quantities', () => {
  assert.equal(nc.sanitizeClientFacingNutritionTitle('REVERSE DIET ACTIVO — GAP 3'), 'REVERSE DIET ACTIVO');
  const parsed = nc.parseFoodAndAlternatives('200g Pechuga de pollo [SUST: 220g Pescado blanco | 180g Claras + 1 huevo]');
  assert.equal(parsed.original, '200g Pechuga de pollo');
  assert.deepEqual(parsed.alternatives, ['220g Pescado blanco', '180g Claras + 1 huevo']);
  const html = nc.renderFoodAlternativesHtml('200g Pechuga de pollo [SUST: 220g Pescado blanco]');
  assert.match(html, /Original:.*200g Pechuga de pollo/);
  assert.match(html, /Alternativas prescritas:.*220g Pescado blanco/);
});

test('T1182 check-in comparison distinguishes previous values from pending new entries without inventing defaults', () => {
  const rows = nc.buildCheckinComparison({ peso: 78.4, sueno: 7.5 }, { peso: 78.1 });
  assert.equal(rows[0].previous, '78.4 kg');
  assert.equal(rows[0].current, '78.1 kg');
  assert.equal(rows[1].current, 'Pendiente');
  assert.equal(rows[2].previous, 'Sin registro previo');
});

test('T1187 WhatsApp photo request distinguishes WhatsApp channel from web form without altering rules', () => {
  const msg = nc.ensureWhatsAppPhotoRequest('Hola, aquí está tu enlace de renovación.');
  assert.match(msg, /frente, perfil y espalda/i);
  assert.match(msg, /no sube fotos directamente/i);
});

test('T1189 PDF offline integration doc exists cleanly', () => {
  const doc = fs.readFileSync('docs/antigravity-t1166-t1200/PDF-OFFLINE-INTEGRATION.md', 'utf8');
  assert.match(doc, /_ensureClientJsPDF/);
});
