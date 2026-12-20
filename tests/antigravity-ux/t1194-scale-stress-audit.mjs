// T1194 Synthetic Scale & Stress Audit: 25 / 100 / 250 / 500 Clients & 12 / 24 / 52 Weeks History
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startUxServer } from './server.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

const require = createRequire(import.meta.url);
const priorities = require('../../assets/ux/vdsen-coach-priorities.js');
const wf = require('../../assets/ux/vdsen-workout-flow.js');

async function runStress() {
  const server = await startUxServer();
  const browser = await launchUxBrowser();
  const report = { clientScales: [], historyScales: [] };

  try {
    const ctx = await createUxContext(browser, { origin: server.origin, viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${server.origin}/vdsen-coach.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);

    for (const count of [25, 100, 250, 500]) {
      const clients = Array.from({ length: count }, (_, i) => ({
        id: `syn_c_${i}`,
        displayName: `Atleta Sintético Largo Número ${i} Apellido Compuesto`,
        hasPlan: i % 7 !== 0,
        renewalOverdue: i % 11 === 0,
        renewalDueSoon: i % 9 === 0,
        hasPendingReview: i % 5 === 0,
        hasSyncIssue: i % 23 === 0,
        pendingWrites: i % 23 === 0 ? 2 : 0,
        lastLogAtMs: Date.now() - ((i % 14) * 86400000),
      }));
      const t0 = performance.now();
      const queue = priorities.buildPriorityQueue(clients, Date.now());
      const html = priorities.renderPriorityQueueHtml(queue, 'all');
      const buildMs = Math.round((performance.now() - t0) * 100) / 100;

      const domStats = await page.evaluate((markup) => {
        const host = document.createElement('div');
        host.id = 'uxScaleStressHost';
        const s0 = performance.now();
        host.innerHTML = markup;
        document.body.appendChild(host);
        const nodes = host.querySelectorAll('.ux-prio-item').length;
        const paintMs = Math.round((performance.now() - s0) * 100) / 100;
        host.remove();
        const memMB = performance.memory ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 100) / 100 : null;
        return { nodes, paintMs, memMB };
      }, html);

      report.clientScales.push({ count, queueItems: queue.length, buildMs, ...domStats });
    }

    for (const weeks of [12, 24, 52]) {
      const history = [];
      for (let w = 1; w <= weeks; w++) {
        for (let d = 0; d < 4; d++) {
          history.push({
            nombre: 'Press Inclinado Barra Olímpica Agarre Neutro Controlado',
            unit: 'KG',
            equipmentType: 'barbell',
            unilateral: false,
            carga: 60 + (w % 15),
            reps: 8,
            rir: d % 3,
            dateLabel: `Sem ${w} Día ${d + 1}`,
          });
        }
      }
      const t0 = performance.now();
      const found = wf.findComparableExposure(
        { nombre: 'Press Inclinado Barra Olímpica Agarre Neutro Controlado', loadUnit: 'KG', equipmentType: 'barbell', unilateral: false },
        history
      );
      const lookupMs = Math.round((performance.now() - t0) * 100) / 100;
      report.historyScales.push({ weeks, records: history.length, comparable: found.comparable, lookupMs });
    }

    const outDir = process.env.VDSEN_UX_ARTIFACTS_DIR || path.join(process.cwd(), 'tests', 'antigravity-ux');
    fs.mkdirSync(path.join(outDir, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'reports', 't1194-scale-stress.json'), JSON.stringify(report, null, 2));
    console.log('T1194_SCALE_STRESS_PASS', JSON.stringify(report));
    await ctx.close();
  } finally {
    await browser.close();
    await server.close();
  }
}

runStress().catch((e) => { console.error(e); process.exit(1); });
