/**
 * Could a pointer have got to this element? Steps that act without the pointer (fill, select) pass on a field that lies
 * under a dialog, under a layer, or in a box no scrolling brings onto the screen: Playwright sets the value through the
 * page. A person there clicks whatever lies on top. The step still does what was asked, and says so, since a check that
 * passes that way says nothing about what a person can do.
 *
 * One evaluation, before the act. Five points of the element's box are asked (its centre and four around it), so that
 * an icon or a clear button over a part of a field is not taken for a cover. What lies on top is the element's own when
 * it is the element, something inside it, something around it (a wrapper that takes the click for it) or a label of
 * it; a layer that takes no pointer (pointer-events: none) is never on top. Only the element's own document is asked: a
 * layer of the page over a frame is not seen from inside the frame.
 */
export type Reach = { how: 'covered'; by: string; dialog?: string } | { how: 'outside'; where: string };

export function reachInPage(el: Element): Reach | undefined {
  const up = (n: any) => n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
  const doc = el.ownerDocument; const view = doc.defaultView!;
  const box = () => Array.from(el.getClientRects()).find((q) => q.width > 0 && q.height > 0);
  const off = (q: DOMRect) => q.left + q.width / 2 < 0 || q.top + q.height / 2 < 0 || q.left + q.width / 2 >= view.innerWidth || q.top + q.height / 2 >= view.innerHeight;
  let q = box();
  if (!q) return undefined; // no box: not this function's to judge
  // as the act itself does before it sets the value: brought into view when scrolling can
  if (off(q)) { el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' as ScrollBehavior }); q = box(); }
  if (!q) return undefined;
  if (off(q)) {
    const cy = q.top + q.height / 2; const cx = q.left + q.width / 2;
    const where = cy >= view.innerHeight ? `${Math.round(q.top - view.innerHeight)}px below it` : cy < 0 ? `${Math.round(-q.bottom)}px above it`
      : cx >= view.innerWidth ? `${Math.round(q.left - view.innerWidth)}px right of it` : `${Math.round(-q.right)}px left of it`;
    return { how: 'outside', where };
  }
  const labels: Element[] = (el as any).labels ? Array.from((el as any).labels) : [];
  const own = (top: Element) => {
    for (let n: any = top; n; n = up(n)) if (n === el || labels.includes(n)) return true; // the element, inside it, a label of it or a part of one
    for (let n: any = up(el); n; n = up(n)) if (n === top) return true; // around it
    return false;
  };
  let first: Element | undefined; let asked = 0;
  for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
    const x = q.left + q.width * fx; const y = q.top + q.height * fy;
    if (x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight) continue;
    let top = doc.elementFromPoint(x, y);
    while (top && top.shadowRoot) { const inner = top.shadowRoot.elementFromPoint(x, y); if (!inner || inner === top) break; top = inner; }
    if (!top) continue;
    asked++;
    if (top === doc.body || top === doc.documentElement || own(top)) return undefined; // the pointer gets to it here
    first ??= top;
  }
  if (!first || !asked) return undefined;
  const clip = (t: unknown, n: number) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
  const tag = (n: Element) => `<${n.tagName.toLowerCase()}${n.id ? ` id="${clip(n.id, 40)}"` : ''}${typeof n.className === 'string' && n.className.trim() ? ` class="${clip(n.className, 60)}"` : ''}${n.getAttribute('role') ? ` role="${n.getAttribute('role')}"` : ''}>`;
  // the dialog it belongs to, when that dialog does not hold the element
  let dlg: Element | null = null;
  for (let n: any = first; n && !dlg; n = up(n)) if (n.tagName === 'DIALOG' || /^(dialog|alertdialog)$/.test(n.getAttribute?.('role') || '') || n.getAttribute?.('aria-modal') === 'true') dlg = n;
  if (dlg) for (let n: any = el; n; n = up(n)) if (n === dlg) { dlg = null; break; }
  if (!dlg) return { how: 'covered', by: tag(first) };
  const named = dlg.getAttribute('aria-label') || (dlg.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => doc.getElementById(id)?.textContent || '').join(' ')
    || dlg.querySelector('h1,h2,h3,[role=heading]')?.textContent || '';
  return { how: 'covered', by: tag(dlg), dialog: clip(named, 50) };
}

/** The fact line for a step that acted where the pointer could not get to. `done`: what the step did, in the past. */
export function reachLine(r: Reach, done: string): string {
  const why = r.how === 'outside' ? `it stays outside the screen (${r.where}), where no scrolling brings it`
    : r.dialog !== undefined ? `it lies under the dialog${r.dialog ? ` ${JSON.stringify(r.dialog)}` : ''} (${r.by}), which takes a click there`
      : `${r.by} lies over it and takes a click there`;
  return `the pointer could not have reached it: ${why}. ${done} without a click, through the page`;
}
