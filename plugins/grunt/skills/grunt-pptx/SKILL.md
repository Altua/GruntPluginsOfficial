---
name: grunt-pptx
description: For agents that build PowerPoint (.pptx) files programmatically, outside PowerPoint. Inserts Grunt charts and tables, and Grunt agendas (chapter divider slides and a table of contents), into .pptx files as native Grunt objects, using the Grunt MCP server, permanent edit links, exact-placement downloads, batch slide assembly and rendered-deck checks. Not for use inside PowerPoint (Claude for PowerPoint, or any host with Grunt's deck_* tools), where the grunt-powerpoint skill applies. Requires a signed-in Grunt MCP connection, which the skill checks first.
---

# Grunt charts and tables in .pptx files

This skill is for agents that build .pptx files with code, outside PowerPoint.
Inside PowerPoint (Claude for PowerPoint, or any host with Grunt's `deck_*` tools),
use the `grunt-powerpoint` skill instead.

Every Grunt chart or table in a deck is a vector SVG picture (with a PNG fallback)
tagged with its Grunt asset ID, pinned commit and permanent edit link. By default
each one also carries the Grunt add-in's own object tags, so the deck opens like
one the add-in saved: nothing is downloaded on first open, so large decks do not
freeze, the deck works offline, and every Grunt add-in user can edit the charts
without the `FetchWebAssetsOnLoad` flag. Naming the destination slide when
downloading (workflow step 5) helps the add-in reuse the drawing. A Grunt agenda
is still redrawn on first open. When the server offers
no native placement, use the [SVG fallback](#svg-fallback). Without the add-in
every object is a static picture. Do not claim native editing unless you tested
it in the add-in.

A Grunt agenda (chapter divider slides and a table of contents that Grunt keeps
up to date) is not an asset and has its own steps: see [Agendas](#agendas).

The helpers live in this skill's `scripts/` folder. In the commands below,
`<skill-dir>` stands for the absolute path of the folder that contains this
SKILL.md; replace it yourself, because it is not an environment variable. Keep
the user's working files (downloads, manifests, decks) in their own directory,
never in the skill or plugin folder.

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

## One-time setup

The helpers need Python 3.10+ and the packages in `requirements.txt`, pinned to
the versions they are tested with. Check whether your Python has them:

```sh
python -c "import pptx, lxml, resvg_py, pypdfium2"
```

If it does not, create a virtual environment in the user's working folder, not
in the skill folder, and install them there (about 40 MB):

```sh
python -m venv .grunt-venv
.grunt-venv/bin/python -m pip install -r "<skill-dir>/requirements.txt"
```

On Windows the interpreter is `.grunt-venv\Scripts\python.exe`. Use it wherever
the commands below say `python`. The helpers also run under `python -I`.

`resvg-py` renders each picture's PNG fallback, and `pypdfium2` turns a
LibreOffice render into PNG pages.

On Windows, `render_deck.py` renders the deck with the user's PowerPoint, the
renderer the recipient uses. It opens the deck read-only without a window, loads
the user's add-ins (Grunt included), and leaves a PowerPoint the user already
has open, and their presentations, as they were. Without PowerPoint (on macOS,
on Linux, or when PowerPoint cannot be started) it falls back to LibreOffice, a
large separate install: ask the user before installing it
(`winget install TheDocumentFoundation.LibreOffice`,
`brew install --cask libreoffice` or `sudo apt-get install libreoffice-impress`).
Do not add LibreOffice's program folder to `PATH`, because it has its own
`python`; pass `--soffice` when the helper does not find it. With neither, skip
`render_deck.py` and tell the user the slides were not rendered.

## Workflow

1. **Plan each placement first.** Decide every asset's final slide rectangle in
   inches (a 16:9 slide is 13.333 × 7.5 in). Positions and sizes in CSS pixels
   are inches × 96, rounded: a 7.5 × 4.6 in chart 0.6 in from the left and 1.7 in
   from the top is `x=58&y=163&width=720&height=442`. A table across a
   widescreen slide is about 12.1 in (1162 px) wide. Grunt lays the asset out
   in points, and one of them is one point on the slide: a 720 px request is a
   540 pt layout. Labels, lines and margins are set in points and keep their
   size whatever the rectangle, 11 pt for a default label, like the text
   beside them on the slide. A smaller rectangle is a tighter chart with the
   same type, so give a chart with a legend room for both.
2. **Create the assets** with the Grunt MCP `create_or_update_*` tools. Keep each
   `assetId` and the latest `assetCommit`. When the values come from an Excel
   workbook of the user's, connect the asset to it, whether or not the user
   asks: see [Excel workbooks](#excel-workbooks-on-the-users-computer).
3. **Mint one edit link per asset per deck**: `create_asset_link` with
   `permission: "edit"`. Reuse it for repeated placements of that asset in the
   same deck; mint a new one for a different deck. Its `assetUrl` is the
   permanent JSON manifest source, pinned to the commit current when it was
   minted, so mint links after the asset is final.
4. **Prepare the deck skeleton** (the user's template, or python-pptx), with
   every slide a chart or table goes on, before you download: the download reads
   each slide's theme font from it. Leave the
   chart rectangles empty. python-pptx cannot duplicate a slide, so build a new
   slide from its layout rather than copying an existing one. If you do copy a
   slide's XML, give the copy its own copy of every part it points to except the
   layout and media (images, SVGs). Above all, never let two slides or shapes
   share one `ppt/tags/tag*.xml` part. Grunt keeps its slide and object tags
   there, such as `GRUNT-PAGE`. PowerPoint will not open a deck where two slides
   share a tags part, its Repair does not fix it, and a LibreOffice render does
   not catch it.

   Leave each placeholder's position and size to its layout. Pick the layout
   whose placeholders fit the content, and shorten a title that is too long for
   its placeholder rather than widen the placeholder. To move or resize a
   placeholder anyway, set its left, top, width and height together. python-pptx
   writes only the ones you set (`title.width = ...` alone, or a rotation), and
   PowerPoint then draws the placeholder at the slide's top-left corner or with
   no size, while LibreOffice and python-pptx still show it where the layout
   puts it. `insert_chart.py` stops on such placeholders and names each one.
5. **Download each placement.** Append `&x=<px>&y=<px>&width=<px>&height=<px>`
   to the `assetUrl` and write it to a private file with a file-writing tool, not
   a shell command — never put the URL on a command line or in logs. Name the
   deck skeleton and the zero-based slide the placement goes on:

   ```sh
   python "<skill-dir>/scripts/download_chart.py" --format pptx --url-file private/revenue.url --output assets/revenue.pptx.json --deck skeleton.pptx --slide 0
   ```

   With `--deck` and `--slide` the helper requests the slide's theme body font,
   falling back to Arial when the body fonts are blank. This lets the server
   lay out text without its own font the same way as the add-in. If the server
   substitutes a font, the add-in can still redraw the object on first open.

   The helpers trust asset links on `https://assets.grunt.io`, the asset address
   of Grunt's cloud service. When the `assetUrl` is on another origin, as with a
   Grunt the organization runs itself or a test environment, ask the user once
   to confirm that it is their Grunt's asset address. Then add
   `--trust-origin <origin>` (`https://host` or `https://host:port`), here and
   in step 6. If the download then stops because the manifest's delivery link
   is outside the trusted origins, that Grunt delivers from a separate host: ask
   the user for that delivery origin, which their Grunt administrator has, and
   add `--trust-delivery-origin <origin>` to the download as well. Never add an
   origin only because it appears in a link or a response.

   The helper follows the manifest's `links.pptx.href` unchanged, checks HTTPS,
   response types, redirects, size and identity, deletes the URL file after
   reading it, and prints no tokens or chart data. It reports each object's type
   and slide rectangle in inches and the SVG `font_families`; confirm both match
   the plan. It also reports the `theme_font` in the delivery link and whether
   every object came with a `render_hash` for the add-in to compare with its
   drawing. If `theme_font` is null or `render_hash` is false, tell the user
   which detail is missing and that PowerPoint may prompt to save on first open.
   Report an unchanged first open only after observing it in PowerPoint with Grunt.
   One asset can return several objects (for example a chart and its
   legend); each becomes its own shape. Every placement of an asset, including a
   repeat on another slide, needs its own download at its own position. Place an
   asset at most once per slide, and an asset with several objects at most once
   per deck, counting its other versions and duplicates: the add-in can bind a
   repeated legend to another chart. For another copy, create a new asset (a
   duplicate keeps the original's object keys). If the helper reports no
   `links.pptx` (an older server), or the native download fails with any HTTP
   error (a 404 for an asset too large for a native placement, another status
   from an asset host that cannot place assets yet), use the
   [SVG fallback](#svg-fallback) for that asset and tell the user.
6. **Insert all assets in one operation.** Write a placements manifest; paths are
   relative to the manifest and slides are zero-based. The rectangle comes from
   the download, so entries take no position or size:

   ```json
   [
     {"pptx": "assets/revenue.pptx.json", "slide": 0},
     {"pptx": "assets/kpi-table.pptx.json", "slide": 1}
   ]
   ```

   ```sh
   python "<skill-dir>/scripts/insert_chart.py" --pptx skeleton.pptx --output final.pptx --manifest placements.json
   ```

   The helper validates the whole batch, also against the native objects already
   in the input deck, embeds each object's SVG unchanged at its exact rectangle,
   writes the native and `GRUNT-WEB-*` tags, and saves atomically. Unknown
   fields, off-slide rectangles and invalid indexes are rejected — re-download
   to move or resize, rather than bypassing validation.

   For assets from a Grunt other than the cloud service (step 5), pass the
   same `--trust-origin <origin>`:

   ```sh
   python "<skill-dir>/scripts/insert_chart.py" --pptx skeleton.pptx --output final.pptx --manifest placements.json --trust-origin <origin>
   ```

   Without it the helper stops with an error that names the origin, and writes
   nothing, instead of saving shapes without their `GRUNT-WEB-LINK`.
7. **Verify the saved deck.**

   ```sh
   python "<skill-dir>/scripts/restore_assets.py" --pptx final.pptx --manifest final-assets.json
   python "<skill-dir>/scripts/render_deck.py" --pptx final.pptx --output-dir render
   ```

   `restore_assets.py` inventories asset IDs, commits, native object keys,
   policy, edit-link presence and placements without printing tokens or chart
   data. Then work through [ACCEPTANCE.md](ACCEPTANCE.md):
   - values, units and headline claims match the source data;
   - every rendered slide is readable at presentation size, with no clipping,
     distortion or overlap with slide text;
   - fonts render as intended or the substitution is acceptable;
   - every asset is native (or a deliberate fallback) with the intended commit
     and edit link.

   `render_deck.py` reports its `renderer`. If PowerPoint opens the deck but
   cannot render it, the helper stops rather than fall back: the recipient's
   PowerPoint would fail too, so fix the deck. `--renderer libreoffice` skips
   PowerPoint. When it lists `placeholder_problems`, PowerPoint will not draw
   those placeholders where their layout puts them: fix each one as step 4
   says, even when the render looks right, and render again.

   Build and check one chart slide and one table slide before scaling up a large
   deck. Tell the user which renderer you used (LibreOffice results do not prove
   PowerPoint rendering) and whether native editing was tested; a PowerPoint
   render is not a test of editing.

## Agendas

A Grunt agenda is the deck's chapter list, drawn on its agenda slides: a divider
slide where each chapter starts, and optionally a contents slide. Each of those
slides holds one agenda object. A chapter object shows the whole list with its own
chapter highlighted; a table-of-contents object shows the list with nothing
highlighted. Grunt numbers the chapters by slide order ("1", "2", sub-chapters
"a", "b"), and once the deck is open in PowerPoint with the Grunt add-in it keeps
every list current as slides are moved, added or renamed.

An agenda is not an asset. It has no `assetId` and no asset link, it is not made
with the `create_or_update_*` tools, and it cannot go into an HTML report. It
needs the Grunt MCP tool `create_agenda_placement`. When the connector does not
list that tool, write the agenda as ordinary slide text and tell the user it is
not a Grunt agenda.

Every agenda object lists all the chapters, so the agenda is drawn for the
finished deck as a whole. Make it last:

1. **Finish the slides.** Build every slide in its final order, the agenda slides
   included, and leave the same rectangle free on each agenda slide: Grunt keeps
   a deck's agenda objects at one position. Charts and tables can go in before or
   in the same insert (step 5).
2. **Read the deck.**

   ```sh
   python "<skill-dir>/scripts/agenda_placement.py" outline --pptx skeleton.pptx
   ```

   It prints the deck arguments of `create_agenda_placement`: slide size, slide
   count, hidden slides, the deck's theme and a `deckFingerprint` of the slide
   order. It stops if the deck already holds Grunt agenda objects; such a deck is
   changed in PowerPoint, with the Grunt add-in.
3. **Call `create_agenda_placement`** with those arguments unchanged, plus:
   - `bounds`: the one rectangle, in points from the slide's top-left corner
     (inches × 72). The list fills it, its rows sharing the height.
   - `items`: one per agenda slide, with its one-based `slideNumber`. A chapter is
     `{"slideNumber": 4, "kind": "chapter", "title": "Market"}`; add `"level": 2`
     or `3` for a sub-chapter and `"responsible"` when the user names one (it is
     kept, and shown once the user turns that column on in PowerPoint). A contents
     slide is `{"slideNumber": 2, "kind": "tableOfContents"}`.

   Nothing is saved to the user's Grunt assets. The result lists each object with
   the `number` Grunt gives its chapter: check them against the plan. A chapter on
   a hidden slide has no number and is left out of the list, unless a sub-chapter
   of it is on a slide that shows.
4. **Download the placement.** Write the result's `placementUrl` to a private file
   with a file-writing tool, not a shell command, and never put it on a command
   line or in logs:

   ```sh
   python "<skill-dir>/scripts/agenda_placement.py" download --url-file private/agenda.url --output assets/agenda.json
   ```

   The link works for about 15 minutes; after that, call the tool again. For a
   Grunt other than the cloud service, add the same `--trust-origin <origin>` as
   for asset links (Workflow, step 5).
5. **Insert it** with one manifest entry, alongside any chart placements. It takes
   no slide or rectangle, because the file names each object's slide:

   ```json
   [
     {"agenda": "assets/agenda.json"},
     {"pptx": "assets/revenue.pptx.json", "slide": 4}
   ]
   ```

   `insert_chart.py` places one native shape per agenda slide, with Grunt's own
   object tags and no `GRUNT-WEB-*` tag. It refuses the entry when slides were
   added, removed, reordered, hidden or shown since step 2, because every list
   would then be wrong: go back to step 2. Keep the skeleton without the agenda,
   so that a changed chapter title or order is a rebuild from it rather than an
   edit of the finished file.
6. **Verify** with `render_deck.py`: each agenda slide shows the full list with
   the right chapter highlighted. `restore_assets.py` inventories assets only, so
   the agenda appears in the insert result and the render, not in that inventory.

Tell the user what they get. In PowerPoint with the Grunt add-in the shapes are
live agenda objects, redrawn in the deck's theme when the deck is first opened.
Without the add-in they are pictures of the list as it was when the deck was
built, and they do not follow later changes to the slides. A deck takes one
agenda of at most 60 agenda objects, one to a slide.

## SVG fallback

Use it only when the manifest has no `links.pptx` or the native download of that
asset fails. The fallback shapes carry just
the `GRUNT-WEB-*` tags: an add-in with web-asset support downloads each model on
first open, one at a time while PowerPoint waits, so large fallback decks are
slow to open. Tell the user.

- Append only `&width=<px>&height=<px>` and omit `--format`. The helper follows
  `links.svg` and reports `svg_width`/`svg_height` in points (px × 0.75) and
  `font_families`:

  ```sh
  python "<skill-dir>/scripts/download_chart.py" --url-file private/revenue.url --output assets/revenue.svg
  ```

- Placements give the rectangle in inches, and may sit in the same manifest as
  native ones:
  `{"svg": "assets/revenue.svg", "slide": 0, "left": 0.6, "top": 1.7, "width": 7.5, "height": 4.6}`.
  `--fit contain` (default) centers without distortion; `--fit exact` requires a
  matching aspect ratio.
- `--revision-policy pinned` (default) imports the saved commit; `latest` adopts
  the latest version at first import. It does not apply to native shapes.
- For a single asset, `insert_chart.py --svg chart.svg --pptx in.pptx --output
  out.pptx --slide 0 --left 0.6 --top 1.3 --width 8 --height 4` is equivalent.

## Excel workbooks on the user's computer

When you take a chart's or table's values from an Excel workbook of the user's,
connect the asset to that workbook, whether or not the user asks for it. That
includes a workbook the user names or attaches, and one you find in the folder
you work in. Make an asset without a connection only when the user asks for
fixed values, when no range in the workbook holds the asset's values (see
"Values the workbook does not hold" below), or when the steps below cannot
connect it.

Saving the workbook does not change the deck: Grunt in PowerPoint on that
computer shows that the object has new data, and the user applies it with Update
(or Update all in the Data Connection Manager), or you do with `deck_update_data`
(see "Updating a connected deck" below).

1. **Use the workbook's full path on the user's computer**, such as
   `C:\Users\name\Documents\Sales.xlsx`. A path in a sandbox or cloud workspace,
   such as an attached file's copy, is not on their computer; if you have only a
   copy, see "Only a copy" below.
2. **Read the range yourself**, header row included, with the values exactly as
   the workbook holds them: no totals, reordering or rounding. With openpyxl,
   open the workbook with `data_only=True` so formulas give their last calculated
   values. When the workbook defines a named range for that data, use it.
3. **Create the asset** with those values as `data` (for a table, `cells.values`) and
   `"dataImportDefinition": {"$type": "excel", "filePath": "<full path>", "range": "Sales!A1:E5"}`.
   The range is worksheet-qualified, or a named range, and matches the data's
   rows and columns.
4. **Check the connection.** `inspect_object` with `dataStructure: "Source"` shows
   `dataConnection.filePath`. If the create tool refuses `filePath`, this Grunt
   server cannot keep local connections yet: create the asset without
   `dataImportDefinition` and tell the user it is not connected.
5. **Download and insert as usual.** The connection is stored in the asset, so
   the edit link, `download_chart.py` and `insert_chart.py` carry it; the
   placements manifest needs nothing extra.
6. **Tell the user** that the deck shows the values read now. The connection
   takes effect only when the deck is opened in PowerPoint, on the computer
   where the workbook is, with a Grunt add-in that supports web assets: it
   imports the picture as a Grunt object, and from then on shows when a saved
   workbook has new data, which the user applies with Update, or you do with
   `deck_update_data`. Until then the object is a static picture. Unless you
   opened the deck in PowerPoint with Grunt yourself, say that you have not seen
   it update. Moving or renaming the
   workbook breaks the connection; Grunt's Data
   Connection Manager in PowerPoint can point it at the new place. Say which
   assets are connected, to which workbook, and which are not, and why.

**Values the workbook does not hold.** A connection fills the asset with the
range's values exactly as they are, so it needs a range laid out the way the
chart or table takes its data. Values you calculate or rearrange, such as the
step changes a waterfall shows from a column of totals, or a sheet laid out
differently from the chart's data, cannot be connected as they are. Make that
asset from your values without `dataImportDefinition`, and still connect the
others. Then offer to add ranges to the workbook that calculate or lay out those
values with formulas, so that they can be connected too. Change the workbook only
when the user agrees.

Values in the workbook that look wrong, such as a number typed over a formula,
are no reason to leave an asset unconnected. Connect it and point the values out:
when the user corrects the workbook and saves it, Update brings the correction
into the deck.

**Only a copy.** When you have the workbook only as a copy, such as a file the
user attached in a chat app, or under a path that is not its path on the user's
computer, such as a folder an app shares into your sandbox, you cannot give the
original's path yourself.

- If the Grunt tools include `register_local_excel_connection`, call it with the
  range and either the `filePath` the user gave or the copy's `fileName` and the
  SHA-256 of its bytes. It works through Grunt running in the user's PowerPoint,
  finds the original and returns the range's `data` and a `dataImportDefinition`
  that names it. Pass both unchanged to the create tool (for a table, `data.values`
  are its `cells.values`), then go on from step 4.
- Some chat apps rename the copy, for example replacing spaces with
  underscores. If the tool finds no file and the copy's name has underscores,
  try once more with spaces in their place.
- If the tool is missing or still finds nothing, ask the user for the
  original's full path. Pass it to the tool as `filePath`, or, without the tool,
  use it with the copy's values from steps 2 and 3. If they cannot give it, make
  the asset without a connection and say so. Never use the copy's path.

Never send `dataImportDefinition` without `filePath` or `workbookUrl`: the server
refuses it rather than make an asset that only looks connected.

**Updating a connected deck.** When the user asks to update, refresh or sync a
deck's connected charts and tables, the new data is applied in PowerPoint, to the
deck open there.

- The deck has to be open in the user's PowerPoint with Grunt. If it is not, open
  it there when you can run programs on the user's computer, or ask the user to.
- Call `deck_get_context`, pick the deck by name, and call `deck_update_data` with
  its `documentToken`. Without `slideNumber` it updates every connected object in
  the presentation; with `slideNumber` alone, every one on that slide; with
  `slideNumber` and `objectKeys` from `deck_read_slide`, those objects and every
  other object connected to the same workbook range. Grunt reads each workbook on
  the user's computer, as it is open in Excel or else as last saved, and updates
  the objects in one undo step, keeping their formatting. The result lists the
  objects updated, already current, and not updated with why. A workbook on a
  network share, or one that can contain macros (`.xlsm`, `.xlsb`, `.xls`), is
  read only while it is open in Excel.
- The update is in the open presentation; the .pptx file has it once the user
  saves it in PowerPoint. Text written from the old values, such as a title,
  stays as it was until you change it with `deck_set_text`.
- A `create_or_update_*` call changes the asset, not a deck built from it (see
  "Refreshing the asset" below).
- If the Grunt tools have no `deck_update_data`, or the add-in answers
  `desktop_unsupported_command`, ask the user to press Update (or Update all in
  the Data Connection Manager) in PowerPoint and save the deck.

**Refreshing the asset.** When the workbook has new values or new rows, or has
moved, update the asset itself, which works outside PowerPoint too. Read the
range again, header row and new rows included (steps 1 and 2 above, or
`register_local_excel_connection` for a copy), and call the asset's
`create_or_update_*` tool with its `assetId`, those values as `data` (for a
table, `cells.values`) and a `dataImportDefinition` with the workbook's
`filePath` and the range they fill. Without the `dataImportDefinition` the tool
refuses new values for a connected asset. The asset stays connected, now to
that range.

A deck keeps the version it was built with. For new values, use
`deck_update_data` on the current deck. For rows outside the connected range,
extend the range in Grunt's Data Connection Manager before updating.

If a new placement is needed, mint a fresh edit link and download it again.
`insert_chart.py` cannot replace a placed asset. Rebuilding from the skeleton
omits **all** later edits, including those on unrelated slides. Write the
rebuilt deck to a new, unused path, keep the edited deck intact and tell the
user which changes the new copy leaves out.

## Sizing rules

Ask Grunt to lay out each asset at its real placement size so labels, ticks and
legends adapt; a native download is always laid out at its planned rectangle. In
the fallback, do not shrink a full-slide SVG into a half-slide box or enlarge a
compact one; the same asset at substantially different sizes needs separate
downloads of the same pinned commit. Matching aspect ratio alone is not enough.

## Fonts and colors

Grunt sets the fonts in the SVG's `<style>` rules, which `download_chart.py`
reports as `font_families`; PowerPoint substitutes families the viewer has not
installed. Text with no font of its own, such as axis and legend text, is drawn
in the asset's default font, which for an asset made with the Grunt tools is
the server's stand-in, Noto Sans TC. Many PCs lack it. A native download with
`--deck` and `--slide` replaces the stand-in with the slide's theme font, on a
server that supports it (`theme_font` in the helper's report); the SVG fallback
keeps the stand-in. When the server does not have the theme font (check
`get_rendering_fonts`), it draws a substitute, and the add-in redraws the object
on first open. Data-label
`style` tokens (for example `"style": "Segoe UI"` on `segmentLabels`) and
`settings.font.fontFamily` on tables set a family of their own, which the theme
font does not replace. Check the rendered slide and tell the user about any
substitution that matters. Before choosing a brand font, check it against the
`get_rendering_fonts` list from the connection check; the renderer substitutes
families it lacks and reports them as warnings. Prefer families that are also
widely installed (for example Segoe UI, Arial or Calibri) and confirm the
rendered result.

Choose the chart palette when authoring the Grunt asset (theme color names or
explicit colors). Keep the original series colors and SVG bytes in the deck.
Grunt's orange hover and teal selection are editing feedback, never data colors;
put lasting emphasis in the chart or an annotation.

## Link and identity rules

- Use only the representations advertised by the permanent manifest
  (`links.pptx`, or `links.svg` in the fallback), and never edit or construct
  their URLs. Never insert browser snapshot SVGs with `data-grunt-scope` CSS (the
  helpers reject them) and never strip or rewrite SVG bytes to get past a check.
- The manifest's pinned permanent source (`links.self`, which a fallback SVG
  carries as `data-grunt-src`) goes into `GRUNT-WEB-LINK`. Never replace it with
  a delivery URL.
- A native shape is a snapshot of the asset's commit when the deck was built.
  Later edits to the asset do not reach it; rebuild the placement to update it.
- `https://assets.grunt.io`, the cloud service's asset address, is trusted by
  default. Other capability origins, such as a Grunt the organization runs
  itself, need an explicit `--trust-origin`, on both `download_chart.py` and
  `insert_chart.py`; a separate SVG or placement delivery host needs
  `--trust-delivery-origin`. Pass an origin only after the user confirms it is
  their Grunt's. Never trust an origin because it appears in a response.
- `asset_id`/`asset_commit` manifest overrides (or `--asset-id`/`--asset-commit`)
  are a last resort for SVGs without a carrier; they intentionally omit the link.
- Edit links are permanent bearer capabilities, and native shapes carry each
  chart's full model, which the edit link already grants: anyone holding the deck
  can use both. Tell the user when a delivered deck contains them. Treat
  `.pptx.json` downloads and downloaded or recovered SVGs as private files.

## Recovery

`restore_assets.py --output-dir <dir>` writes the exact embedded SVGs back out for
rebuilding a deck after the original downloads are gone. It never exports native
model data; download native placements again to rebuild native shapes. Grouped
Grunt shapes must be ungrouped first. If asset-project tools are available, keep
one project per deliverable and stamp its ID in the final file.

For a paired HTML report, see [HTML.md](HTML.md) and the `grunt-html` skill.

## Tests

```sh
python "<skill-dir>/scripts/test_scripts.py"
python -m unittest discover -s "<skill-dir>/scripts" -p "test_*.py"
```
