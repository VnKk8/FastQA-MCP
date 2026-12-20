// Shared contracts of the observation, correlation and quality layers.
// Observations are facts. Associations state how an observation relates to an action and how sure that is.
// Findings are derived candidates: they never claim a confirmed product defect.

export type AssocConfidence = 'direct' | 'inferred' | 'ambiguous' | 'unattributed';

export interface Association {
  actionId?: string;
  candidateActionIds?: string[];
  /** direct = known linkage (the navigation an action asked for); inferred = temporal; never causal proof */
  confidence: AssocConfidence;
  reason: string;
}

export type ObservationKind =
  | 'request' | 'response' | 'request_finished' | 'request_failed'
  | 'response_unparsed'
  | 'console_error' | 'page_error' | 'state_change';

export interface Observation {
  schemaVersion: 1;
  eventId: string;
  sessionId: string;
  batchId?: string;
  pageId?: string;
  frameId?: string;
  action: Association;
  sequence: number;
  at: string;        // ISO timestamp
  elapsedMs: number; // monotonic, relative to the session start
  kind: ObservationKind;
  data: Record<string, unknown>;
}

export interface BodyInfo {
  state: 'pending' | 'captured' | 'skipped' | 'failed';
  reason?: string;
  bytes?: number;
  /** sanitized JSON, present only when capture was explicitly allowed for this endpoint */
  json?: unknown;
  /** of an answer the page could not parse: its title, first heading or first characters; sanitized, one line, at most 200 characters; only when capture was allowed */
  excerpt?: string;
}

/** How the page failed to read an answer as JSON: the parse failed on a token, the body ended early, or an XMLHttpRequest with responseType "json" gave null. */
export type Misread = 'failed' | 'early' | 'null';

/** One network request from start to completion. URLs are sanitized before they are stored here. */
export interface RequestRecord {
  id: string;
  method: string;
  url: string;
  origin: string;
  path: string;
  /** normalized path, e.g. /api/orders/{id} */
  route: string;
  resourceType: string;
  firstParty: boolean;
  /** fetch / xhr / document: counted for pending and coverage */
  tracked: boolean;
  navigation: boolean;
  /** the document of the page itself (its main frame), each request of a redirect chain: a new page is being loaded */
  main?: true;
  pageId?: string;
  frameId?: string;
  batchId?: string;
  association: Association;
  startedMs: number;
  responseMs?: number;
  endedMs?: number;
  status?: number;
  contentType?: string;
  /** the content-length the answer declared: the size of its body on the wire (the compressed size when `encoded`); absent when it declared none */
  bytes?: number;
  /** the answer has a content-encoding (gzip, br, …) */
  encoded?: true;
  /** fetch / xhr whose Accept header names JSON: 'only' when JSON is all it accepts at full weight, 'also' when it accepts anything as well */
  asksJson?: 'only' | 'also';
  /** the page read this answer as JSON and failed (told by the page probe); `misreadSure`: a body is known to have been there */
  misread?: Misread;
  misreadSure?: true;
  /** not judged: when the parse failed the page still had an unread copy of the answer (a clone), so it may have read it another way */
  misreadSpare?: true;
  failure?: string;
  aborted?: boolean;
  /** the document request of a goto that did not reach the site (a name that did not resolve, a connection refused): no finding */
  unreached?: true;
  redirectedFrom?: string;
  redirectedTo?: string;
  traceId?: string;
  body?: BodyInfo;
  /** field names and types of a JSON request body, never values (only when capture is allowed) */
  requestShape?: unknown;
  eventIds: string[];
  done: boolean;
}

export interface ActionRecord {
  actionId: string;
  batchId: string;
  index: number;      // 1-based position inside the batch
  do: string;
  label: string;      // redacted, built from the step template
  interactive: boolean;
  pageId?: string;
  startedMs: number;
  /** when the step itself returned; what follows until endedMs is the settle phase */
  executedMs?: number;
  endedMs?: number;
  ok?: boolean;
  inflight: number;   // requests attributed to this action that have no response yet
  requests: number;
  /** what the person was told after it (success, error, validation, navigation, …), set when its batch is judged */
  told?: string[];
  /** the accessible name of the control a ref pointed at (the label only shows "e12") */
  control?: string;
  /**
   * The action was aimed by a point of a visual frame, not by a name (visual-frame.ts): the frame, the place in its
   * image, what lay there as the document names it, and whether input left for the page. `sent` 'uncertain': it may
   * have. What the agent said it aimed at is in the label; none of this says the intended thing was hit.
   */
  visual?: {
    frame: string; x: number; y: number; to?: { x: number; y: number }; hit?: string; sent: 'no' | 'yes' | 'uncertain'; refused?: string;
    /**
     * Clocks of this action, in ms, each measured on its own (they are not parts of one total): `capture` the frame's
     * image, `held` from the frame's result to this action (the agent's time with the image, not the browser's),
     * `validate` the checks before input, `confirm` the read of the control and the second look of a click on one
     * (after `validate`, before `dispatch`; absent where there is none), `dispatch` the input itself. One that was not
     * reached is absent.
     */
    ms?: { capture?: number; held?: number; validate?: number; confirm?: number; dispatch?: number };
  };
}

export interface BatchRecord {
  batchId: string;
  kind: 'open' | 'act' | 'flow';
  scope?: string;
  startedMs: number;
  endedMs?: number;
  ok?: boolean;
  actions: number;
}

export type Severity = 'info' | 'low' | 'medium' | 'high';
export const SEVERITIES: Severity[] = ['info', 'low', 'medium', 'high'];
const RANK: Record<string, number> = { info: 0, low: 1, medium: 2, high: 3 };
/** position in SEVERITIES (-1 when unknown), as a lookup: it runs in every sort of findings */
export const sevRank = (s: Severity) => (Object.hasOwn(RANK, s) ? RANK[s] : -1);

export interface Finding {
  schemaVersion: 1;
  id: string;
  ruleId: string;
  ruleVersion: number;
  /** estimated impact, not proof of business impact */
  severity: Severity;
  /** strength of the evidence that this is worth investigating */
  confidence: 'low' | 'medium' | 'high';
  status: 'candidate' | 'expected' | 'suppressed';
  statusReason?: string;
  title: string;
  expected?: string;
  actual: string;
  association: Association;
  /**
   * The distinct actions its occurrences came after, in the order of their latest occurrence (at most 8, the latest
   * always kept): `association` stays the first one, this says when the same failure came after other actions too.
   */
  actions?: Array<Pick<Association, 'actionId' | 'candidateActionIds' | 'confidence'>>;
  batchId?: string;
  scope?: string;
  evidenceIds: string[];
  requestIds: string[];
  fingerprint: string;
  occurrences: number;
  expectedOccurrences: number;
  suppressedOccurrences: number;
  firstSequence: number;
  lastSequence: number;
  firstAt: string;
  lastAt: string;
  /** set when the finding was created after its batch had already returned */
  late?: boolean;
  /**
   * route: the normalized path that groups the occurrences (/api/orders/{id}). path: the path the call was sent to, while
   * every occurrence went to that one; absent once they went to different paths (`paths` says how many).
   */
  endpoint?: { method: string; route: string; origin: string; status?: number; path?: string; paths?: number };
}
