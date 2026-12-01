// Shared contracts of the observation, correlation and quality layers.
// Observations are facts. Associations state how an observation relates to an action and how sure that is.
// Findings are derived candidates: they never claim a confirmed product defect.
export const SEVERITIES = ['info', 'low', 'medium', 'high'];
const RANK = { info: 0, low: 1, medium: 2, high: 3 };
/** position in SEVERITIES (-1 when unknown), as a lookup: it runs in every sort of findings */
export const sevRank = (s) => (Object.hasOwn(RANK, s) ? RANK[s] : -1);
