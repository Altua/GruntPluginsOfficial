---
name: grunt-html
description: Build self-contained, interactive HTML reports from Grunt charts and tables, using the Grunt MCP server, exact-size SVG snapshots, hover/keyboard value inspection, one-click chart updates and durable HTML saves. Use for HTML reports, dashboards and offline report files with Grunt assets. Requires a signed-in Grunt MCP connection, which the skill checks first.
---

# Grunt HTML reports

Use the **Grunt** MCP server to create the charts and tables, then assemble the
report with the bundled CLI, `node "<skill-dir>/scripts/report.mjs"`. In the
commands in this skill, `<skill-dir>` stands for the absolute path of the folder
that contains this SKILL.md; replace it yourself, because it is not an
environment variable. The CLI is not a script in the user's project. Read
[PACKAGED.md](PACKAGED.md) for setup and the trusted origins, and
[RUNTIME.md](RUNTIME.md) for the full runtime reference.

The managed report assembler handles ordinary HTML/SVG. It keeps author
layout/source and original SVG snapshots, discovers representations through
permanent asset manifests, and provides **Save updated HTML**. React is not
required. Request interaction data for explorable charts and tables.

The managed report format supports static author HTML, inline CSS, embedded
raster images, and explicit chart slots. Do not promise round-trip support for
arbitrary scripts, widgets, or hand-edited rendered SVG. Preserve the user's
original file during import.

## Before you start: check the Grunt connection

Do this before planning, installing anything or writing files. The plugin brings
no Grunt server of its own: the skill works through the Grunt connector that is
connected in this session, normally the organization's connector, called just
"Grunt". It can be Grunt's cloud service or a Grunt the organization runs itself,
and each user signs in with their own Grunt account. Work with the Grunt that is
connected. Never add, suggest or switch to another server address on your own.

1. **Find the Grunt tools.** Look for tools whose names are, or end with,
   `create_or_update_bar_chart`, `create_asset_link` and `get_rendering_fonts`.
   Apps add their own prefixes to MCP tool names, and a connector can have
   another name than "Grunt", so match the end of the name, not the server's
   name. If your app loads tools on demand or lets you search for tools, search
   for `create_asset_link` before deciding the tools are missing.
2. **Confirm the sign-in.** Call `get_rendering_fonts` once with no arguments. It
   only reads; it creates and changes nothing.
   - A list of font names: you are connected. Keep the list for choosing fonts.
   - An authentication error (for example 401, 403, "unauthorized", "sign in" or
     an expired token): you are not signed in to that connector. If step 1 found
     another Grunt connector, check it the same way; if none is signed in, go to
     step 3.
   - Any other error: try once more. If it fails again, tell the user that Grunt
     is not responding, quote the error, and stop.
3. **If the tools are missing or you are not signed in, stop.** Do not draw the
   charts another way, write placeholder images, install dependencies or go on
   to later steps. Tell the user:
   - Grunt isn't connected in this session.
   - To connect, they turn on their organization's Grunt connector in their
     app's connector or MCP settings and sign in with their Grunt account. If
     their organization has no Grunt connector yet, an administrator adds one
     with the address of the Grunt the organization uses. If you know the exact
     steps for the app you are running in, give them; [CONNECT.md](CONNECT.md)
     lists some.
   - They should tell you when they are done.

   You cannot complete the sign-in yourself. Never ask the user for a password,
   token, code or callback URL.
4. **When the user says they are done,** repeat steps 1 and 2 once. If the tools
   still don't appear, tell the user that the app may need to reload its MCP
   servers (a new session or an app restart), and stop. Do not keep checking.

An app can list more than one Grunt connector, for example one for Grunt's cloud
service and one for a Grunt the organization runs itself or a test environment.
Each is a separate Grunt with its own assets. Use the one the user names. If
they name none, use the one that is signed in; if several are signed in, use the
one called just "Grunt", and if that does not settle it, ask. Do not ask the
user to sign in to another while one works. Then use only that connector for the
whole deliverable, so every asset is created, linked and updated in the same
Grunt, and tell the user which one you used when there was a choice. Asset links
come from that Grunt's own asset address, which is not always the cloud
service's; the steps below say when to ask the user about it.
[CONNECT.md](CONNECT.md) lists the steps to connect in each app.

## Size the layout before requesting charts

Determine each chart's actual content rectangle in CSS pixels first, after page
padding, grid gaps, card padding and borders, headings and legends. Request that
width and height from Grunt. For example, a two-column report with 1,040 px of
content, a 24 px gap, 28 px card padding and 1 px borders has 450 px per chart,
not a 1,040 px chart to shrink afterward. Put those dimensions in the
placement's `render` request.

Do not use a full-page render as the half-page chart by reducing CSS width,
changing viewBox, scaling an SVG group or shrinking its fonts. Grunt must lay out
the chart at the intended size so labels, ticks, legends and mark spacing adapt.
Do not enlarge a compact chart for an expanded view either: request a separate
detail render.

**Units.** Grunt lays a chart out in points, and a page shows one point as 4/3
CSS px: an 800 × 450 px request is a 600 × 337.5 pt layout. Labels, lines and
margins are set in points and keep their size whatever the box. A default label
is 11 pt, about 15 px on the page, in a 340 px chart as in a 1,040 px one. So a
smaller box is a tighter chart with the same type, never a smaller copy: look at
a small render for wrapped labels and a crowded legend before you use it. When
the manifest has them, `layoutPt` is the box in points that a request was laid
out in, and `ownSizePt` is the size the chart was made for.

**Responsive reports.** The runtime fits each SVG to its slot width, so a wide
render on a phone becomes unreadably small. Give each breakpoint its own slot and
placement that share the same binding, and show one per breakpoint:

```html
<figure class="wide" data-grunt-slot="revenue"></figure>
<figure class="narrow" data-grunt-slot="revenue-narrow"></figure>
```

```css
.narrow { display: none; }
@media (max-width: 760px) { .wide { display: none; } .narrow { display: block; } }
```

A placement can scroll sideways instead of shrinking, which suits a dense table
better than tiny type: give it `"fit": "scroll"`, and it stays at its render
width inside its slot. The slot needs a width of its own for that: a block
element, or a grid or flex item with `min-width: 0`. A slot that shrinks to its
content has nothing to scroll in. The default, `"fit": "zoom"`, shrinks the
chart to the slot.

Check narrow renders for colliding data labels; when labels collide, use a
separate asset with fewer labels or another orientation for the narrow layout.

Verify a representative wide and narrow render at their intended display sizes
before rendering the complete set. PowerPoint follows the same principle using its
final slide rectangle (see the `grunt-pptx` skill).

For stacked bar and column charts, explicitly set `settings.seriesLabels.visible`
to `false` when showing a value axis or a legend. Series-name labels default to
visible and can overlap the axis or repeat the legend. This is separate from
`segmentLabels` (individual values) and `totalLabels` (stack totals); choose those
independently for the reading task.

## Prepare assets

1. Create/update the requested Grunt assets using MCP. Retain each `assetId`,
   concrete `assetCommit`, permanent view `assetUrl`, and nonsecret `linkId`.
   Creation returns a view link. Updates return only a new commit: call
   `create_asset_link` (`permission: "view"`) to get a link pinned to it.
2. Reuse a gallery asset project for organization when that capability is
   available. Its project ID is separate from the report ID and is not report
   storage or publication authority.
3. Keep view and edit grants separate. Default reports use genuine view links;
   owner editing happens in Grunt. Only use `mode: "draft"` with an explicit edit
   grant for a private editable working copy. Possession of that draft grants
   editing of the shared asset. An edit is not an implicit independent copy.

Do not print capability URLs/tokens in diagnostics, comments, or visible report
text. They belong only in the configuration file, the managed link records and
the permanent SVG carriers.

## Assemble

Write static author HTML containing empty named slots, for example:

```html
<figure class="chart-wide" data-grunt-slot="prices"></figure>
```

Reset the default `figure` margin in the report CSS. Then write a JSON
configuration file with a file-writing tool, not a shell command (keep capability
URLs out of command-line arguments and logs):

```json
{
  "template": "report-template.html",
  "mode": "linked-view",
  "bindings": {
    "prices": {
      "assetId": "<asset ID>",
      "commit": "<concrete commit>",
      "view": { "source": "<permanent view assetUrl>", "linkId": "<link ID>" },
      "policy": "pinned"
    }
  },
  "placements": {
    "prices": {
      "bindingId": "prices",
      "render": { "width": 800, "height": 450 },
      "alt": "US steel prices",
      "interaction": true,
      "controls": { "edit": true, "refresh": true }
    }
  },
  "config": {
    "assetOrigins": ["https://assets.grunt.io"],
    "deliveryOrigins": ["https://assets.grunt.io"],
    "editorOrigin": "https://app.grunt.io"
  }
}
```

The `config` origins above are those of Grunt's cloud service. When the
`assetUrl` is on another origin, as with a Grunt the organization runs itself or
a test environment, use that Grunt's origins instead;
[PACKAGED.md](PACKAGED.md) says how to get them.

Placements are keyed by slot name. Several placements can share one binding (for
example wide and narrow layouts). Run:

```sh
node "<skill-dir>/scripts/report.mjs" assemble report.json report.html
```

Template paths resolve from the working directory. The assembler verifies view
scope, follows the manifest's opaque SVG link, validates identity/safety, and
embeds exact original snapshots plus one pinned runtime. Network requests are
paced, so a report with several charts takes a few seconds per placement. It
refuses to overwrite an existing output.

Use `"interaction": true` on placements for hover tooltips, category guides and
click/keyboard/touch selection; without it, or with `false`, the placement is a
static picture. The assembler follows the manifest's `links.export`
and `links.data` unchanged for the same commit after requesting
`interaction=data-elements` on the source manifest. The saved file retains
validated geometry and values for offline use. Values come from the renderer's
data; gaps stay gaps. If this capability is unavailable, report that limitation
and produce an explicitly static placement rather than inventing geometry from
the SVG.

## Light and dark pages

A Grunt chart is drawn for one page. Its text, axes and lines are chosen to
contrast with that page's background, series without a color of their own take
the page's theme colors, and the SVG itself is transparent. A chart drawn for a
white page is therefore unreadable on a dark one, and CSS cannot repair it.
Declare the pages the report has in `themes`, beside `bindings` and `placements`,
and the assembler asks Grunt for one drawing of every chart for each:

```json
"themes": {
  "light": { "background": "#FFFFFF" },
  "dark": {
    "background": "#0F2233",
    "colors": {
      "text1": "#F2F5F7", "background1": "#0F2233", "text2": "#C9D6DF", "background2": "#1B3145",
      "accent1": "#7FD1C7", "accent2": "#F2A65A", "accent3": "#9BB8F0",
      "accent4": "#E87D7D", "accent5": "#C5A3E8", "accent6": "#F2D974"
    }
  }
}
```

Declare both `light` and `dark` unless the user asked for one: most readers'
systems choose for them. With both, every placement holds two drawings, the
report follows the reader's system setting, and the runtime adds a **Dark mode**
button whose choice is remembered for that report. With one theme the report has
that drawing only and nothing to switch. Without `themes` the charts are drawn
for the page stored in each asset, which is white.

- `background` is the color directly behind the chart: the page, or the card when
  charts sit on cards. Use the same value as that surface's CSS color. When one
  chart sits on a different surface from the rest, give its placement
  `"background": { "dark": "#16293B" }`.
- `colors` replaces the asset's ten theme colors for that drawing; give all ten.
  Leave it out and the asset's own are used. Those were chosen for a white page,
  so a dark theme needs its own: light accents that stay apart from each other
  and from the background.
- A color set on a series, point or cell through a Grunt tool is fixed and is the
  same in every drawing. For a two-theme report leave series colors unset, so
  each theme's accents color the series in order (`accent1` first), or choose
  fixed colors that read on both backgrounds and check both drawings.

With one theme, write the page's colors plainly for that theme. With two, the
report's own CSS must follow the same switch as the charts. Define the page
colors once as custom properties, and repeat the dark values in both dark blocks:

```css
:root { --paper: #FFFFFF; --ink: #17212B; }
@media screen and (prefers-color-scheme: dark) {
  :root:not([data-grunt-theme="light"]) { --paper: #0F2233; --ink: #E6EEF2; }
}
@media screen {
  :root[data-grunt-theme="dark"] { --paper: #0F2233; --ink: #E6EEF2; }
}
body { background: var(--paper); color: var(--ink); }
```

The first dark block follows the system setting, also before the runtime has run
and where scripts are off. The second is the reader's choice: the runtime sets
`data-grunt-theme` to `light` or `dark` on the root element. `screen` keeps print
light, where a two-theme report shows its light drawings. Do not write a script
or a second switch; set colors only through these blocks, so page and charts
change together.

Each theme costs one more drawing per placement, so assembly takes about twice as
long, and both drawings count toward the report's size limits.

If assembly stops with "The Grunt service did not draw a chart for the page a
theme asks for", that Grunt does not support themes yet. Remove `themes` and any
placement `background`, write the page's CSS for light only (no dark blocks, or
the page turns dark behind charts drawn for white), deliver that report, and tell
the user that dark mode needs a newer Grunt service.

## Verify

Serve the report from a local HTTP server (for example `python -m http.server`
bound to 127.0.0.1) and open it in a browser; some preview panes render local
files as static snapshots without scripts. Check that:

- every slot shows its SVG at its native render width and no console errors appear;
- hover and keyboard focus show value tooltips, and Escape dismisses them;
- the layout has no horizontal page scroll at the narrowest intended width;
- with two themes, **Dark mode** changes the page and every chart together, and
  in each mode all series, labels, the tooltip and a selected mark read clearly
  on the real background; the print preview is light;
- no capability token appears in visible text;
- **Save updated HTML** produces a file that reopens with working charts.

## Interaction and visual design

Plan the object controls alongside the chart and document theme. The runtime
provides styled **Edit chart** and compact update controls on each object;
they appear on object hover or keyboard focus. The update icon appears only when
a newer version is known, with the tooltip **Update chart to latest version**.
Touch devices without hover keep them reachable. Do not add a separate toolbar
script or CSS that hides them from keyboard or touch users. **Edit chart**
appears only when the retained manifest advertises a supported editor on the
configured trusted origin. Production manifests do not advertise one yet, so the
button stays hidden there; edit charts through the Grunt MCP tools and use the
update control or `regenerate` to adopt the new commit.

Choose `controls: {edit, refresh}` for each placement deliberately.
Keep editing available for working reports; set `edit: false` for a read-only
presentation. Enable `refresh` when readers should be able to load the latest
version of an evolving chart with one click when an update is available. Usually
disable it for historical, final or offline deliverables. Both options default to
`true`, so record the intended choice rather than relying on that default.
`checkForUpdates` is a legacy alias for `refresh`; use `refresh` in new reports.
Control visibility does not change the binding's revision policy: use
`policy: "pinned"` when the report should make no automatic startup requests.

Use the default button style or theme it through `--grunt-control-background`,
`--grunt-control-color`, `--grunt-control-border`,
`--grunt-control-hover-background`, `--grunt-control-hover-color`,
`--grunt-control-focus-ring` and `--grunt-control-radius` on a report ancestor.
Choose these colors with the document palette and keep readable contrast and a
visible focus ring. In a report with two themes, set them in the same blocks as
the page colors; the runtime has its own defaults for a dark page when you set
none. Review the buttons over the actual chart on hover and focus in each theme,
and confirm that they remain reachable on touch.
Keep the controls clear of important labels and marks. When the top of a chart
is crowded, reserve room in the document layout, for example with
`.grunt-chart-frame { padding-block-start: 64px; }`, and check that wrapped
controls also fit at the narrowest intended width. Do not move SVG content to
make room for the toolbar.

Use a restrained report palette and keep original series colors and line styles.
Grunt's default warm hover and dark teal selection are separate reading states.
Set `--grunt-interaction-accent` on the report to theme both, or override
`--grunt-interaction-hover` and `--grunt-interaction-selection` independently.
Tooltip background, text, muted text and border use `--grunt-tooltip-background`,
`--grunt-tooltip-color`, `--grunt-tooltip-muted` and `--grunt-tooltip-border`.
`--grunt-interaction-surface` is the chart paper color; a themed placement takes
it from its theme's `background`, otherwise set it yourself. These are yours to
choose. Where a themed chart sits on a dark background the built-in defaults are
a light selection outline and a light tooltip; override them per theme in the
same blocks as the page colors when the report's palette calls for something
else. Check a hovered and a selected mark and the tooltip against the actual
chart in every theme.

Use grouped category values for aligned line plots, precise mark contours for
bars/slices/cells, and a stronger persistent selection. Let the runtime own those
states and positioning. Do not write a second hover script, paint interaction
colors into the original SVG, or fabricate swatches for unknown series colors.
Keep ordinary text selection/copy working. Verify pointer, keyboard and touch
inspection, Escape/outside dismissal, viewport edges, resizing and offline reopen.

Choose legend disclosure for the chart's reading task. Use `interactionOptions`
on the placement (or in `mountInteraction`) with `legend: {mode, maxRows,
categoryIndexes, description}`. `auto` shows up to six observations, otherwise a
summary. Prefer `summary` for dense charts, scatter groups and legends whose main
purpose is identifying a series. Use `values` for short meaningful comparisons;
set `categoryIndexes` to renderer category indexes for an authored shortlist such
as opening/latest or selected milestones. `maxRows` is bounded to 1–12, and
`description` is optional plain text (240 characters). Choose deliberately; do
not expose a whole large series on hover or invent an aggregate. Full data remains
available through the report's data view. These choices persist in saved reports.

Dumbbell connector inspection should emphasize the line and both endpoints.
Use the renderer's category connector region; never infer one from two dots.
The runtime presents endpoints in source series order and a labelled signed
change when exactly two numeric endpoints have matching formats. Percentage
values use percentage-point differences. Hovering a dot still inspects that dot.

For waterfall charts, give opening/closing totals a shared theme color distinct
from movement bars. Request totals as calculated totals where appropriate and
apply point colors using the full renderer series/category indexes, including
headers. Keep that total/movement distinction across report themes.

For richer visual grids, use native Grunt table gauges, conditional fills and
fixed scales. Scope each modifier to its intended data columns/rows, excluding
headers. Keep numbers visible alongside color; explain each scale and use enough
width for labels. Do not replace native graphics with hand-drawn approximations.

Current renderer `extendedRegions` add Gantt dates, scatter legend groups,
Sankey nodes/ribbons and valuation ranges. Keep these alongside ordinary regions
in renderer paint order. Use the matching runtime to join their identities to
data; never substitute bounding-box guesses or inferred labels. Pinned Sankey
node levels can retain a label without an aggregate when an exact join is absent.

CSS interaction tokens do not change a chart's palette: that comes from the page
it was drawn for. Use `themes` for a light and a dark page (see Light and dark
pages). Both drawings come from the same commit, so their values match.

For a host page that renders Grunt SVGs itself, use the standalone
`GruntInteraction.mountInteraction` API from `dist/` and destroy its handle before
replacing an SVG. See [RUNTIME.md](RUNTIME.md) for the API.

## Revision policy

Several placements can share a binding and update together. A historical view of
the same asset must use another binding with its own commit. `pinned` makes no
automatic startup requests; `notify` checks metadata without adopting updates.
Hovering or focusing an object with updates enabled also silently checks its
manifest, throttled to once every 30 seconds, including for pinned bindings.
If no newer version is known, there is no update icon or background status message.
When a newer version is found, the icon appears with the tooltip and accessible
name **Update chart to latest version**. Clicking it rechecks, fetches, verifies
and applies the latest chart in one step.

## Editing and durable saving

After a chart is updated, the report shows the new picture and reminds the reader
to check that the report text still matches. Use **Save updated HTML** to retain
accepted changes in a new file. A manual update temporarily disables saving.
Pending editor changes are not silently included; the user can explicitly
download the current snapshot instead. Review the report text after a chart
update so that its analysis still matches the displayed values.

Verify the actual downloaded file after closing the original and reopening
offline. Check the chart, unchanged author text/layout, and permanent pinned
source. A download starting does not prove a disk write completed.

For agent regeneration, use
`node "<skill-dir>/scripts/report.mjs" regenerate old.html new.html commits.json`,
where the JSON maps binding IDs to concrete commits. Omitted bindings stay
pinned. No LLM layout recreation or live DOM serialization is needed. Do not
claim chart updates refresh prose or existing PowerPoint files; review the
report's analysis and regenerate derivatives from the chosen commit.

For distribution, `view-copy` (or a draft's **Download view copy**) verifies
separate view grants online and removes managed edit grants. `detach` (or
**Download detached copy**) removes all managed capability links, including SVG
carriers, leaving a static offline report. Neither action automatically revokes
the author's working grant. These guarantees cover this managed profile, not
arbitrary secrets encoded in imported content.

Hosted publishing and selected-file overwrite are separate integrations. Keep
untrusted authored HTML in its existing sandbox; never give its scripts account
credentials or an arbitrary authenticated fetch proxy.
