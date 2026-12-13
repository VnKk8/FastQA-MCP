/**
 * The first line of a Playwright error, without the name of the call that failed, the same on every runtime.
 * Playwright starts its errors with that name, which it takes from the stack: `locator.click: Timeout 300ms exceeded.`
 * on Node. Bun's stack frames carry no class name, so there it says `click: Timeout 300ms exceeded.`, and a `press` of
 * the keyboard and one of a locator read alike. The step that failed names the call in its own label, so both forms are
 * left out: `object.method: ` for any Playwright object, and a bare `method: ` when the word is a Playwright method.
 * Anything else that ends in a colon (an error class, a word of the message) stays.
 */
const OBJECTS = 'locator|elementHandle|page|frame|frameLocator|browserContext|browser|context|keyboard|mouse|touchscreen|request|response|route|dialog|download|worker|video|tracing|clock|coverage|accessibility';
/** Methods of Page, Frame, Locator, ElementHandle, Keyboard, Mouse and BrowserContext that can fail with an error. */
const METHODS = new Set(`
  click dblclick tap hover fill type press pressSequentially check uncheck setChecked selectOption selectText setInputFiles
  focus blur clear dragTo dispatchEvent scrollIntoViewIfNeeded waitFor waitForElementState waitForSelector innerText
  innerHTML textContent inputValue getAttribute isVisible isHidden isEnabled isDisabled isEditable isChecked boundingBox
  screenshot evaluate evaluateAll evaluateHandle count all allInnerTexts allTextContents ariaSnapshot highlight
  elementHandle elementHandles contentFrame ownerFrame
  goto reload goBack goForward waitForURL waitForLoadState waitForNavigation waitForEvent waitForRequest waitForResponse
  waitForFunction waitForTimeout setContent content title bringToFront close emulateMedia setViewportSize addInitScript
  addScriptTag addStyleTag exposeBinding exposeFunction route unroute routeFromHAR pdf pause frameElement
  down up insertText move wheel
  newPage newContext cookies addCookies clearCookies grantPermissions clearPermissions setGeolocation storageState
  setExtraHTTPHeaders setOffline
`.trim().split(/\s+/));
const PREFIX = new RegExp(`^(?:(?:${OBJECTS})\\.([A-Za-z$]+)|([A-Za-z$]+)): `);

export function pwFirstLine(e: unknown): string {
  const line = String((e as Error)?.message ?? e).split('\n')[0];
  const m = PREFIX.exec(line);
  if (!m) return line;
  // object.method: always a call name; a bare word: only a method's name
  if (m[1] !== undefined || METHODS.has(m[2])) return line.slice(m[0].length);
  return line;
}
