# Firefox Mod Blur integration notes

Midori's Blur modules are a selective adaptation of
[Firefox-Mod-Blur](https://github.com/datguypiko/Firefox-Mod-Blur), not a
verbatim import.

- Audited snapshot: [`5eb3116f9c72941580dde5e7e1c6cd2a1f922727`](https://github.com/datguypiko/Firefox-Mod-Blur/commit/5eb3116f9c72941580dde5e7e1c6cd2a1f922727)
- Snapshot date: 2026-11-25
- Compatibility audit date: 2026-11-29
- Upstream documented test target: Firefox 159.0.1
- Midori source target during this audit: Firefox 161.0
- Previous reference: [`c34ddbaac4f16e2b9bcbaaf0ebfe146e20fc5492`](https://github.com/datguypiko/Firefox-Mod-Blur/commit/c34ddbaac4f16e2b9bcbaaf0ebfe146e20fc5492) (Firefox 159)
- Earlier reference: `8860f7d38cf6ea1f0eea58bee521cfd5cf897c27` (Firefox 152)

The [cumulative comparison](https://github.com/datguypiko/Firefox-Mod-Blur/compare/c34ddbaac4f16e2b9bcbaaf0ebfe146e20fc5492...5eb3116f9c72941580dde5e7e1c6cd2a1f922727)
contains 25 commits and changes 20 files. This remains a selective adaptation;
updating the reference does not imply that every upstream optional mod is
implemented in Midori.

## November 2026 readoption

| Upstream change | Midori adaptation |
| --- | --- |
| Main-menu and Sync identity selectors | Blur account text in signed-in, login-failed, and unverified states, including the current `PanelUI-fxa` email labels. Keep sign-in actions and status indicators readable. Reveal text on pointer hover or keyboard focus within its owning control. Retain the older explicit email selectors. |
| Identity privacy in Midori Sync | Apply the existing `midori.modblur.privacy.blurIdentity` preference to Midori's account identity and signed-in greeting. Reveal both when the Sync header is hovered or contains keyboard focus. |
| Main-menu tab-groups icon | Add `chrome://browser/skin/tabs.svg` to the native `#appMenu-tab-groups-button` under the existing main-menu-icons preference. |
| Shared tab/bookmark auto-hide timing | Use the same motion duration and hide delay when both existing options are enabled. Reveal tabs immediately, then reveal bookmarks after the tab entrance duration. Derive the collapse distance from Midori's tab-height and padding tokens, since native tab metrics are overridden inside `#tabbrowser-tabs`. |
| Bookmark popout interaction | Preserve the existing absolute overlay, touch padding, focus, and drag handling; also keep it open for a bookmark's open descendant menu. The separate push-content variant is not exposed by Midori. |
| Private/Nova bookmark colors | Already mapped through Midori's adaptive `--pf-sidebar-bgcolor` and `--pf-text-color`, including lightweight themes. Preserve those tokens and the explicit transparent-bookmarks option. |
| Search focus outlines | Extend the existing focus-outline option to the secondary `.urlbar` and focused popover input containers. Honor `suppress-focus-border`. Keep native focus feedback when the option is off. |
| Search text alignment | Already targets `#urlbar-input` with logical start/center alignment. No selector migration is required. |
| Borderless/transparent search and hover-only dots | These standalone variants have no corresponding Midori option. Preserve native popover surfaces and Midori's existing action-button behavior. |
| Split-view tab separator ancestry | Target the actual child `.tab-stack` for inactive split-view tabs, in horizontal and vertical layouts. Preserve native separators in forced colors. |
| Content-area edge lines | Remove the decorative block-start and inline-start borders on browser containers. Preserve the split-view resize control, focus outlines, shadows, and forced-colors borders. |
| Standalone tab separators | Midori does not install this optional stylesheet, so the upstream direct-child selector change has no local consumer. |
| Account-label replacement | Midori has no replacement-label option. Keep account text and localization intact while updating the existing blur behavior. |
| Private-page Spill rendering | The upstream fix targets `about:privatebrowsing`; Midori's Spill rules target browser chrome and its bundled extension New Tab. No overlapping private-page image rules are installed. |
| New Tab cleanup, README, and installation instructions | The remaining New Tab changes are formatting. Keep Midori's scoped extension stylesheet, namespaced preferences, and preference migrations. |

Source review used the upstream comparison, the current Firefox selectors, and
Midori's theme and Sync implementations.

## Validation on 2026-11-29

Rebuilt the UI resources with `python3.11 ./mach build faster` from `engine/`.
The build completed, and the packaged `browser-shared.css` contains the updated
rules. A disposable headless Linux profile running Gecko 161.0 passed 137
computed-style assertions across Nova/Proton and Jade/Midnight combinations.

The harness opens the actual application menu, then checks account, secondary
search-bar, split-tab, and bookmark-menu fixtures in the real browser chrome
document using its packaged author styles. It verifies identity-only blur,
keyboard reveal, signed-out labels, preference disabling, popover focus,
suppressed-focus behavior, split-tab borders, shared auto-hide timing, reduced
motion, and bookmark visibility while descendant menus are open. Native browser
container borders are also checked. The initial tab-groups icon check uses a
fixture; the follow-up below also confirms the native button after waiting for
the lazily populated application menu's `popupshown` event.
No upstream stylesheet is injected and no personal profile is opened.

The existing `tests/theme-adaptive-popups.test.mjs` and
`tests/midori-service-lifecycle.test.mjs` also pass. `git diff --check` is clean.
Native Windows/macOS rendering, pointer animation appearance, and forced-colors
rendering were not exercised in this Linux headless run.

Local reproducible evidence is in `artifacts/modblur-5eb3116f/`:
`check-integration.py`, `check-integration.js`, `build-faster.log`,
`integration.log`, and `integration-results.json`. The older validation below
applies only to the previous snapshot.

## Menu and grouping follow-up on 2026-11-29

The main menu's native enter, exit, and fade durations are zeroed on
`#appMenu-popup`. This removes the translucent opening/closing phase visible in
the reported screencast while preserving subview navigation and other panels'
motion settings.

Tab backgrounds inherit Gecko's drag-group color again, and ordinary hover no
longer overrides a grouping destination. Group labels use the native group
palette and expanded/collapsed treatments instead of Midori's nearly transparent
fill and generic text color. Nova labels adjust their background by four percent
toward black in light mode or white in dark mode to retain readable contrast.

After rebuilding the UI, a separate headless Gecko 161.0 run passed 312 checks
across Nova/Proton and Jade/Midnight. It creates real blue, red, and green tab
groups, checks expanded/collapsed label contrast and group lines, and simulates
the native drag-target and hover states. The minimum measured expanded-label
contrast is 4.75:1. The native main menu is opened and closed 48 times with panel
blur on/off and calm/expressive/off motion; opacity samples have no intermediate
fade values, and opening/closing transition durations are zero. The native
tab-groups menu button is present after `popupshown`.

The previous 137 integration checks and both existing unit-test files still
pass. Evidence and the reproducible harness are in
`artifacts/modblur-menu-groups/`: `before.json`, `check-integration.py`,
`check-integration.js`, `build-faster.log`, `integration-results.json`,
`integration.log`, and `previous-integration.log`. The screencast's exact desktop
compositor and physical pointer drag were not replayed by this headless run.

## Firefox 159 compatibility decisions

| Upstream change | Midori adaptation |
| --- | --- |
| Toolbar/toolbox color variable names | Already uses `--toolbar-background-color` and `--toolbox-background-color`; retain the existing legacy alias for consumers that still need it. |
| Search result hover and selection variables | Already uses lowercase `--urlbarview-*` variables and Midori theme colors. |
| Search result rounding variable | Define `--urlbarview-row-border-radius` from Midori's existing search-result radius, including nested Nova result surfaces. |
| Logical menu item padding | Split Midori density into block/inline tokens, wire them to `--menuitem-padding-block` / `--menuitem-padding-inline` and panel equivalents, and retain the compound compatibility token. |
| Panel separator variable rename | No obsolete separator-padding override exists in Midori; retain native spacing. |
| Result button ancestry and `aria-expanded` | Midori has no outdated button override; preserve Firefox's current hover, keyboard-selection, and expanded-menu behavior. |
| Loading icon variable rename | Midori does not override the retired loading-fill variable; retain native loading feedback. |
| Tracker-count feature gates | Midori's compact-identity rules already preserve active tracking/security indicators without depending on the retired gate; do not copy upstream hiding rules. |
| Invalid nested `var()` fallbacks | The affected upstream declarations are not present in Midori. |
| Removed Acrylic import | Midori has no such import; its explicitly selected Acrylic option remains an independent Midori extension. |

The changed rules are shared across Linux, Windows, and macOS. Native Windows
and macOS rendering still requires validation on those operating systems.

## Previous snapshot validation on 2026-10-30

This historical validation applies to `c34ddbaac4f16e2b9bcbaaf0ebfe146e20fc5492`
on Firefox 159, not the November readoption on Firefox 161.

Rebuilt the browser UI resources with `python3.11 ./mach build faster` from
`engine/`, then exercised the packaged styles in the local Midori binary with
Gecko 159.0 and a disposable headless Linux profile. No upstream stylesheet
was registered in the browser and no personal profile was opened.

The integration passed 159 assertions across 12 combinations of Nova/Proton,
Jade/Midnight, and compact/balanced/comfortable density. It opens native context
menus and the real application menu, queries a synthetic Places entry in the
real address bar, and checks computed padding, result rounding, selected/hover
color tokens, expanded result-button visibility, reduced motion, and reduced
transparency. The application menu is checked with and without Midori's custom
menu icons; its intentional 10px icon-mode inline spacing is preserved.

Local evidence and the reproducible harness are in
`artifacts/modblur-c34ddbaa/`: `build-faster.log`, `check-integration.py`,
`integration.log`, and `integration-results.json`. These are local audit
artifacts, not an additional unit-test suite.

The browser chrome implementation maps upstream behavior to namespaced
`midori.modblur.*` preferences and current Midori/Firefox selectors. Security
warnings, active permissions, keyboard focus, high-contrast rendering, reduced
motion, and reduced transparency take precedence over decorative hiding or
blur.

The bundled `noise-512x512.png`, `spill.svg`, and `spill-light.svg` assets were
verified against the previous reference. The cumulative upstream comparison
does not modify those assets. The New Tab variants
`spill-main.svg` and `spill-main-light.svg` preserve the audited snapshot's
geometry and colors. Grain and Acrylic controls are Midori extensions; the
upstream snapshot contains the noise asset but does not enable it from its CSS.

New Tab styles are packaged as `resource:///modules/midori-newtab-modblur.css`
and registered as a privileged user sheet. `scripts/download-addons.sh` marks
only the bundled Midori New Tab document, while the stylesheet also restricts
itself to `moz-extension://` URLs. This is required because `-moz-pref()` is not
enabled in a normal extension author sheet. The rules target stable semantic
classes including `speed-dial-*`, `bookmark-grid`, and `widget-card__surface`;
tests must be updated if the add-on changes those class contracts.

Panel blur intentionally follows upstream's supported-popup allow-list and
disables popup entrance animation to avoid exposing the compositor's gray
paint phase. Wallpaper blur uses a pseudo-element backdrop rather than
filtering and scaling the image itself.

The audited upstream snapshot has no `LICENSE` or `COPYING` file. Do not label
this adaptation as an exact or relicensed copy, and confirm distribution terms
with the upstream author before importing substantial blocks verbatim.
