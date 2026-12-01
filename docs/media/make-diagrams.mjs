// Writes the README diagrams as SVG cards, one light and one dark file each, in one shared style:
//   positioning-{light,dark}.svg  where FastQA sits (conceptual, not measured)
//   qa-loop-{light,dark}.svg      the QA feedback loop
//   lanes-{light,dark}.svg        parallel QA agents through one server
// Green marks FastQA, blue an agent, grey everything else. Run: node docs/media/make-diagrams.mjs
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif`;
const MONO = `ui-monospace, SFMono-Regular, 'Cascadia Mono', Menlo, Consolas, monospace`;

const themes = {
  light: {
    card: '#f8fafc', border: '#e2e8f0', node: '#ffffff', nodeBorder: '#cbd5e1', zone: '#059669', zoneFill: 0.07, zoneBorder: 0.45,
    grid: '#e2e8f0', axis: '#94a3b8', arrow: '#94a3b8', ink: '#0f172a', label: '#334155', muted: '#64748b',
    fastqa: '#059669', agent: '#2563eb', other: '#64748b',
  },
  dark: {
    card: '#161b22', border: '#30363d', node: '#1f2630', nodeBorder: '#3d4550', zone: '#0fa572', zoneFill: 0.09, zoneBorder: 0.5,
    grid: '#262c36', axis: '#484f58', arrow: '#6e7681', ink: '#f0f6fc', label: '#c9d1d9', muted: '#8b949e',
    fastqa: '#0fa572', agent: '#3b82f6', other: '#6e7681',
  },
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The card every diagram sits on, with its title and description for screen readers. */
const card = (t, w, h, title, desc, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-labelledby="title desc" font-family="${FONT}">
  <title id="title">${esc(title)}</title>
  <desc id="desc">${esc(desc)}</desc>
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0 L10 5 L0 10 z" fill="${t.arrow}"/>
    </marker>
  </defs>
  <rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${t.card}" stroke="${t.border}" stroke-width="2"/>
${body}
</svg>
`;

/** A box with a colored dot, a title and a muted subtitle. `role` picks the dot color. */
function node(t, { x, y, w, h, title, sub, role, mono = false, prefix = '' }) {
  const cy = y + h / 2;
  const titleY = sub ? cy - 9 : cy;
  const name = mono
    ? `<tspan fill="${t.muted}" font-weight="500">${esc(prefix)}</tspan><tspan font-family="${MONO}">${esc(title)}</tspan>`
    : esc(title);
  return `  <g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${t.node}" stroke="${t.nodeBorder}" stroke-width="1.5"/>
    <circle cx="${x + 20}" cy="${titleY}" r="6" fill="${t[role]}"/>
    <text x="${x + 34}" y="${titleY}" dy="0.35em" font-size="16" font-weight="600" fill="${t.ink}">${name}</text>
    ${sub ? `<text x="${x + 34}" y="${cy + 13}" dy="0.35em" font-size="13" fill="${t.muted}">${esc(sub)}</text>` : ''}
  </g>`;
}

/** The FastQA box: a green tint like the target quadrant of the positioning chart, with a label. */
const zone = (t, { x, y, w, h, title, sub }) => `  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${t.zone}" fill-opacity="${t.zoneFill}" stroke="${t.zone}" stroke-opacity="${t.zoneBorder}" stroke-width="1.5"/>
  <circle cx="${x + 20}" cy="${y + 22}" r="5" fill="${t.fastqa}"/>
  <text x="${x + 32}" y="${y + 22}" dy="0.35em" font-size="14" font-weight="700" fill="${t.ink}">${esc(title)}<tspan dx="10" font-weight="400" fill="${t.muted}">${esc(sub)}</tspan></text>`;

const line = (t, d, { dashed = false } = {}) =>
  `  <path d="${d}" fill="none" stroke="${t.arrow}" stroke-width="2"${dashed ? ' stroke-dasharray="6 5"' : ''} marker-end="url(#arrow)"/>`;

/** An edge label; `plate` puts it on a card-colored plate, so it reads over a line. */
function tag(t, x, y, text, anchor = 'middle', plate = false) {
  const w = text.length * 7.1 + 12;
  const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  const tx = anchor === 'middle' ? x : anchor === 'end' ? x - 6 : x + 6;
  return `${plate ? `  <rect x="${x0.toFixed(1)}" y="${y - 11}" width="${w.toFixed(1)}" height="22" rx="6" fill="${t.card}"/>
` : ''}  <text x="${tx}" y="${y}" dy="0.35em" text-anchor="${anchor}" font-size="13" fill="${t.muted}">${esc(text)}</text>`;
}

// ---------------------------------------------------------------- positioning
// Positions from the owner's draft chart. x: integration with external AI agents, y: QA specialization, both 0..1.
// FastQA was moved in from the corner: about as QA-specialized as a full testing platform (TestSprite), not more.
const products = [
  { name: 'FastQA', x: 0.86, y: 0.87, role: 'self', side: 'left' },
  { name: 'TestSprite', x: 0.379, y: 0.883, role: 'other', side: 'left' },
  { name: 'Argus', x: 0.773, y: 0.796, role: 'peer', side: 'left' },
  { name: 'Hercules', x: 0.206, y: 0.708, role: 'other', side: 'right' },
  { name: 'Reticle', x: 0.865, y: 0.671, role: 'peer', side: 'left' },
  { name: 'DevTools MCP', x: 0.906, y: 0.411, role: 'other', side: 'left' },
  { name: 'Playwright MCP', x: 0.919, y: 0.234, role: 'other', side: 'left' },
  { name: 'Stagehand', x: 0.513, y: 0.136, role: 'other', side: 'left' },
  { name: 'Browser Use', x: 0.262, y: 0.078, role: 'other', side: 'left' },
];

function positioning(t) {
  const W = 800, H = 680, X0 = 120, X1 = 760, Y0 = 44, Y1 = 564;
  const px = (x) => X0 + x * (X1 - X0);
  const py = (y) => Y1 - y * (Y1 - Y0);
  const color = { self: t.fastqa, peer: t.agent, other: t.other };
  const grid = [];
  for (let i = 1; i < 4; i++) {
    grid.push(`<line x1="${px(i / 4)}" y1="${Y0}" x2="${px(i / 4)}" y2="${Y1}"/>`);
    grid.push(`<line x1="${X0}" y1="${py(i / 4)}" x2="${X1}" y2="${py(i / 4)}"/>`);
  }
  const marks = products.map((p) => {
    const cx = px(p.x).toFixed(1), cy = py(p.y).toFixed(1);
    const self = p.role === 'self';
    const r = self ? 10 : 7;
    const gap = r + (self ? 14 : 10);
    const tx = (p.side === 'left' ? px(p.x) - gap : px(p.x) + gap).toFixed(1);
    const anchor = p.side === 'left' ? 'end' : 'start';
    const halo = self ? `<circle cx="${cx}" cy="${cy}" r="21" fill="${t.fastqa}" opacity="0.18"/>` : '';
    const label = self
      ? `<text x="${tx}" y="${cy}" dy="0.35em" text-anchor="${anchor}" font-size="22" font-weight="700" fill="${t.ink}">${p.name}</text>`
      : `<text x="${tx}" y="${cy}" dy="0.35em" text-anchor="${anchor}" font-size="16" font-weight="600" fill="${t.label}">${p.name}</text>`;
    return `  <g>${halo}<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color[p.role]}" stroke="${t.card}" stroke-width="2"/>${label}</g>`;
  });
  const body = `  <rect x="${px(0.5)}" y="${Y0}" width="${X1 - px(0.5)}" height="${py(0.5) - Y0}" fill="${t.zone}" fill-opacity="${t.zoneFill}"/>
  <g stroke="${t.grid}" stroke-width="1">
    ${grid.join('\n    ')}
  </g>
  <rect x="${X0}" y="${Y0}" width="${X1 - X0}" height="${Y1 - Y0}" fill="none" stroke="${t.grid}" stroke-width="1"/>
  <path d="M${X0} ${Y0} V${Y1} H${X1}" fill="none" stroke="${t.axis}" stroke-width="2"/>
  <g font-size="14" fill="${t.muted}">
    <text x="${X0}" y="${Y1 + 26}" text-anchor="start">Low</text>
    <text x="${X1}" y="${Y1 + 26}" text-anchor="end">High</text>
    <text x="${X0 - 14}" y="${Y1}" text-anchor="end" dy="0.35em">Low</text>
    <text x="${X0 - 14}" y="${Y0}" text-anchor="end" dy="0.35em">High</text>
  </g>
  <text x="${(X0 + X1) / 2}" y="${Y1 + 56}" text-anchor="middle" font-size="18" font-weight="600" fill="${t.ink}">Integration with external AI agents →</text>
  <text transform="translate(${X0 - 64} ${(Y0 + Y1) / 2}) rotate(-90)" text-anchor="middle" font-size="18" font-weight="600" fill="${t.ink}">QA specialization →</text>
${marks.join('\n')}
  <text x="${W / 2}" y="${H - 22}" text-anchor="middle" font-size="13" fill="${t.muted}">Conceptual positioning based on product architecture and intended use, not measured performance or market share.</text>`;
  return card(t, W, H, 'Where FastQA sits: QA specialization vs integration with external AI agents',
    'Conceptual positioning chart. High QA specialization and high integration with external AI agents: FastQA, Argus, Reticle. High QA specialization, lower integration: TestSprite, Hercules. High integration, lower QA specialization: Chrome DevTools MCP, Playwright MCP. Lower on both: Stagehand, Browser Use. Based on product architecture and intended use, not measured performance or market share.',
    body);
}

// ---------------------------------------------------------------- QA feedback loop
function qaLoop(t) {
  const W = 1040, H = 372;
  const nodeY = 92, nodeH = 70, mid = nodeY + nodeH / 2;
  const stage = (x, title, sub) => ({ x, y: nodeY, w: 152, h: nodeH, title, sub, role: 'fastqa' });
  const execute = stage(286, 'Execute', 'batched steps');
  const observe = stage(471, 'Observe', 'as steps run');
  const correlate = stage(656, 'Correlate', '+ QA rules');
  const verdict = stage(841, 'Verdict', 'leads · next check');
  const agent = { x: 28, y: nodeY, w: 150, h: nodeH, title: 'Your agent', sub: 'intent + assertions', role: 'agent' };
  const app = { x: 316, y: 256, w: 262, h: 60, title: 'Your app', sub: 'in a real browser', role: 'other' };
  const exX = execute.x + 60, obX = observe.x + 77, vX = verdict.x + verdict.w / 2, aX = agent.x + agent.w / 2;
  const bottom = 344;
  const body = [
    zone(t, { x: 268, y: 40, w: 744, h: 160, title: 'FastQA MCP', sub: 'deterministic rules · no model inside' }),
    line(t, `M${agent.x + agent.w} ${mid} H${execute.x - 2}`),
    tag(t, (agent.x + agent.w + 268) / 2, mid - 16, 'one act call'),
    line(t, `M${execute.x + execute.w} ${mid} H${observe.x - 2}`),
    line(t, `M${observe.x + observe.w} ${mid} H${correlate.x - 2}`),
    line(t, `M${correlate.x + correlate.w} ${mid} H${verdict.x - 2}`),
    line(t, `M${exX} ${nodeY + nodeH} V${app.y - 2}`),
    tag(t, exX - 10, 228, 'drives', 'end'),
    line(t, `M${obX} ${app.y} V${nodeY + nodeH + 2}`),
    tag(t, obX + 10, 228, 'network · console · page', 'start'),
    line(t, `M${vX} ${nodeY + nodeH} V${bottom} H${aX} V${nodeY + nodeH + 2}`, { dashed: true }),
    tag(t, (vX + app.x + app.w) / 2 + 40, bottom, 'same tool result', 'middle', true),
    node(t, agent), node(t, execute), node(t, observe), node(t, correlate), node(t, verdict), node(t, app),
  ].join('\n');
  return card(t, W, H, 'The QA feedback loop',
    'Your agent sends intent and assertions in one act call. Inside FastQA MCP, which uses deterministic rules and no model: Execute runs the batched steps and drives your app in a real browser; Observe records network, console and page signals as the steps run; Correlate ties them to actions and applies the QA rules; Verdict returns leads and a next check. The verdict reaches the agent in the same tool result.',
    body);
}

// ---------------------------------------------------------------- parallel lanes
function lanes(t) {
  const W = 1000, H = 384, mid = 202;
  const parent = { x: 28, y: mid - 38, w: 168, h: 76, title: 'Parent agent', sub: 'splits the test plan', role: 'agent' };
  const verdict = { x: 800, y: mid - 38, w: 172, h: 76, title: 'One verdict', sub: 'by lane and session id', role: 'agent' };
  const names = ['invoice-create', 'invoice-validation', 'invoice-viewer'];
  const rows = names.map((n, i) => ({ x: 392, y: 84 + i * 88, w: 304, h: 60, title: n, prefix: 'lane ', mono: true, sub: 'own context · refs · evidence', role: 'fastqa' }));
  const trunkIn = 232, trunkOut = 752;
  const body = [
    zone(t, { x: 368, y: 40, w: 352, h: 304, title: 'One FastQA server', sub: 'lanes run side by side' }),
    ...rows.map((r) => line(t, `M${parent.x + parent.w} ${mid} H${trunkIn} V${r.y + r.h / 2} H${r.x - 2}`)),
    ...rows.map((r, i) => tag(t, (trunkIn + 368) / 2, r.y + r.h / 2 - 17, `subagent ${'ABC'[i]}`)),
    ...rows.map((r) => line(t, `M${r.x + r.w} ${r.y + r.h / 2} H${trunkOut} V${mid} H${verdict.x - 2}`)),
    node(t, parent), ...rows.map((r) => node(t, r)), node(t, verdict),
  ].join('\n');
  return card(t, W, H, 'Parallel QA agents through one FastQA server',
    'A parent agent splits the test plan. Subagent A uses lane invoice-create, subagent B lane invoice-validation and subagent C lane invoice-viewer, all in one FastQA server where the lanes run side by side, each with its own context, refs and evidence. Their reports come together in one verdict, by lane and session id.',
    body);
}

for (const [mode, t] of Object.entries(themes)) {
  writeFileSync(path.join(here, `positioning-${mode}.svg`), positioning(t));
  writeFileSync(path.join(here, `qa-loop-${mode}.svg`), qaLoop(t));
  writeFileSync(path.join(here, `lanes-${mode}.svg`), lanes(t));
}
console.log('wrote positioning, qa-loop and lanes (light and dark)');
