# Customer ordering accessibility verification (issue #35)

This change targets WCAG 2.2 AA for menu browsing, customization, cart,
checkout, and their shared controls. It is **not** a declaration that every
WCAG criterion has been independently certified.

## Automated checks

Run the existing quality workflow:

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

The `tests/unit/customer-accessibility-contract.test.ts` regression suite
inspects the shipped component source for skip navigation, current page state,
semantic control states, inline error association, live announcements, and
focus/keyboard semantics. These static guards complement but **do not replace**
DOM-based axe-core and real browser testing.

Shared inputs and selects now expose `aria-invalid`, link their error/hint
messages with `aria-describedby`, and use their corresponding field IDs.
Critical order submission failures appear inline and receive focus, rather
than disappearing in a temporary toast. The customization dialog uses
Radix Dialog's focus trapping, Escape support and return focus behavior;
its required group validation appears in a focusable alert. Selected filters,
option toggles, and payment choices explicitly expose `aria-pressed`.

## Manual verification checklist

Use a real restaurant with a valid table session, sample recipes with
required and optional customizations, an unavailable dish, and cash and UPI
payment options. Record browser/OS/screen reader versions and screenshots
for any bugs.

- **Keyboard only:** Tab, Shift+Tab, Enter, Space, and Escape through header,
  menu search and filters, dish cards, customization modal, cart, and payment.
  Verify no keyboard trap, a visible focus indicator, sensible order, and
  skip-to-main navigation. Verify modal focus returns to the triggering control
  on close, cancel and Escape.
- **Screen readers:** NVDA/Firefox or NVDA/Chrome on Windows, VoiceOver/Safari
  on macOS/iOS and TalkBack/Chrome on Android, where available. Check menu
  item labels, dietary text, option pressed states, required group names,
  quantity changes, cart totals, payment selection, inline errors, and
  successful order confirmation. Avoid duplicate announcements for dish
  images whose names appear beside them.
- **Validation:** Submit an item with no required option, exceed an addon
  selection cap and submit an order rejected by the API. Confirm the
  customization or checkout error is announced, focus is moved to the error,
  and retry works without clearing session/cart state.
- **Zoom/reflow:** Check desktop zoom at 200% and 400%, browser text-only
  resizing, and effective 320 CSS px width. Verify no clipping of actionable
  content and no horizontal scrolling needed to reach quantity and checkout
  controls (except deliberate horizontally scrollable category menus).
- **Contrast:** Measure actual foreground/background colors with an
  independent WCAG contrast tool; check normal text >= 4.5:1, large text
  >= 3:1, and essential UI boundaries/focus indicators >= 3:1.
  Measure disabled items separately according to applicable exceptions.
- **Pointer and motion:** Ensure practical targets remain available at small
  widths; verify reduced-motion preference and that focus isn't hidden beneath
  sticky navigation or sticky cart call-to-action.
- **Regression:** Confirm server-side price validation, mandatory
  customization choices, addon selection limits, max quantity, payment
  selection, and cart persistence all behave exactly as before.

These browser/screen-reader checks are **not performed by GitHub CI**.
Do not mark the issue fully verified until there is real device/browser
evidence. For a full automated runtime audit, adding Playwright plus
`@axe-core/playwright` would be a useful follow-on; source-level guards
alone cannot prove WCAG 2.2 AA compliance.
