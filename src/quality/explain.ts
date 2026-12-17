// Plain-language explanations of findings, written by fastqa itself (deterministic, no model): what was observed, how it
// relates to an action, what it may mean, and one safe next check. The agent can pass these on as they are; it never has
// to reconstruct the meaning of a finding from raw HTTP data. Text and structured results use the same explanation.
//
// Discipline: the observation is a fact; the relation says how sure the link to an action is; the impact is a possibility
// ("not verified"), never a cause; the next check is one small step the caller may take. It never asks to submit, click
// or retry again, never promises that a request is harmless to repeat, and names an existing evidence query with the
// finding's own id only when the result does not already show the fact.
import type { Association, Finding } from '../observation/types.js';

export interface Explanation {
  /** how the finding relates to an action, in words that never overstate a temporal link */
  relation: string;
  /** what it may mean for the person or the data; always marked as not verified */
  impact: string;
  /** one check that is safe to run next: read-only, and never "submit again" */
  next: string;
}

const READ = /^(GET|HEAD|OPTIONS)$/;
/** The `actual` of a BROKEN-IMAGE finding for a shown image without a source: nothing was requested, so there is no response to look at. */
export const NO_SOURCE = 'the image is shown but its src is empty';

/** The end of the `actual` of a NET-4XX finding for a page the browser went to (not a call the page made). */
export const PAGE_ANSWER = ' for a page the browser went to';

/** How sure the link between an observation and an action is, in plain words. */
export function relationOf(a: Association, describe: (a: Association) => string): string {
  switch (a.confidence) {
    case 'direct': return `requested by ${describe(a).replace(/ \(direct\)$/, '')}`;
    case 'inferred': return `likely from ${describe(a).replace(/ \(inferred\)$/, '')} (by timing, not proven)`;
    case 'ambiguous': return `could be from ${describe(a).replace(/ \(ambiguous\)$/, '')}; not attributed`;
    default: return 'not tied to any action (background or page-initiated)';
  }
}

/** The explanation of one finding. `describe` names an action ("A-3 click \"Save\"") from its association. */
export function explain(f: Pick<Finding, 'ruleId' | 'association' | 'endpoint' | 'requestIds'> & Partial<Pick<Finding, 'id' | 'expected' | 'actual'>>, describe: (a: Association) => string): Explanation {
  const relation = relationOf(f.association, describe);
  const ep = f.endpoint;
  const call = ep ? `${ep.method} ${ep.path ?? ep.route}` : 'the call';
  const write = !!ep && !READ.test(ep.method);
  const noResubmit = 'without submitting it again';
  /** the existing query for this finding, with its id (the caller passes its lane too, as on every call) */
  const ev = (details = false) => `evidence {finding:"${f.id ?? 'F-…'}"${details ? ', details:true' : ''}}`;
  switch (f.ruleId) {
    case 'NET-5XX':
      return write
        ? { relation, impact: `the server failed ${call}; what it should have saved or sent may be missing (not verified)`, next: `check the resulting state (the record, message or email it should create) ${noResubmit}` }
        : { relation, impact: `the server failed to deliver ${call}; the page may show incomplete or stale data (not verified)`, next: 'check in a snapshot whether the page shows complete data (a snapshot reads the page, not the server)' };
    case 'NET-4XX':
      // a page the browser went to: there are no inputs to compare, and the lead is the link that led there. A form
      // that was sent and refused is a page answer too, but one with inputs: it is explained as the refused call it is
      if (ep && !write && f.actual?.endsWith(PAGE_ANSWER)) {
        return { relation, impact: `the site has no page at ${ep.path ?? ep.route}, or refuses it (not verified why)`, next: 'if a link or button of the site led there, that link is the defect: note the page it is on. An address that was typed or guessed is none; for an intended negative test, give it an expect_request step' };
      }
      return { relation, impact: `the server refused ${call}; expected only in a negative test (not verified)`, next: `compare the inputs with what the endpoint accepts; if it was an intended negative test, give that test an expect_request step${write ? ', and do not send it again now to confirm' : ''}` };
    case 'NET-FAIL':
      return write
        ? { relation, impact: `${call} got no response (network, CORS or blocked request); whether the server received it is unknown`, next: `read the error in ${ev()}; do not send it again to find out, check the resulting state instead` }
        : { relation, impact: `${call} got no response (network, CORS or blocked request); the page may lack its data`, next: `read the error in ${ev()}` };
    case 'NET-UNPARSED':
      // the fact is in the finding: the status said success and the page could not read the answer. Why, and what the
      // person sees, are not known. A parse error the page catches leaves the console clean (see explainFinding).
      return write
        ? { relation, impact: `the page got no usable answer from ${call} although its status says success: often an error page, a sign-in page or a bot check in place of the data; whether the server did the work is unknown`, next: `check the resulting state (what it should have saved or sent) ${noResubmit}` }
        : { relation, impact: `the page got no data from ${call} although its status says success: often an error page, a sign-in page or a bot check in place of the data (not verified)`, next: 'check in a snapshot whether the part of the page that needs this data shows it (a snapshot reads the page, not the server)' };
    case 'JS-EXCEPTION':
      return { relation, impact: 'an uncaught error can stop a handler half way; the feature may not have completed (not verified)', next: `check that the feature still did what it should, and read the stack in ${ev()}` };
    case 'CONSOLE-ERROR':
      return { relation, impact: 'the page logged an error; often harmless, sometimes the only trace of a failure', next: `read the message in ${ev()} and treat it as low priority unless it matches a symptom` };
    case 'SILENT-FAILURE':
      return { relation, impact: 'the submission failed and the person was not told: they may believe it worked', next: `look for any message on the page; if there is none, this is missing error feedback. Check the data ${noResubmit}` };
    case 'FALSE-SUCCESS':
      return { relation, impact: 'the person was told it worked although a submission failed: data may be missing (not verified)', next: `check whether the data was really saved ${noResubmit}` };
    case 'FALSE-FAILURE':
      return { relation, impact: 'the person was told it failed although every call succeeded at HTTP level; they may retry and create a duplicate (not verified)', next: `check whether the operation took effect (the record exists) ${noResubmit}: HTTP 2xx alone does not prove it, and a second submission may create the duplicate` };
    case 'PARTIAL-SUCCESS':
      return { relation, impact: 'part of the operation was kept and part was not: data may be inconsistent (not verified)', next: `check which parts were saved ${noResubmit}` };
    case 'DUPLICATE-SUBMIT':
      return { relation, impact: 'the same submission was sent more than once: it may have created duplicates (not verified)', next: `check for duplicate records ${noResubmit}` };
    case 'ENVELOPE-ERROR':
      return { relation, impact: 'the server answered 2xx but its result says the operation failed; the page may show success anyway (not verified)', next: 'check the resulting state without submitting again; if this envelope is how the endpoint reports failure, add a businessRules entry so it is judged exactly' };
    case 'KEYED-RETRY':
      return { relation, impact: 'the client retried with one idempotency key; that is safe only if the backend honours the key (not verified)', next: `check that only one record or charge exists ${noResubmit}` };
    case 'RAW-DOCUMENT':
      // the fact: the window shows data, not a page. Why is not known: the two usual causes are named as possibilities
      return /was a page/.test(f.actual ?? '')
        ? { relation, impact: 'a person who comes back to this address sees data in place of the page: possibly the browser kept the data answer of an address that serves both a page and data, told apart only by a request header (not verified)', next: 'go back and open the address again with a goto step: if the page comes then, compare the two answers in evidence {view:"network"} (a Vary header that names the request header is what keeps a browser from mixing them)' }
        : { relation, impact: `a person who does this sees data in place of the application${write ? ', and whether the submission took effect is not shown' : ''}: possibly the browser sent a form or followed a link that the page's script should have handled (the script was not ready or failed), or the control points at a data address (not verified)`, next: `go back with a back step and look at the page as it is then${write ? '; check the resulting state there, ' + noResubmit : ''}. If it only happens when the control is used right after the page loads, the script was not ready: say so, it is the finding` };
    case 'DEAD-CLICK':
      return { relation, impact: 'the control did nothing visible; it may be broken, or it may need a precondition', next: 'check in a snapshot whether the control is disabled or waits for a precondition (a selection, a required field); do not click it again to find out' };
    case 'DEAD-SUBMIT':
      return { relation, impact: 'a person who filled the form cannot tell whether it was sent; the submission may be broken, or refused without a message', next: 'look at the form in a snapshot or a screenshot for a field that is refused without words (a missing required value, a highlight); do not submit it again to find out' };
    case 'STUCK-LOADING':
      return { relation, impact: 'the page still shows it is loading although its calls finished; the person may wait forever', next: 'if it matters, take one snapshot to see whether the indicator has cleared' };
    case 'BROKEN-IMAGE':
      if (f.actual === NO_SOURCE) return { relation, impact: 'the page shows an image slot with no source; the person sees a gap or a broken-image icon', next: 'take a screenshot to see where the empty image is' };
      return { relation, impact: 'an image could not be shown although it arrived (wrong type or corrupt file)', next: 'open evidence {view:"network"} for the image URL and check its content type' };
    case 'STATE-INVARIANT':
      return { relation, impact: 'the page did not show what the configured rule expects after this response', next: 'take a snapshot and compare it with the rule in .fastqa/config.json' };
    case 'BUSINESS-ERROR':
      return { relation, impact: 'the response broke a configured business rule although its status looked fine; the operation may not have taken effect (not verified)', next: `the field and its value are in the finding; check the resulting state ${noResubmit} (${ev(true)} shows the sanitized response)` };
    case 'PERF-SLOW': case 'PERF-BASELINE':
      return write
        ? { relation, impact: 'a response took longer than its limit; one slow sample can be noise', next: 'compare with a recorded baseline for this endpoint before reporting it; do not repeat the write to measure it' }
        : { relation, impact: 'a response took longer than its limit; one slow sample can be noise', next: 'compare with more samples of the same read (a recorded baseline, or --repeat of a read-only flow) before reporting it' };
    case 'PERF-CALLS':
      return { relation, impact: 'one action sent the same call more often than the configured limit: extra load, or a loop (not verified)', next: `see in ${ev()} which calls repeated and whether the action itself starts them` };
    // contract findings: expected and actual come from the contract and the response headers, never from body values
    // (the finding line already says what does not match; the explanation adds what it may mean and what to compare)
    case 'CONTRACT-STATUS':
      return { relation, impact: 'a client written against the contract may mishandle this status (not verified)', next: `compare it with the documented ${f.expected?.startsWith('one of ') ? `statuses (${clip(f.expected.slice(7).replace(/ \(documented for [^)]*\)$/, ''))})` : 'responses'} and with what this step should produce${write ? `, ${noResubmit}` : ''}` };
    case 'CONTRACT-MEDIA':
      return { relation, impact: 'often an error page instead of the resource; a client may fail to read it (not verified)', next: `compare ${f.actual ? `the received ${clip(f.actual)}` : 'the received type'} with the documented ${clip(f.expected?.replace(/^one of /, '')) ?? 'types'}: the header is enough, no body needs to be read` };
    case 'CONTRACT-SCHEMA':
      return { relation, impact: 'code that relies on these fields may misbehave, even if the step looked successful (not verified)', next: `compare the paths and types with the documented schema; ${ev()} lists every violation${write ? ` (${noResubmit})` : ''}` };
    default:
      return { relation, impact: 'a configured rule did not hold for this response (not verified further)', next: `read the details in ${ev()}` };
  }
}

const clip = (s?: string) => (s === undefined ? undefined : s.length > 90 ? s.slice(0, 89) + '…' : s);
