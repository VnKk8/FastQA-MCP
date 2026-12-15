/**
 * The run view: an MCP App (extension io.modelcontextprotocol/ui) that a host which shows MCP Apps (Claude Desktop,
 * claude.ai, OpenCode 2) renders next to an act call. `act` names it in its _meta (ui.resourceUri); hosts without the
 * extension ignore that, and the model reads the act's text as before. The view shows what a person reads (ui-view.ts):
 * the steps as sentences, what changed on the page, the leads and the QA line; for a script run it follows the run's
 * journal through the host (evidence {view: "run"}) and offers Resume and Cancel when the run is paused, and the
 * question with its answers when the script asks the person (qa.ask). What the person does there is told to the model
 * (ui/update-model-context), so the agent does not act on a run that has moved on. The agent's own text (refs, the page
 * outline) is never in the view: the host shows it with the tool call.
 *
 * Its look is FastQA's (the website: ink and paper, one green, one red for a failure, its painted strokes), on the
 * host's own colours where the host gives them (light or dark), within the hosts' guidelines for apps in a chat: no
 * inner scrolling, no dropdowns, three sizes of text, two weights, AA contrast, from 320 px wide.
 *
 * Safe by construction: one self-contained page, no network (an empty CSP: the host refuses every request), no nested
 * frames, no permissions. Page text is set as text (textContent), never parsed as HTML. Its only way out is the host,
 * which proxies tool calls to this server: the same act and evidence calls the agent can make.
 */
import type { ServerExtension } from '@modelcontextprotocol/server';
import { SWIPE_PATH, RULE_PATH } from './brush.js';

export const UI_ID = 'io.modelcontextprotocol/ui';
export const UI_MIME = 'text/html;profile=mcp-app';
export const RUN_VIEW = 'ui://fastqa/run.html';
/** Key of the view's data in an act result's _meta: given only to a client that shows MCP Apps. */
export const VIEW_KEY = 'io.github.vnkk8.fastqa/run';
/** The resource's UI metadata: no network, no frames, no permissions; a border around it. */
export const VIEW_META = { ui: { csp: {}, prefersBorder: true } };

type Caps = { extensions?: Record<string, { mimeTypes?: string[] } | undefined> } | undefined;
/** Whether the client that sent a request shows MCP Apps: the 2026-07-28 envelope, else what it said at initialize. */
export function showsApps(envelope: Record<string, unknown> | undefined, initCaps: Caps): boolean {
  // what a client declared at initialize holds for its session; a call's own capabilities can add to it, not take it
  // away (Claude Desktop declares the extension at initialize and sends each call with capabilities that name only tasks)
  const shows = (caps: Caps) => { const ui = caps?.extensions?.[UI_ID]; return !!ui && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(UI_MIME); };
  return shows(envelope?.['io.modelcontextprotocol/clientCapabilities'] as Caps) || shows(initCaps);
}

/** The server side of the extension: declared in the server's capabilities. */
export const uiExtension = (): ServerExtension => ({ id: UI_ID, setup(ctx) { ctx.capability({}); } });

export function runViewHtml(version: string): string {
  return PAGE.replace('__VERSION__', JSON.stringify(version)).replace('__SWIPE__', SWIPE_PATH).replace('__RULE__', RULE_PATH);
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FastQA run</title>
<style>
  :root {
    color-scheme: dark;
    --bg: var(--color-background-primary, #0d0d0d); --ink: var(--color-text-primary, #ffffff); --muted: var(--color-text-secondary, #a6a6a6);
    --rule: var(--color-border-primary, #333333); --sunk: var(--color-background-secondary, #171717);
    --paint: #19a88f; --bug: #ff5d5d; --on-paint: #000000; --ok-text: #19a88f; --bug-text: #ff5d5d;
    --mono: var(--font-mono, ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace);
    --sans: var(--font-sans, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
    --ease: cubic-bezier(.2, .8, .2, 1);
  }
  :root[data-theme="light"] { color-scheme: light; --bg: var(--color-background-primary, #ffffff); --ink: var(--color-text-primary, #0d0d0d);
    --muted: var(--color-text-secondary, #5c5c5c); --rule: var(--color-border-primary, #dcdcdc); --sunk: var(--color-background-secondary, #f3f3f3);
    --ok-text: #00796b; --bug-text: #c62828; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { margin: 0; background: var(--bg); color: var(--ink); font: 400 13px/1.5 var(--sans); -webkit-font-smoothing: antialiased; }
  main { padding: 12px 14px 14px; }
  /* a clean result is one line: the stamp, the headline, the QA line in short, and Details */
  main.compact { padding: 9px 12px; }
  main.compact .meta, main.compact #body { display: none; }
  main.compact .status { margin: 0; flex-wrap: nowrap; gap: 12px; }
  main.compact h1 { font-size: 13px; flex: 0 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  main.compact .stamp { font-size: 10px; padding: 5px 7px 4px; }
  .sum { margin-left: auto; min-width: 0; font: 400 11px/1.4 var(--mono); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .toggle { flex: none; margin-left: auto; padding: 4px 2px; border: 0; font: 600 11px/1 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
  .sum + .toggle { margin-left: 0; }
  .toggle:hover:not(:disabled) { color: var(--ink); border: 0; }
  .meta { display: flex; justify-content: space-between; gap: 12px; font: 600 11px/1.4 var(--mono); color: var(--muted); letter-spacing: .02em; }
  .status { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin: 10px 0 0; }
  .stamp { position: relative; isolation: isolate; font: 600 11px/1 var(--mono); letter-spacing: .1em; padding: 7px 9px 6px; }
  .stamp svg { position: absolute; left: -7px; top: -5px; width: calc(100% + 16px); height: calc(100% + 10px); z-index: -1; overflow: visible; }
  .stamp.ok, .stamp.bad { color: var(--on-paint); }
  .stamp.ok path { fill: var(--paint); } .stamp.bad path { fill: var(--bug); }
  .stamp.plain { padding: 5px 1px 4px; box-shadow: inset 0 -2px 0 var(--ink); } .stamp.plain svg { display: none; }
  h1 { font: 600 14px/1.35 var(--sans); margin: 0; flex: 1 1 200px; overflow-wrap: anywhere; }
  .where { color: var(--muted); margin: 6px 0 0; overflow-wrap: anywhere; }
  svg.rule { display: block; width: 100%; height: 8px; margin: 14px 0 4px; overflow: visible; }
  svg.rule path { fill: var(--ink); }
  h2 { font: 600 11px/1.4 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 14px 0 6px; }
  ol, ul { list-style: none; margin: 0; padding: 0; }
  .timeline { position: relative; }
  .timeline::before { content: ""; position: absolute; left: 7px; top: 10px; bottom: 10px; width: 1px; background: var(--rule); }
  .timeline li { position: relative; display: grid; grid-template-columns: 15px 1fr auto; column-gap: 10px; padding: 4px 0; }
  .mark { position: relative; z-index: 1; width: 15px; height: 16px; display: grid; place-items: center; font: 600 13px/1 var(--sans); background: var(--bg); }
  .mark.ok { color: var(--ok-text); } .mark.bad { color: var(--bug-text); }
  .mark.dot::after { content: ""; width: 5px; height: 5px; background: var(--muted); }
  .what { overflow-wrap: anywhere; }
  .took { font: 400 11px/1.9 var(--mono); color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .why { grid-column: 2 / 4; margin-top: 5px; padding: 6px 10px; border-left: 2px solid var(--bug-text); background: var(--sunk); overflow-wrap: anywhere; }
  .more { grid-column: 2 / 4; color: var(--muted); overflow-wrap: anywhere; }
  .v { font-family: var(--mono); padding: 0 4px; border-radius: 3px; background: var(--sunk); overflow-wrap: anywhere; }
  .diff li { display: grid; grid-template-columns: 76px 1fr; column-gap: 10px; padding: 3px 0; }
  .role { font: 400 11px/1.9 var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .change { overflow-wrap: anywhere; } del { color: var(--muted); text-decoration-thickness: 1px; } .to { color: var(--muted); padding: 0 6px; }
  .sign { font-family: var(--mono); color: var(--muted); padding-right: 6px; } .sign.add { color: var(--ok-text); }
  .leads li { display: grid; grid-template-columns: 15px 1fr; column-gap: 10px; padding: 3px 0; overflow-wrap: anywhere; }
  .leads li::before { content: "?"; font: 600 13px/1.5 var(--mono); color: var(--ok-text); text-align: center; }
  .plain li { padding: 2px 0; color: var(--muted); overflow-wrap: anywhere; }
  .value { font: 400 13px/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .ask { margin-top: 12px; padding: 12px; border: 1px solid var(--rule); border-left: 2px solid var(--paint); }
  .ask p { margin: 0 0 10px; font-weight: 600; overflow-wrap: anywhere; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; }
  input[type="text"] { flex: 1 1 180px; min-width: 0; font: 400 13px/1.4 var(--sans); padding: 7px 9px; border: 1px solid var(--rule); border-radius: 4px; background: var(--bg); color: var(--ink); }
  button { position: relative; isolation: isolate; font: 600 13px/1 var(--sans); padding: 8px 13px; border-radius: 4px; border: 1px solid var(--rule); background: transparent; color: var(--ink); cursor: pointer; }
  /* no colour at rest: the main action has an ink border; the brush paints the colour on hover */
  button.go { border-color: var(--ink); }
  /* on hover a button is painted with the stamp's brush stroke: green for the main action, red for a bug, ink for the others */
  .paint { position: absolute; left: -6px; top: -4px; width: calc(100% + 12px); height: calc(100% + 8px); z-index: -1; overflow: visible; pointer-events: none; clip-path: inset(0 100% 0 0); }
  .paint path { fill: var(--ink); } button.go .paint path { fill: var(--paint); }
  button:hover:not(:disabled), button:focus-visible { border-color: transparent; background: transparent; color: var(--bg); }
  button.go:hover:not(:disabled), button.go:focus-visible { color: var(--on-paint); }
  button:hover:not(:disabled) .paint, button:focus-visible .paint { clip-path: inset(0 0 0 0); }
  button.bug .paint path { fill: var(--bug); } button.bug:hover:not(:disabled), button.bug:focus-visible { color: var(--on-paint); }
  /* Details and Less, and the text actions (Run again, Check this): the painted rule under the word */
  .toggle .paint, .link .paint { left: 0; top: auto; bottom: -4px; width: 100%; height: 5px; } .toggle .paint path, .link .paint path { fill: var(--paint); }
  .link { padding: 0 1px; border: 0; border-radius: 0; background: none; font: 600 11px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--ink); box-shadow: inset 0 -1px 0 var(--rule); }
  .link:hover:not(:disabled), .link:focus-visible { color: var(--ink); background: none; box-shadow: none; }
  /* a failed check: how often it failed, the page at the failure, the person's verdict */
  .again { grid-column: 2 / 4; display: flex; flex-wrap: wrap; gap: 12px; align-items: baseline; margin-top: 7px; font: 400 11px/1.6 var(--mono); color: var(--muted); }
  figure.shot { grid-column: 2 / 4; margin: 10px 0 0; } figure.shot img { display: block; width: 100%; border: 1px solid var(--rule); }
  figure.shot figcaption { margin-top: 5px; font: 400 11px/1.4 var(--mono); color: var(--muted); }
  .judge { grid-column: 2 / 4; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 14px; } .judge > span { font-weight: 600; margin-right: 2px; }
  .judge .row { flex-basis: 100%; }
  .marked { grid-column: 2 / 4; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 12px; color: var(--muted); }
  .mini { font-size: 10px; padding: 5px 7px 4px; } .mini svg { left: -5px; top: -4px; width: calc(100% + 10px); height: calc(100% + 8px); }
  .what.open { color: var(--muted); }
  .sent { margin-left: 8px; font: 400 11px/1.6 var(--mono); color: var(--muted); }
  /* the summary and the reports */
  .rows li { display: grid; grid-template-columns: 44px 1fr auto; column-gap: 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--rule); } .rows li:first-child { border-top: 0; }
  .fid { font: 600 11px/1.9 var(--mono); color: var(--muted); } .n { font: 400 11px/1.6 var(--mono); color: var(--muted); white-space: nowrap; } .quick { display: flex; gap: 14px; }
  .rep dl { display: grid; grid-template-columns: 120px 1fr; gap: 6px 14px; margin: 4px 0 0; } .rep dt { font: 600 11px/1.9 var(--mono); letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  .rep dd { margin: 0; overflow-wrap: anywhere; } .rep ol { list-style: decimal; padding-left: 20px; } .rep ol li { padding: 1px 0; }
  .saved { margin-top: 10px; font: 400 11px/1.6 var(--mono); color: var(--muted); overflow-wrap: anywhere; }
  textarea.copy { width: 100%; min-height: 140px; margin-top: 10px; font: 400 11px/1.5 var(--mono); background: var(--sunk); color: var(--ink); border: 1px solid var(--rule); padding: 8px; }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--paint); outline-offset: 2px; }
  button:disabled { opacity: .45; cursor: default; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .note { color: var(--muted); margin-top: 6px; }
  .facts { margin-top: 14px; font: 400 11px/1.6 var(--mono); color: var(--muted); overflow-wrap: anywhere; } .facts b { color: var(--ink); font-weight: 600; }
  @media (prefers-reduced-motion: no-preference) {
    .stamp.ok svg, .stamp.bad svg { animation: paint .55s var(--ease) both; }
    .paint { transition: clip-path .3s var(--ease); }
    @keyframes paint { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
  }
  @media (max-width: 380px) { main { padding: 12px; } .diff li { grid-template-columns: 1fr; } .sum { display: none; } .rep dl { grid-template-columns: 1fr; } .rows li { grid-template-columns: 40px 1fr; } .rows .n, .rows .quick { grid-column: 2; } }
</style>
</head>
<body>
<main>
  <div class="meta"><span id="who">FastQA</span><span id="lane"></span></div>
  <div class="status">
    <span id="stamp" class="stamp plain"><svg viewBox="0 0 300 60" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="__SWIPE__"/></svg><span id="word">FASTQA</span></span>
    <h1 id="title">Waiting for the result</h1>
    <span id="sum" class="sum" hidden></span>
    <button id="toggle" class="toggle" type="button" aria-expanded="true" aria-controls="body" hidden><span id="toggleword">Less</span></button>
  </div>
  <div id="body">
  <p id="where" class="where" hidden></p>
  <svg class="rule" viewBox="0 0 1200 24" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="__RULE__"/></svg>
  <div id="stepsbox" hidden><h2>Steps</h2><ol id="steps" class="timeline"></ol></div>
  <div id="askbox" class="ask" hidden>
    <p id="question"></p>
    <div class="row" id="choices"></div>
    <div class="row" id="free" hidden><input id="answer" type="text" maxlength="2000" aria-label="Your answer"><button id="send" class="go" type="button">Answer</button></div>
  </div>
  <div id="runbox" hidden>
    <h2 id="runhead">Script run</h2>
    <ol id="journal" class="timeline"></ol>
    <div class="actions" id="actions" hidden><button id="resume" class="go" type="button">Resume</button><button id="cancel" type="button">Cancel</button></div>
    <div class="note" id="note"></div>
  </div>
  <div id="changesbox" hidden><h2>On the page</h2><ul id="changes" class="diff"></ul></div>
  <div id="scopebox" hidden><h2 id="scopehead">Scope</h2><ol id="scope" class="timeline"></ol></div>
  <div id="leadsbox" hidden><h2>Worth checking</h2><ul id="leads" class="leads"></ul></div>
  <div id="notesbox" hidden><h2>Also seen</h2><ul id="notes" class="plain"></ul></div>
  <div id="valuebox" hidden><h2 id="valuehead">Checkpoint data</h2><div id="value" class="value"></div></div>
  <div id="board" hidden></div>
  <div id="facts" class="facts" hidden></div>
  </div>
</main>
<script>
(function () {
  "use strict";
  var VERSION = __VERSION__;
  var KEY = "io.github.vnkk8.fastqa/run";
  var TERMINAL = { completed: 1, failed: 1, cancelled: 1, expired: 1 };
  var WORD = { passed: ["PASSED", "ok"], failed: ["FAILED", "bad"], paused: ["PAUSED", "plain"], cancelled: ["CANCELLED", "plain"], done: ["DONE", "plain"] };
  var nextId = 1, pending = {}, host = {}, args = {}, run = null, cursor = 0, lastSeq = 0, timer = null, polls = 0, polling = false;
  // compact: a clean result is one line; touched: the person opened it or acted in it, so it never folds away by itself
  var quiet = false, touched = false;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  /** the brush stroke a button is painted with on hover: the stamp's (or, for Details, the rule's), read from the page */
  function brush(b, from) {
    var src = document.querySelector(from || "#stamp svg"), s = src.cloneNode(true);
    s.setAttribute("class", "paint");
    b.appendChild(s);
    return b;
  }
  ["resume", "cancel", "send"].forEach(function (id) { brush($(id)); });
  brush($("toggle"), "svg.rule");
  /** a sentence with its quoted values set apart ("Clicked "Save" (button)"): text nodes only, never HTML */
  function sentence(parent, text) {
    var re = /"((?:[^"\\\\]|\\\\.)*)"/g, at = 0, m;
    text = String(text);
    while ((m = re.exec(text))) {
      if (m.index > at) parent.appendChild(document.createTextNode(text.slice(at, m.index)));
      var v; try { v = JSON.parse('"' + m[1] + '"'); } catch (e) { v = m[1]; }
      parent.appendChild(el("span", "v", v));
      at = m.index + m[0].length;
    }
    if (at < text.length) parent.appendChild(document.createTextNode(text.slice(at)));
    return parent;
  }

  function send(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params || {} }, "*");
    });
  }
  function notify(method, params) { window.parent.postMessage({ jsonrpc: "2.0", method: method, params: params || {} }, "*"); }
  function reply(id, result) { window.parent.postMessage({ jsonrpc: "2.0", id: id, result: result || {} }, "*"); }

  window.addEventListener("message", function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && !m.method) {
      var p = pending[m.id]; delete pending[m.id];
      if (p) { if (m.error) p.reject(new Error(m.error.message || "error")); else p.resolve(m.result); }
      return;
    }
    if (m.method === "ui/notifications/tool-input") args = (m.params && m.params.arguments) || {};
    else if (m.method === "ui/notifications/tool-result") { touched = false; show(m.params || {}); }
    else if (m.method === "ui/notifications/tool-cancelled") title("cancelled", "The call was cancelled");
    else if (m.method === "ui/notifications/host-context-changed") context(m.params || {});
    else if (m.method === "ui/resource-teardown") { stop(); reply(m.id, {}); }
    else if (m.method === "ping") reply(m.id, {});
    else if (m.id !== undefined) window.parent.postMessage({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } }, "*");
  });

  function context(c) {
    if (c.theme) document.documentElement.setAttribute("data-theme", c.theme === "light" ? "light" : "dark");
    var vars = c.styles && c.styles.variables;
    if (vars) for (var k in vars) if (/^--[a-z0-9-]+$/i.test(k) && typeof vars[k] === "string") document.documentElement.style.setProperty(k, vars[k]);
  }
  function title(status, text) {
    var w = WORD[status] || WORD.done;
    $("word").textContent = w[0]; $("stamp").className = "stamp " + w[1];
    $("title").textContent = text;
  }
  function textOf(r) { return ((r && r.content) || []).filter(function (c) { return c && c.type === "text"; }).map(function (c) { return c.text; }).join("\\n"); }
  function mark(ok) { return el("span", ok === true ? "mark ok" : ok === false ? "mark bad" : "mark dot", ok === true ? "\\u2713" : ok === false ? "\\u2717" : ""); }
  function list(box, id, items, draw) { var ul = $(id); ul.textContent = ""; (items || []).forEach(function (x) { ul.appendChild(draw(x)); }); $(box).hidden = !(items && items.length); }

  // ---- what the person decides about what failed (marks): the panel's buttons call FastQA through the host ----
  var said = [], lastMeta = {}, reports = null;
  var MARK_WORD = { bug: ["REAL BUG", "bad"], expected: ["EXPECTED", "plain"], question: ["QUESTION", "plain"] };
  var MARK_SAID = { bug: "a bug", expected: "expected", question: "a question for the owner" };
  function btn(text, cls) { var b = brush(el("button", cls || "", text)); b.type = "button"; return b; }
  function linkBtn(text) { var b = brush(el("button", "link", text), "svg.rule"); b.type = "button"; return b; }
  function miniStamp(word, cls) { var s = el("span", "stamp mini " + cls); s.appendChild(document.querySelector("#stamp svg").cloneNode(true)); s.appendChild(el("span", "", word)); return s; }
  function stamp(word, cls) { $("word").textContent = word; $("stamp").className = "stamp " + cls; }
  function call(name, args) { return send("tools/call", { name: name, arguments: args }); }
  function metaOf(r) { return (r && r._meta && r._meta[KEY]) || {}; }
  /** the mark FastQA kept, from its answer; a host may hand the panel its own calls' answers without _meta (Claude
      Desktop does), and then the answer's words say it: "C-1 marked a bug …", never "Nothing was marked" */
  function markedOf(r, id, as, note) {
    var meta = metaOf(r), m = meta.marked, ack = meta.ack;
    if (!r || r.isError || (ack && (ack.id !== id || ack.operation !== "mark" || (ack.status !== "committed" && ack.status !== "memory")))) return null;
    if (m) return m.id === id && (as === "none" ? !m.mark : m.mark && m.mark.as === as) ? (m.mark || { as: as }) : null;
    var t = textOf(r);
    if (as === "none") return t === id + ": the mark is taken back, it is not marked." || t === id + " was not marked." ? { as: as } : null;
    var prefix = { bug: " marked a bug ", expected: " marked expected ", question: " a question for the owner (not sure), " };
    return t.indexOf(id + prefix[as]) === 0 ? { as: as } : null;
  }
  /** the lane of the result, and the session id once its lane is closed */
  function scoped(a, meta) { meta = meta || lastMeta; if (meta.lane && !meta.closed) a.lane = meta.lane; if (meta.session) a.session = meta.session; return a; }
  /** tells the model what the person did here, when the host lets the panel (FastQA keeps the marks either way) */
  function tell(line) {
    said.push(line);
    if (!host.updateModelContext) return Promise.resolve(false);
    return send("ui/update-model-context", { content: [{ type: "text", text: "In the FastQA run view the person " + said.join("; ") + "." }] }).then(function () { return true; }, function () { return false; });
  }
  /** writes in the chat as the person, when the host lets the panel */
  function say(text) { return send("ui/message", { role: "user", content: [{ type: "text", text: text }] }).then(function () { return true; }, function () { return false; }); }
  function sent(ok) { return el("span", "sent", ok ? "sent to the agent \\u2713" : "this host does not let the panel write in the chat: ask the agent"); }

  function durability(r) {
    return (metaOf(r).ack || {}).status === "memory" || textOf(r).indexOf("kept in this session") !== -1 ? " (kept in this session only)" : "";
  }
  function markedLine(id, as, li, told, where) {
    var done = el("div", "marked"), w = MARK_WORD[as] || MARK_WORD.question;
    done.appendChild(miniStamp(w[0], w[1]));
    done.appendChild(el("span", "", id + " \\u00b7 marked by you \\u00b7 " + (told ? "the agent was told" : "FastQA keeps it for the agent") + (where || "")));
    if (host.serverTools) { var undo = linkBtn("Undo"); undo.addEventListener("click", function () { unmark(id, done, li); }); done.appendChild(undo); }
    return done;
  }
  function judge(c, li) {
    var box = el("div", "judge");
    box.appendChild(el("span", "", "Is this a bug?"));
    var bug = btn("Real bug", "bug"), exp = btn("Expected"), ns = btn("Not sure");
    bug.addEventListener("click", function () { markIt(c.id, "bug", undefined, box, li); });
    exp.addEventListener("click", function () { markIt(c.id, "expected", undefined, box, li); });
    ns.addEventListener("click", function () { notSure(c, box, li); });
    box.appendChild(bug); box.appendChild(exp); box.appendChild(ns);
    return box;
  }
  function notSure(c, box, li) {
    touched = true;
    box.textContent = "";
    box.appendChild(el("span", "", "What should the page show?"));
    var row = el("div", "row"), input = el("input"), go = btn("Tell the agent", "go");
    input.type = "text"; input.maxLength = 500; input.setAttribute("aria-label", "What should happen");
    var answer = function () { markIt(c.id, "question", input.value.trim() || undefined, box, li); };
    go.addEventListener("click", answer); input.addEventListener("keydown", function (e) { if (e.key === "Enter") answer(); });
    row.appendChild(input); row.appendChild(go); box.appendChild(row);
    box.appendChild(el("div", "note", "A question for the owner, not a bug: the agent checks again against what you say."));
    input.focus();
  }
  function markIt(id, as, note, box, li) {
    touched = true;
    var m = { id: id, as: as }; if (note) m.note = note;
    box.querySelectorAll("button").forEach(function (b) { b.disabled = true; });
    call("evidence", scoped({ mark: m })).then(function (r) {
      var accepted = markedOf(r, id, as, note);
      if (!accepted) { box.appendChild(el("div", "note", textOf(r) || "Not marked.")); box.querySelectorAll("button").forEach(function (b) { b.disabled = false; }); return; }
      return tell("marked " + id + " " + MARK_SAID[as] + durability(r) + (accepted.note ? " (" + JSON.stringify(accepted.note) + ")" : "")).then(function (told) { box.replaceWith(markedLine(id, as, li, told, durability(r))); });
    }, function (e) { box.appendChild(el("div", "note", "Could not mark: " + e.message)); box.querySelectorAll("button").forEach(function (b) { b.disabled = false; }); });
  }
  function unmark(id, done, li) {
    touched = true;
    call("evidence", scoped({ mark: { id: id, as: "none" } })).then(function (r) {
      if (!markedOf(r, id, "none")) { done.appendChild(el("div", "note", textOf(r) || "Not changed.")); return; }
      tell("took back the mark of " + id + durability(r));
      done.replaceWith(judge({ id: id }, li));
    });
  }
  function again(c, b) {
    touched = true; b.disabled = true;
    var a = { recheck: c.id }; if (lastMeta.lane) a.lane = lastMeta.lane;
    call("act", a).then(function (r) {
      var first = textOf(r).split("\\n")[0] || "";
      // a host that hands the panel its own calls' answers without _meta: what FastQA said, in a line
      if (r.isError || !metaOf(r).view || !(metaOf(r).checks || []).some(function (x) { return x.id === c.id; })) { b.replaceWith(el("span", "sent", first || "no answer")); return; }
      show(r); touched = true; tell("ran " + c.id + " again: " + first);
    }, function (e) { b.disabled = false; b.parentNode.appendChild(el("span", "sent", "could not run it again: " + e.message)); });
  }
  function picture(src) {
    var fig = el("figure", "shot"), img = el("img");
    img.alt = "The page when the step failed"; img.src = src; img.addEventListener("error", function () { fig.remove(); });
    fig.appendChild(img); fig.appendChild(el("figcaption", "", "The page when the step failed"));
    return fig;
  }
  /** under a failed check: how often it failed, Run again, the page at the failure and the verdict (or the mark it has) */
  function extras(meta) {
    var lis = $("steps").children, pictured = false;
    (meta.checks || []).forEach(function (c) {
      var li = lis[c.at]; if (!li) return;
      var line = el("div", "again", c.ok ? "passed this time \\u00b7 failed " + c.fails + " of " + c.runs + " times" : "failed " + c.fails + " of " + c.runs + (c.runs === 1 ? " time" : " times") + " in this session");
      if (!c.ok && c.again && host.serverTools) { var b = linkBtn("Run again"); b.addEventListener("click", function () { again(c, b); }); line.appendChild(b); }
      li.appendChild(line);
      if (c.ok) return;
      if (meta.shot && !pictured) { pictured = true; li.appendChild(picture(meta.shot)); }
      if (c.mark) li.appendChild(markedLine(c.id, c.mark.as, li, false));
      else if (host.serverTools) li.appendChild(judge(c, li));
    });
    // a failed step that is not a check (a click that found nothing): the picture under it
    if (meta.shot && !pictured) { var bad = [].filter.call(lis, function (x) { return !!x.querySelector(".mark.bad"); })[0]; if (bad) bad.appendChild(picture(meta.shot)); }
    scopeBox(meta.scope);
    [].forEach.call($("leads").children, function (li) {
      var text = li.textContent, b = linkBtn("Check this");
      b.addEventListener("click", function () { touched = true; b.disabled = true; say("Check this lead FastQA found: " + text).then(function (ok) { b.replaceWith(sent(ok)); }); });
      li.firstChild.appendChild(document.createTextNode(" ")); li.firstChild.appendChild(b);
    });
  }
  function tested(scope) { return scope.filter(function (s) { return s.state !== "open"; }).length; }
  function scopeList(ol, scope) {
    ol.textContent = "";
    scope.forEach(function (s) {
      var li = el("li");
      li.appendChild(mark(s.state === "passed" ? true : s.state === "failed" ? false : null));
      li.appendChild(el("span", s.state === "open" ? "what open" : "what", s.text));
      li.appendChild(el("span", "took", s.state === "open" ? "open" : s.state === "run" ? "no check" : "item " + s.n));
      ol.appendChild(li);
    });
  }
  function scopeBox(scope) {
    $("scopebox").hidden = !(scope && scope.length);
    if (!scope || !scope.length) return;
    $("scopehead").textContent = "Scope \\u00b7 " + tested(scope) + " of " + scope.length + " tested";
    scopeList($("scope"), scope);
  }
  var ACT_BOXES = ["where", "stepsbox", "runbox", "askbox", "changesbox", "scopebox", "leadsbox", "notesbox", "valuebox"];
  function boardMode(on) { if (on) ACT_BOXES.forEach(function (id) { $(id).hidden = true; }); else $("board").textContent = ""; $("board").hidden = !on; }

  /** the summary (close, or the review): what failed, grouped by the person's marks, the scope, what was not tested */
  function renderReview(meta) {
    boardMode(true);
    var R = meta.review || {}, items = R.items || [], scope = R.scope || [];
    var by = function (as) { return items.filter(function (i) { return i.mark && i.mark.as === as; }); };
    var open = items.filter(function (i) { return !i.mark; }), bugs = by("bug"), qs = by("question"), ex = by("expected");
    $("who").textContent = "FastQA \\u00b7 session summary";
    stamp(bugs.length ? bugs.length + (bugs.length === 1 ? " BUG" : " BUGS") : open.length ? "TO REVIEW" : items.length ? "REVIEWED" : "DONE", bugs.length ? "bad" : items.length ? "plain" : "ok");
    var parts = [], counts = [];
    if (scope.length) parts.push("Scope " + tested(scope) + " of " + scope.length + " tested");
    if (bugs.length) counts.push(bugs.length + (bugs.length === 1 ? " bug" : " bugs"));
    if (qs.length) counts.push(qs.length + (qs.length === 1 ? " question" : " questions"));
    if (ex.length) counts.push(ex.length + " expected");
    if (open.length) counts.push(open.length + " not marked");
    parts.push(items.length ? counts.join(", ") : "nothing failed");
    $("title").textContent = parts.join(" \\u00b7 ");
    var b = $("board"); b.textContent = "";
    var group = function (head, list, quick) {
      if (!list.length) return;
      b.appendChild(el("h2", "", head + " \\u00b7 " + list.length));
      var ol = el("ol", "rows");
      list.forEach(function (i) {
        var li = el("li");
        li.appendChild(el("span", "fid", i.id));
        li.appendChild(sentence(el("span"), i.title + (i.mark && i.mark.note ? " \\u00b7 you: \\u201c" + i.mark.note + "\\u201d" : "")));
        var right = el("span", quick && host.serverTools ? "quick" : "n");
        if (quick && host.serverTools) [["Bug", "bug"], ["Expected", "expected"], ["?", "question"]].forEach(function (q) { var x = linkBtn(q[0]); x.setAttribute("aria-label", q[1] === "question" ? "Not sure: " + i.id : q[0] + ": " + i.id); x.addEventListener("click", function () { quickMark(meta, i, q[1]); }); right.appendChild(x); });
        else right.textContent = i.count;
        li.appendChild(right); ol.appendChild(li);
      });
      b.appendChild(ol);
    };
    group("Bugs", bugs); group("Questions for the owner", qs); group("Not marked yet", open, true); group("Expected", ex);
    if (scope.length) { b.appendChild(el("h2", "", "Scope \\u00b7 " + tested(scope) + " of " + scope.length + " tested")); var sol = el("ol", "timeline"); scopeList(sol, scope); b.appendChild(sol); }
    var left = scope.filter(function (s) { return s.state === "open"; });
    if (left.length) { b.appendChild(el("h2", "", "Not tested")); var ul = el("ul", "plain"); left.forEach(function (s) { ul.appendChild(el("li", "", s.text)); }); b.appendChild(ul); }
    var acts = el("div", "actions");
    if (bugs.length && host.serverTools) { var d = btn("Draft " + bugs.length + " bug report" + (bugs.length === 1 ? "" : "s"), "go"); d.addEventListener("click", function () { drafts(meta, d); }); acts.appendChild(d); }
    if (left.length) { var t = btn("Test the " + left.length + " open item" + (left.length === 1 ? "" : "s")); t.addEventListener("click", function () { touched = true; say("Test the open items of the plan: " + left.map(function (s) { return s.n + ". " + s.text; }).join("; ")).then(function (ok) { t.replaceWith(sent(ok)); }); }); acts.appendChild(t); }
    if (acts.children.length) b.appendChild(acts);
    b.appendChild(el("div", "note", ""));
    $("facts").hidden = true;
  }
  function quickMark(meta, item, as) {
    touched = true;
    call("evidence", scoped({ mark: { id: item.id, as: as } }, meta)).then(function (r) {
      var mk = markedOf(r, item.id, as);
      if (!mk) { $("board").lastChild.textContent = textOf(r) || "Not marked."; return; }
      item.mark = mk;
      tell("marked " + item.id + " " + MARK_SAID[as] + durability(r));
      renderReview(meta);
    }, function (e) { $("board").lastChild.textContent = "Could not mark: " + e.message; });
  }
  function drafts(meta, d) {
    touched = true; d.disabled = true;
    var said = function (t) { $("board").lastChild.textContent = t; };
    call("evidence", scoped({ view: "review", report: true }, meta)).then(function (r) {
      var m2 = metaOf(r);
      if (r.isError) { d.disabled = false; said("Report failed."); return; }
      if (m2.reports && m2.reports.length) { m2.closed = meta.closed; reports = { list: m2.reports, files: m2.files || [], i: 0, back: m2 }; renderReport(); tell("drafted " + m2.reports.length + " bug report" + (m2.reports.length === 1 ? "" : "s")); return; }
      // no report data back (a host that drops _meta from the panel's calls, as Claude Desktop does): each failed
      // check's report by id, drawn from FastQA's own words, the Markdown its answer carries
      var ids = ((meta.review && meta.review.items) || []).filter(function (i) { return i.mark && i.mark.as === "bug" && /^C-\\d+$/.test(i.id); }).map(function (i) { return i.id; });
      if (!/^Wrote /.test(textOf(r)) || !ids.length) { d.disabled = false; said(textOf(r).split("\\n")[0] || "No report was written."); return; }
      var got = [], files = [];
      var next = function (k) {
        if (k >= ids.length) {
          if (!got.length) { said(textOf(r).split("\\n")[0]); return; }
          reports = { list: got, files: files, i: 0, back: meta }; renderReport(); tell("drafted " + got.length + " bug report" + (got.length === 1 ? "" : "s"));
          return;
        }
        call("evidence", scoped({ report: true, finding: ids[k] }, meta)).then(function (x) { var p = !x.isError && parseReport(textOf(x), ids[k]); if (p) { got.push(p.report); files.push(p.file); } next(k + 1); }, function () { next(k + 1); });
      };
      next(0);
    }, function (e) { d.disabled = false; said("Could not draft: " + e.message); });
  }
  /** a report from FastQA's answer "Wrote <file>" and its Markdown: the same fields the view data gives */
  function parseReport(t, id) {
    var lines = t.split("\\n"), m = /^Wrote (.+)$/.exec(lines[0] || "");
    if (!m) return null;
    var md = lines.slice(2).join("\\n"), title = "", fields = [], steps = [], sec = null, body = {};
    md.split("\\n").forEach(function (l) {
      var h1 = /^# (.*)$/.exec(l), h2 = /^## (.*)$/.exec(l), f = /^- \\*\\*([^*]+):\\*\\* (.*)$/.exec(l), st = /^\\d+\\. (.*)$/.exec(l);
      if (h1 && !sec) title = h1[1];
      else if (h2) { sec = h2[1]; body[sec] = []; }
      else if (sec === "Steps to reproduce") { if (st) steps.push(st[1]); }
      else if (sec) { if (l.trim()) body[sec].push(l.replace(/^- /, "")); }
      else if (f && f[1] !== "ID") fields.push([f[1], f[2]]);
    });
    var joined = function (k, sep) { return (body[k] || []).join(sep); };
    if (joined("Precondition", " ")) fields.push(["Precondition", joined("Precondition", " ").replace(/\\.$/, "")]);
    [["Expected", "Expected result"], ["Actual", "Actual result"], ["Evidence", "Evidence"], ["Notes", "Notes"]].forEach(function (p) { var v = joined(p[1], " \\u00b7 "); if (v) fields.push([p[0], v]); });
    return title ? { file: m[1], report: { id: id, title: title, fields: fields, steps: steps, markdown: md } } : null;
  }
  /** one bug report at a time, in the usual shape */
  var TOP_FIELDS = ["Severity", "Status", "Reproduced", "Environment", "Found with", "Precondition"];
  function renderReport() {
    boardMode(true);
    var R = reports, rep = R.list[R.i], n = R.list.length;
    $("who").textContent = "FastQA \\u00b7 bug report " + rep.id;
    $("lane").textContent = (R.i + 1) + " of " + n;
    stamp("BUG", "bad"); $("title").textContent = rep.title;
    var b = $("board"); b.textContent = "";
    var box = el("div", "rep"), dl = el("dl");
    var get = function (k) { var f = rep.fields.filter(function (x) { return x[0] === k; })[0]; return f ? f[1] : ""; };
    var field = function (k, v) { dl.appendChild(el("dt", "", k)); var dd = el("dd"); if (typeof v === "string") sentence(dd, v); else dd.appendChild(v); dl.appendChild(dd); };
    TOP_FIELDS.forEach(function (k) { if (get(k)) field(k, get(k)); });
    var ol = el("ol"); rep.steps.forEach(function (s) { ol.appendChild(sentence(el("li"), s)); }); field("Steps", ol);
    ["Expected", "Actual", "Evidence", "Notes"].forEach(function (k) { if (get(k)) field(k, get(k)); });
    box.appendChild(dl); b.appendChild(box);
    var acts = el("div", "actions");
    if (n > 1) { var nx = btn("Next report", "go"); nx.addEventListener("click", function () { touched = true; R.i = (R.i + 1) % n; renderReport(); }); acts.appendChild(nx); }
    var cp = btn("Copy as Markdown"); cp.addEventListener("click", function () { touched = true; copy(rep); }); acts.appendChild(cp);
    var ed = linkBtn("Edit with the agent"); ed.addEventListener("click", function () { touched = true; say("Improve the wording of bug report " + rep.id + " (" + (R.files[R.i] || "") + "): keep every fact, the steps and the expected and actual results as they are.").then(function (ok) { ed.replaceWith(sent(ok)); }); }); acts.appendChild(ed);
    if (R.back && R.back.review) { var bk = linkBtn("Back to the summary"); bk.addEventListener("click", function () { reports = null; $("lane").textContent = ""; renderReview(R.back); }); acts.appendChild(bk); }
    b.appendChild(acts);
    if (R.files[R.i]) b.appendChild(el("div", "saved", "saved: " + R.files[R.i]));
    $("facts").hidden = true;
  }
  function copy(rep) {
    var md = rep.markdown || "";
    var done = function (ok) {
      if (ok) { $("board").appendChild(el("div", "saved", "copied")); return; }
      var ta = el("textarea", "copy"); ta.value = md; ta.readOnly = true; $("board").appendChild(ta); ta.focus(); ta.select();
      $("board").appendChild(el("div", "saved", "this host does not let the panel copy: the report is selected, copy it with Ctrl+C"));
    };
    try { navigator.clipboard.writeText(md).then(function () { done(true); }, function () { done(false); }); } catch (e) { done(false); }
  }

  function compact(on) {
    document.querySelector("main").classList.toggle("compact", on);
    $("sum").hidden = !on;
    $("toggleword").textContent = on ? "Details" : "Less";
    $("toggle").setAttribute("aria-expanded", String(!on));
  }
  /** one line when nothing in it needs the person: passed, no failed step, no lead, QA clean, no run waiting */
  function decide(v, meta) {
    quiet = (v.status === "passed" || v.status === "done") && !(v.leads && v.leads.length) && !(v.steps || []).some(function (s) { return s.ok === false; })
      && (!v.qa || /^clean\\b/.test(v.qa.verdict)) && !(meta.run && /^paused/.test(meta.state || "")) && !meta.ask;
    $("sum").textContent = v.qa ? ["QA " + v.qa.verdict].concat((v.qa.parts || []).slice(0, 1)).join("  \\u00b7  ") : "";
    $("toggle").hidden = !quiet;
    if (!quiet) compact(false); else if (!touched) compact(true);
  }
  function wake() { quiet = false; $("toggle").hidden = true; compact(false); }
  $("toggle").addEventListener("click", function () { touched = true; compact(!document.querySelector("main").classList.contains("compact")); });

  function show(r) {
    var meta = (r._meta && r._meta[KEY]) || {}, v = meta.view;
    lastMeta = meta;
    $("lane").textContent = meta.lane ? "lane " + meta.lane : "";
    // the reports, or the summary (close, the review): drawn on the board, never folded
    if (meta.reports && meta.reports.length) { stop(); run = null; reports = { list: meta.reports, files: meta.files || [], i: 0, back: meta.review ? meta : null }; renderReport(); wake(); return; }
    if (meta.review) { stop(); run = null; reports = null; renderReview(meta); wake(); return; }
    boardMode(false); reports = null;
    if (v) { render(v); extras(meta); decide(v, meta); }
    else { bare(r); wake(); }
    if (meta.run) follow(meta);
    else { stop(); run = null; $("runbox").hidden = true; $("askbox").hidden = true; $("who").textContent = "FastQA \\u00b7 act"; }
  }

  /** a result without FastQA's view data (a host that drops it): its outcome in words and where the details are, never the agent's text */
  function bare(r) {
    var first = textOf(r).split("\\n")[0] || "", w = /^(PASSED|FAILED|PAUSED|CANCELLED)\\b/.exec(first), at = /\\bat step (\\d+)\\/(\\d+)/.exec(first);
    var status = w ? w[1].toLowerCase() : r.isError ? "failed" : "done";
    var words = { passed: "The steps passed", failed: "The call failed", paused: "The script is paused", cancelled: "The run was cancelled", done: "Done" };
    title(status, status === "failed" && at ? "Failed at step " + at[1] + " of " + at[2] : words[status]);
    ["where", "steps", "changes", "leads", "notes", "value"].forEach(function (id) { $(id).textContent = ""; });
    ["where", "stepsbox", "changesbox", "scopebox", "leadsbox", "notesbox", "valuebox"].forEach(function (id) { $(id).hidden = true; });
    var f = $("facts"); f.textContent = "The agent's reply has the details."; f.hidden = false;
  }

  function render(v) {
    title(v.status, v.headline);
    var where = [v.page && v.page.title, v.page && v.page.url].filter(Boolean).join("  \\u00b7  ");
    $("where").textContent = where; $("where").hidden = !where;
    list("stepsbox", "steps", v.steps, function (s) {
      var li = el("li");
      li.appendChild(mark(s.ok)); li.appendChild(sentence(el("span", "what"), s.text)); li.appendChild(el("span", "took", s.ms !== undefined ? (s.ms >= 1000 ? (s.ms / 1000).toFixed(1) + " s" : s.ms + " ms") : ""));
      if (s.reason) li.appendChild(sentence(el("div", "why"), s.reason));
      (s.notes || []).forEach(function (n) { li.appendChild(sentence(el("div", "more"), n)); });
      return li;
    });
    list("changesbox", "changes", v.diff && v.diff.length ? v.diff : null, function (d) {
      var li = el("li"); li.appendChild(el("span", "role", d.role));
      var c = el("span", "change");
      if (d.kind === "changed") { c.appendChild(el("del", "", d.from)); c.appendChild(el("span", "to", "\\u2192")); c.appendChild(el("span", "", d.to)); }
      else if (d.kind === "added") { c.appendChild(el("span", "sign add", "+")); c.appendChild(el("span", "", d.to)); }
      else { c.appendChild(el("span", "sign", "\\u2212")); c.appendChild(el("del", "", d.from)); }
      li.appendChild(c); return li;
    });
    // a lead's row is a grid ("?" and the text): its sentence is one item, so its quoted values stay in the text
    list("leadsbox", "leads", v.leads, function (t) { var li = el("li"); li.appendChild(sentence(el("span"), t)); return li; });
    list("notesbox", "notes", v.notes, function (t) { return sentence(el("li"), t); });
    var value = v.checkpoint && v.checkpoint.data ? ["Checkpoint data", v.checkpoint.data] : v.returned !== undefined ? ["What the script returned", v.returned] : null;
    $("valuebox").hidden = !value;
    if (value) { $("valuehead").textContent = value[0]; $("value").textContent = value[1]; }
    var f = $("facts"); f.textContent = "";
    if (v.qa) { f.appendChild(el("b", "", "QA " + v.qa.verdict)); (v.qa.parts || []).forEach(function (p) { f.appendChild(document.createTextNode("  \\u00b7  " + p)); }); }
    f.hidden = !v.qa;
  }

  function follow(meta) {
    var fresh = !run || run.id !== meta.run;
    run = { id: meta.run, state: meta.state || "", lane: meta.lane, session: meta.session, ask: meta.ask, checkpoint: meta.checkpoint };
    if (fresh) { cursor = 0; lastSeq = 0; $("journal").textContent = ""; polls = 0; }
    $("who").textContent = "FastQA \\u00b7 script run " + run.id;
    $("runbox").hidden = false;
    head(run.state);
    buttons();
    if (host.serverTools) poll(); else $("note").textContent = "This host does not let the view read the run.";
  }
  function stateWords(s) {
    var p = /^paused(?: at C-\\d+)?(?: "(.*?)")?/.exec(s || "");
    if (p) return p[1] ? "paused at \\u201c" + p[1] + "\\u201d" : "paused";
    return s || "";
  }
  function head(state) { $("runhead").textContent = "Script run \\u00b7 " + stateWords(state); }
  function buttons() {
    var paused = !!(run && /^paused/.test(run.state) && host.serverTools);
    var asking = paused && !!run.ask;
    $("actions").hidden = !paused;
    $("resume").hidden = asking;
    $("resume").disabled = $("cancel").disabled = !paused;
    $("askbox").hidden = !asking;
    if (asking) {
      $("question").textContent = run.ask.message;
      var row = $("choices"); row.textContent = "";
      var choices = run.ask.choices || [];
      choices.forEach(function (c) { var b = brush(el("button", "go", c)); b.type = "button"; b.addEventListener("click", function () { control("resume", c); }); row.appendChild(b); });
      row.hidden = !choices.length; $("free").hidden = !!choices.length;
    }
  }
  function stop() { if (timer) { clearTimeout(timer); timer = null; } }
  function withLane(a) { if (run && run.lane) a.lane = run.lane; return a; }
  // every call about the run names the session it was started in: a host that sends it to another server process, or
  // a lane opened again since, gets a refusal instead of acting on another run of the same id
  function ofRun(a) { withLane(a); if (run && run.session) { if (a.run && typeof a.run === "object") a.run.session = run.session; else a.session = run.session; } return a; }

  function poll() {
    stop();
    // one read at a time; a read asked for meanwhile (after Resume) runs when this one has answered
    if (polling) { timer = setTimeout(poll, 300); return; }
    if (!run || polls++ > 400) return;
    polling = true;
    var id = run.id;
    send("tools/call", { name: "evidence", arguments: ofRun({ view: "run", run: id, after: cursor }) }).then(function (r) {
      polling = false;
      if (!run || run.id !== id) return;
      var j = (r && r._meta && r._meta[KEY] && r._meta[KEY].journal) || null;
      if (j && j.elsewhere) { run.state = "elsewhere"; $("actions").hidden = true; $("askbox").hidden = true; $("note").textContent = "This run is not in the server process the host sent this view's call to (or its lane was opened again): ask the agent to go on with it."; return; }
      if (j) {
        if (j.state) { run.state = j.state; var at = /^paused at (C-\\d+)/.exec(j.state); if (at && run.checkpoint && at[1] !== run.checkpoint) { run.state = "changed"; buttons(); $("note").textContent = "The checkpoint changed. Use the latest result."; return; }
          if (at) run.checkpoint = at[1]; if (!/^paused/.test(j.state)) run.ask = null; else wake(); head(run.state); buttons(); }
        var ol = $("journal");
        // each event once, in order, whatever reads overlapped
        (j.events || []).forEach(function (e) {
          if (e.seq <= lastSeq) return;
          lastSeq = e.seq;
          var li = el("li"); li.setAttribute("data-seq", String(e.seq));
          li.appendChild(mark(e.ok)); li.appendChild(sentence(el("span", "what"), e.text)); li.appendChild(el("span", "took", "+" + e.at));
          ol.appendChild(li);
        });
        cursor = Math.max(cursor, j.cursor || 0);
      }
      var state = (run.state || "").split(" ")[0];
      if (!TERMINAL[state]) timer = setTimeout(poll, /^paused/.test(run.state) ? 2500 : 1200);
    }, function () { polling = false; timer = setTimeout(poll, 4000); });
  }

  function control(op, value) {
    if (!run) return;
    touched = true;
    $("resume").disabled = $("cancel").disabled = true;
    var asked = run.ask, id = run.id;
    var a = ofRun({ run: { op: op, id: id, command: "view-" + Math.random().toString(36).slice(2, 10) } });
    if (value !== undefined) a.run.value = value;
    // the checkpoint the person saw: a resume meant for it never resumes a later one
    if (run.checkpoint) a.run.checkpoint = run.checkpoint;
    $("askbox").hidden = true;
    $("note").textContent = op === "resume" ? (asked ? "Sending your answer\\u2026" : "Resuming\\u2026") : "Cancelling\\u2026";
    send("tools/call", { name: "act", arguments: a }).then(function (r) {
      var text = textOf(r), ack = metaOf(r).ack;
      if (!run || run.id !== id || run.session !== a.run.session) return;
      var accepted = ack && ack.operation === op && ack.id === id && ack.command === a.run.command && ack.status === "committed";
      if (!ack) accepted = op === "cancel" ? text.indexOf("Run " + id + " cancelled:") === 0 :
        ["PASSED", "FAILED", "PAUSED"].some(function (word) { return text.indexOf(word + " script " + id + " ") === 0; });
      if (!accepted || r.isError) { $("note").textContent = text.split("\\n")[0] || "Action not confirmed."; buttons(); return; }
      $("note").textContent = "";
      show(r);
      poll();
      var did = op === "cancel" ? "cancelled script run " + id : asked ? "answered " + (asked.choices ? JSON.stringify(String(value)) + " " : "") + "to the question of script run " + id + " (" + JSON.stringify(asked.message) + ")" : "resumed script run " + id;
      if (host.updateModelContext) send("ui/update-model-context", { content: [{ type: "text", text: "The person " + did + " in the FastQA run view. What it answered:\\n" + text }] }).catch(function () {});
    }, function (e) { $("note").textContent = "Could not " + op + ": " + e.message; buttons(); });
  }
  $("resume").addEventListener("click", function () { control("resume"); });
  $("cancel").addEventListener("click", function () { control("cancel"); });
  $("send").addEventListener("click", function () { var t = $("answer").value.trim(); if (t) control("resume", t); });
  $("answer").addEventListener("keydown", function (e) { if (e.key === "Enter") { var t = $("answer").value.trim(); if (t) control("resume", t); } });

  // the height of what is shown (not of the frame: a frame the host made tall must be able to shrink to one line)
  function size() { notify("ui/notifications/size-changed", { height: Math.ceil(document.querySelector("main").getBoundingClientRect().height) }); }
  if (window.ResizeObserver) new ResizeObserver(size).observe(document.querySelector("main"));

  send("ui/initialize", { appInfo: { name: "fastqa-run-view", version: VERSION }, appCapabilities: {}, protocolVersion: "2026-01-26" }).then(function (r) {
    host = (r && r.hostCapabilities) || {};
    context((r && r.hostContext) || {});
    notify("ui/notifications/initialized", {});
    size();
  }, function () { title("done", "The host did not answer the view"); });
})();
</script>
</body>
</html>
`;
