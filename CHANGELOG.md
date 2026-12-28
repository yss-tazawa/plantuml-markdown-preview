<!-- markdownlint-disable -->
# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## 0.10.5 - 2026-12-29

### Changed

- The outline in the side bar now looks and works like the table of contents of the preview, with a bar on the left of the heading you are reading
- On Linux, a link or an image starting with `/` that is not in the workspace folder is now also looked up from the root of the disk, as on macOS

### Fixed

- The table of contents of the preview now marks the collapsed heading when the heading you are reading is inside it, instead of marking nothing
- A diagram file whose extension has capital letters (`Notes.PUML`) can now be previewed
- Completion and colors now also work in a diagram block with a space before its language, a longer fence, or `~~~`
- Editing a diagram above the part shown in the preview no longer moves the editor
- The editor now stays in sync with the preview after a `<details>` is opened or closed
- A link written as `file:notes.md` now opens the file next to the document, and an image written as `file:cat.png` or `file:/Users/me/cat.png` is now shown
- A PDF export no longer hangs when the browser quits during the export
- A PDF export no longer hangs when an image or a script never finishes loading: after 60 seconds it prints what has loaded and warns that something may be missing
- After a setting is changed, a local PlantUML server that stopped while it was starting now restarts at once instead of after 5 seconds
- The `File not found` message of a diagram preview now shows a file name with `<` or `&` correctly
- A diagram you edit while a changed setting or a saved `!include` file is still being applied no longer leaves the other diagrams out of date
- The preview theme is now applied when it is changed together with another setting or while the preview is still rendering
- A PlantUML file preview is now drawn again when you change the mode, the server URL, or the Java, jar, Graphviz or include path
- On Windows, saving an included file now updates the preview when the include path has a capital drive letter or is written with `/`
- One diagram whose server response is cut off no longer replaces the whole preview with an error, and a response that stops no longer keeps the preview waiting
- Reloading a preview no longer shows an error in another preview that is being drawn
- Saving an included file twice in quick succession now shows the second save in the diagram
- The PlantUML theme is now applied in Fast and Easy mode to a file with a comment before `@startuml`
- An edited diagram is now drawn with Java, like the others, in Easy mode without a server URL
- A Mermaid diagram edited while the others are being drawn no longer turns into an error
- An edited diagram no longer goes back to its earlier state when the page is busy
- Find now finds words that are on two lines of the same paragraph in the source
- Find no longer loses its matches inside a list item when the diff is updated
- Regular expressions that froze the preview, such as `(a?b?)+c`, are now refused in the find bar as too complex
- Choosing a mode in the status bar now works in a workspace that has its own mode setting
- A syntax error in a D2 file is now shown as text instead of JSON
- An error in a Mermaid file is now shown at its normal size, whatever the zoom of the diagram was
- A diagram is now saved next to its document by default, and a PlantUML diagram with `--` in a comment can now be saved as PNG from the Diagram Viewer
- **Export All Diagrams** started for a second file while the first is still being exported no longer mixes up their diagrams
- An export now includes the unsaved changes of an open document
- An export no longer replaces an images folder that the document itself uses in a `srcset`
- Links to other files now work in an exported PDF
- A PlantUML or D2 diagram with a full-width space before its language is now drawn like any other
- A heading named "Loading Overlay" is no longer hidden in the preview, and a link to a heading named "Preview Content" now goes to the heading
- The outline now follows the source when one of two editors of the same document is closed
- The preview of a Git revision now works for a file in a folder whose name starts with `..`
- On Windows, a `git.exe` in the folder of a document is no longer run in place of the installed Git
- On Windows, an exported file or folder whose path has a comma now opens
- A local PlantUML server left by a window that ended unexpectedly is now also ended when another window has a server
- Restarting the local PlantUML server on a fixed port no longer fails while the earlier server is still ending
- In a Mermaid diagram, completion now knows the diagram type after a comment or a `%%{init: …}%%` line and completes `%%` without doubling it, and the colors of a `%%{init: …}%%` line have a color swatch

## 0.10.4 - 2026-12-26

### Changed

- The id of a heading is now the same as on GitHub: each space around a symbol becomes a hyphen (`#a--b` for `## A & B`), and the alt text of an image is no longer part of the id. A link that VS Code completes as `#a--b` now works in the preview; a link written with an earlier id may need updating

### Fixed

- A diagram with text after its language (```` ```mermaid title ````) is now drawn as a diagram

## 0.10.3 - 2026-12-26

### Fixed

- A PlantUML or D2 diagram in a quote, in a nested list, in a `~~~` block, or with more than one line in a list is now drawn like any other: a D2 diagram was shown as its source, and a PlantUML diagram was slow to draw or showed an error without Java
- Editing a diagram now updates the preview when an example of a diagram, in a code block fenced with four or more backticks, comes before it
- An edit of a Mermaid diagram now also shows in the Diagram Viewer
- Scrolling stays in sync after lines are added to or removed from a diagram, and after a PlantUML or D2 diagram is edited
- **Open Include Source** is now in the right-click menu of a diagram as soon as an `!include` is added to it
- A link to a heading that has a link or emphasis in it now works as on GitHub (`#see-docs` for `## See [docs](https://example.com)`, `#init` for `## __init__`): the id of a heading is now made from the text the heading shows, so a link written with the old id of a heading with a link, an image, a footnote, or `_` emphasis needs updating
- Headings no longer share an id when one is written like the numbered id of another (`A`, `A` and `A-1` now get `a`, `a-1` and `a-1-1`)
- Completion and colors now also work in a diagram block whose language has capital letters (```` ```PlantUML ````)
- PlantUML color suggestions are now written as in the documentation, such as `LightGreen`
- **Export All Diagrams** on a file in the Explorer now exports the diagrams of that file, not those of another file the preview is showing; the preview switches to the file
- **Export All Diagrams** no longer empties an existing folder when there are no diagrams to export, and now moves a folder it replaces to the trash (the folder is deleted only where there is no trash)
- **Export All Diagrams** now waits until the Mermaid diagrams are drawn and the preview shows your latest edits, so no diagram is missing or out of date

## 0.10.2 - 2026-12-26

### Fixed

- The next diagram of the same kind after an empty PlantUML or D2 code block is now drawn properly: a D2 diagram was shown as its source, and a PlantUML diagram was slow to draw or showed an error without Java
- An image written as an HTML tag with a `data-src` before its `src` (`<img data-src="a.png" src="b.png">`) is now shown, and is included in the exported HTML

## 0.10.1 - 2026-12-25

### Fixed

- A large image that is defined once and used more than once (`![a][logo]`, with a `data:` URL in the definition) is now shown each time instead of turning into text after the first use
- After an HTML tag, a `$` in the text of a link or the alt text of an image (such as `<a href="…">![a $5](x.png)</a> 10$`) is no longer paired with a `$` after the link or image, which cut the alt text short or turned the text up to the second `$` into math
- A wide table and the scrollbar that stays at the bottom of the view no longer jump back to an earlier position when you scroll either of them sideways quickly

## 0.10.0 - 2026-12-25

### Added

- The right-click menu of a diagram now has **Open Diagram** in place of **Open in Diagram Viewer**, which lets you choose where to open the diagram: in a window of its own that stays in front, in a tab, or in the Secondary Side Bar (VS Code 1.106 or later; earlier versions open a tab as before)
- The navigation buttons at the top right of the Markdown preview, Reading View and the preview of a Git revision can now be hidden and shown with `Cmd+Alt+U` / `Ctrl+Alt+U`, from the right-click menu, or with the new `showNavigationButtons` setting
- **Show Outline** in the right-click menu of the Markdown preview, Reading View, the preview of a Git revision and a Markdown source shows the headings in the Secondary Side Bar (VS Code 1.106 or later): the heading you are reading is selected, and a click jumps to a heading
- **Insert PlantUML**, **Insert Mermaid** and **Insert D2** in the right-click menu of a Markdown source (under **PlantUML Markdown Preview**) insert a sample of the diagram you select
- New Mermaid snippets for 11 more diagrams: use case, JSON, YAML, agentflow, Cynefin, event modeling, fishbone, railroad, tree, Venn, and Wardley map
- `mermaidTheme` now has `classic` and `classic-dark`: the look before Mermaid 13, with the same colors for all items
- New `mermaidLayout` setting: set it to `elk` to lay out Mermaid diagrams with ELK, unless a diagram sets its own layout
- `d2Layout` now has `tala`
- Code blocks in Odin and in systemd and `.desktop` files now have syntax highlighting

### Changed

- Find (`Cmd+F` / `Ctrl+F`) in the Markdown preview, Reading View, the Diagram Viewer and the PlantUML, Mermaid and D2 previews now uses a find bar like the one in the VS Code editor, with a match count and options for case, whole words and regular expressions. It jumps to the first match as you type, also finds text in diagrams, and is now available in the preview of a Git revision. Press `Esc` or the same key again, or use the right-click menu, to close it
- The toolbar of the Diagram Viewer and of the PlantUML, Mermaid and D2 previews now floats over the diagram in the look of the find bar, and the diagram uses the full height of the view
- The navigation buttons of the Markdown preview, Reading View and the preview of a Git revision now have the same look, the table of contents opens below them in the same look, and all bars keep the same distance from the edges and between their buttons; on a light preview in a dark VS Code, or the reverse, all of them are light or dark like the preview
- Mermaid is updated from 11.16.0 to 13.0.0: the colors, fonts, spacing and arrow labels of most diagrams look different, and `layout: elk` in the settings of a diagram now works
- D2 is updated to 0.12 (D2.js 0.5.0): shapes and connections look different, and a diagram can now use the TALA layout engine (`vars: { d2-config: { layout-engine: tala } }`)
- KaTeX, which draws the math, is updated from 0.16.47 to 0.19.1
- A diagram fitted to the Diagram Viewer now stays fitted when the viewer is resized
- The two sides of a Git diff in Reading View are now separated by a line, and a strip at the right edge shows where in the document the changes are, as in a text diff; it takes the place of the scrollbars

### Fixed

- Some Markdown written to slow down a preview no longer holds it up (markdown-it 14.4.0)
- A Mermaid diagram with a line break in a label is now saved as an SVG file that other apps can open
- On macOS, the right-click menu of a preview now opens at the pointer while another VS Code window is in front
- Saving or copying a diagram from the right-click menu of the Markdown preview, Reading View or the preview of a Git revision while a Diagram Viewer tab is open now uses the diagram you right-clicked instead of the one in that tab
- The table of contents now scrolls along to the heading you are reading in a long document, and marks the last heading at the end of the document
- Jumping to a heading from the table of contents or a link no longer moves the whole preview up by a few pixels, which cut off its top
- In a Git diff in Reading View, and between the source and the preview, the other side no longer stays behind at times when you scroll one side soon after the other
- The Diagram Viewer no longer goes back to the fitted size at the first edit after you zoom
- Fit and Actual Size now center a diagram that the preview shows at a scale other than 100%, which was drawn small and to one side
- The D2 class diagram snippets now show their protected fields

## 0.9.16 - 2026-12-23

### Added

- **Switch to Reading View** in the right-click menu and the Command Palette for a text diff of a Markdown file (VS Code 1.121 or later)

## 0.9.15 - 2026-12-23

### Added

- A text diff of a Markdown file can now be switched to two Reading Views side by side in the same tab, with the changes marked in color and both sides scrolling together, using the preview button in the editor title bar or `Cmd+Shift+V` / `Ctrl+Shift+V` (VS Code 1.121 or later); to open diffs this way from the start, see Reading View in the README
- In the Markdown preview, Reading View, the preview of a Git revision, and exported HTML and PDF, an image or a link with a `file:///` path (such as `![](file:///Users/me/Pictures/cat.png)`) is now shown as an image or a link instead of plain text, also for an image outside the workspace folder
- `htmlImages` setting for local images in HTML export: embedded in the HTML file (`embed`, default), copied to a folder next to the HTML (`copy`), or with the paths left as written (`keep`)

### Changed

- On macOS, in the Markdown preview, Reading View and the preview of a Git revision, a link or an image starting with `/` that is not in the workspace folder is now also looked up from the root of the disk, so that a path such as `/Users/me/Pictures/cat.png` opens or is shown
- HTML export now embeds local images in the HTML file, so that the file can be moved or sent on its own; set `htmlImages` to `keep` for the paths as written, as before
- In the Markdown preview, Reading View, the preview of a Git revision, and exported HTML and PDF, URLs and e-mail addresses in plain text now become links by the rules of a `.md` file on GitHub instead of those of a comment on GitHub: a URL in square brackets (such as `[https://example.com]`) and `www.` in uppercase or right after a quotation mark or other punctuation (such as `"www.example.com"`) are now links, and an e-mail address inside an `ftp://` URL no longer is; unlike on GitHub, an e-mail address written with `\@` is no longer a link either

### Fixed

- In the Markdown preview, Reading View, the preview of a Git revision, and exported HTML and PDF, a character written with a backslash or as an entity (such as `\*` or `&amp;`) is no longer missing from the alt text of an image
- In PDF export, an image with a relative path (such as `img/a.png`) is now shown instead of missing
- In the Markdown preview, Reading View and the preview of a Git revision, an image with a relative path that contains a space or a non-ASCII character (such as `my%20cat.png` or `設計.png`), or that leads outside the workspace folder, is now shown
- In the Markdown preview, Reading View and the preview of a Git revision, an image starting with `/` is now taken from the workspace folder, as links already were and as on GitHub, instead of the root of the disk; on Linux, an image in the workspace folder written with its full path from `/` is no longer shown (write it as `file:///…`)
- In the Markdown preview, Reading View and the preview of a Git revision, a link to a file whose name contains `#` or `?` (such as `a#1.md` or `a?1.md`) now opens that file instead of dropping the text after `#` or `?`; a `#` after a file name with an extension (such as `a.md#heading` or `notes.txt#L10`) still opens the file at the heading or lines, and a `#` after a name without an extension (such as `README#usage`) is now part of the file name
- In the Markdown preview and Reading View, after scrolling, zooming or changing the text width, the view no longer shifts slightly when the document is edited, an image finishes loading or the view is reloaded

## 0.9.14 - 2026-12-09

### Added

- In the Markdown preview, Reading View and the preview of a Git revision, a click on a link to another file now opens it, also from a link in a diagram: from the preview, a Markdown or diagram file opens as source in a new tab of the source's editor group (the preview switches to a Markdown file, scrolled to the heading after `#`); from Reading View and the preview of a Git revision, it opens in Reading View in a new tab of the same editor group. Other files open in their editor (with the lines of `#L10` or `#L10-L20` selected), and a folder is shown in the Explorer

### Changed

- In the Markdown preview, Reading View and the preview of a Git revision, the Table of Contents and links within the document now jump straight to the heading instead of scrolling smoothly
- In the Markdown preview, Reading View, the preview of a Git revision, and exported HTML and PDF, plain text is now turned into links the same way as on GitHub: a file name such as `other.md`, a domain such as `example.com`, `//example.com` and a URL in square brackets such as `[https://example.com]` are no longer links; `www.` followed by any domain (such as `www.example.dev`) and an e-mail address at any domain (such as `name@example.dev`) now are; and an `xmpp:` address now links to the `xmpp:` address itself instead of a `mailto:` address
- Improved stability of opening the preview of a Git revision

## 0.9.13 - 2026-12-05

### Added

- The font family of the text, the font size of the text, and the font family of inline code, code blocks, `samp` and `kbd` in the Markdown preview, Reading View, the preview of a Git revision, and exported HTML and PDF can now be set (`previewFontFamily`, `previewFontSize` and `previewCodeFontFamily` settings)

## 0.9.12 - 2026-12-03

### Changed

- The Markdown preview, Reading View and the preview of a Git revision now follow VS Code's `workbench.fontAliasing` setting (macOS only): with `antialiased` the text is drawn thinner, and with the default value nothing changes. Exported HTML now always uses `antialiased`, so its text is drawn thinner on macOS
- Inline code, code blocks and `kbd` now use the monospace fonts of GitHub (`ui-monospace`, `SFMono-Regular`, `SF Mono`, Menlo, Consolas, `Liberation Mono`): on a Mac with Consolas installed, code is now shown in Menlo instead of Consolas

## 0.9.11 - 2026-12-03

### Fixed

- PDF export with a dark theme (such as `github-dark`) no longer leaves a white frame around each page: the page margins now have the theme's background color
- With a dark theme (such as `github-dark`), the scrollbars, checkboxes and form controls of the preview and of exported HTML are now drawn in dark colors

## 0.9.10 - 2026-12-02

### Added

- The text of the Markdown preview, Reading View and the preview of a Git revision can now be shown at a fixed width or at the full width (`previewTextWidth` setting). The fixed width is the widest HTML export width (640–1440 px) that fits the preview, with the text centered; when the width changes, the new width shows for a moment in the middle of the preview. Switch with **Use Full Text Width** and **Use Fixed Text Width** in the right-click menus of the Markdown preview, Reading View and the preview of a Git revision, or from the Command Palette
- While a Markdown preview, Reading View or preview of a Git revision is visible, the status bar shows the width of the text to the left of the zoom level
- The preview of a Git revision now zooms with the Markdown preview and Reading View (`Ctrl`/`Cmd`+mouse wheel, the status bar and the `previewZoom` setting)
- The preview of a Git revision now has the right-click menu and the title bar button of the Markdown preview: open a diagram in the Diagram Viewer, save or copy it as PNG / SVG, export all diagrams, open an included file, export the content shown to HTML or PDF (to the same file as the export of the current version), and change the theme

### Changed

- The text width is fixed by default: in a preview 640 to 1679 px wide (at 100% zoom), the text is narrower than before and centered. To get the previous layout, choose **Use Full Text Width**
- **Current Settings** in the HTML export submenus is replaced by **Current Layout**, which exports at the width of the text in the preview, Reading View or preview of a Git revision showing the file (a fixed width centered, or Full), and with the `htmlMaxWidth` and `htmlAlignment` settings when none shows it
- The side margins of the Markdown preview, Reading View and the preview of a Git revision now follow the zoom (60 px at 200%, 15 px at 50%)

### Fixed

- The Go to top, Go to bottom, Reload and Table of Contents buttons of the preview of a Git revision now work

## 0.9.9 - 2026-12-02

### Added

- The vertical alignment of table cells can now be switched between top and middle from the right-click menus of the Markdown preview, Reading View and the preview of a Git revision, or from the Command Palette. The `tableVerticalAlign` setting still offers top, middle and bottom

## 0.9.8 - 2026-12-02

### Added

- YAML front matter at the top of a Markdown file is now shown as a block, with the same syntax highlighting as a `yaml` code block, in the Markdown preview, Reading View and the preview of a Git revision. Hide or show it from their right-click menus, from the Command Palette or with the `showFrontMatter` setting. HTML and PDF export leave it out

### Changed

- In the GitHub Light and GitHub Dark themes, syntax highlighting in code blocks now uses the colors of highlight.js's GitHub and GitHub Dark styles. Comments are no longer in italics, and function and class names are no longer bold

### Fixed

- YAML front matter is no longer shown as a horizontal rule and a heading, in the previews and in HTML and PDF export
- The preview of a Git revision now updates when the settings change, and when HEAD or the staged version changes, instead of keeping what it showed when it opened

## 0.9.7 - 2026-12-01

### Changed

- The extension starts faster. Syntax highlighting for a language is now loaded when a code block first uses that language, instead of at startup for all languages. All supported languages still get highlighting

### Fixed

- PDF export no longer produces a PDF with only a blank page instead of your document

## 0.9.6 - 2026-11-29

### Added

- Markdown tables that scroll sideways now show a shadow on each side that has more to see, and a scrollbar that stays at the bottom of the view while the table's own scrollbar is below it, in the Markdown preview, Reading View, the preview of a Git revision and exported HTML. That scrollbar is also shown when macOS is set to show scrollbars only while scrolling. PDF export shows neither, and tables written as raw HTML are unchanged
- **Export Settings…** at the end of the HTML and PDF export menus opens Settings showing only the HTML and PDF export settings

### Changed

- In the HTML export menus, **Responsive (Left-Aligned)** is now **Full** in all languages and comes right after **Current Settings**
- Exported HTML with a Markdown table now contains a small script for the table shadows and the scrollbar. The Content Security Policy allows it by its hash, so scripts in your Markdown and in diagrams still do not run

## 0.9.5 - 2026-11-28

### Added

- `tableVerticalAlign` setting for the vertical alignment of text in table cells: top, middle (default) or bottom. It applies to the Markdown preview, Reading View, and HTML and PDF export

## 0.9.4 - 2026-11-28

### Added

- `pdfPaperSize` setting for the paper size of PDF export: A4 (default), Letter, Legal, A3 or A5. It applies to both portrait and landscape

### Changed

- PDF export now uses A4 paper by default instead of Letter. Set `pdfPaperSize` to `Letter` to keep Letter
- `pdfScale` is now a whole percentage from 10 to 200 instead of a factor from 0.1 to 2.0. Factors already in your user and workspace settings are rewritten to percentages when the extension starts, with the fraction dropped (for example, `0.625` becomes `62`)
- PDF export now prints text and diagrams at the same size as the HTML export by default: `pdfScale` defaults to 100 instead of 0.625. Set `pdfScale` to `62` to keep the smaller size
- In the Markdown preview and Reading View, the Table of Contents and links within the document now scroll smoothly and leave a 16 px gap above the target. Exported HTML leaves the same gap

### Fixed

- PDF export no longer adds the preview's own padding inside the page margins, so the text starts at the 15 mm margins
- Switching a Markdown Reading View back to the source after scrolling it now also scrolls the Markdown preview beside the source to the same position
- In Fast mode, the local PlantUML server no longer fails to start on a slow or busy computer

## 0.9.3 - 2026-11-24

### Fixed

- In the Markdown preview and Reading View, the scrollbar is no longer hard to see when the preview theme is light and the VS Code color theme is dark, or the other way around

## 0.9.2 - 2026-11-24

### Changed

- `allowLocalImages` values `false` and `true` left over from versions before 0.4.0 are now rewritten in your user and workspace settings when the extension starts: `false` becomes `off` and `true` becomes `on`. Local images load as before; set it to `mode-default` to follow the mode

## 0.9.1 - 2026-11-24

### Added

- `htmlTableWrap` setting for how table cells wrap in HTML export: at spaces with Japanese, Chinese and Korean words kept whole (default), also between those characters so that wide tables fit the body width, or only at `<br>` with wide tables in the body extending to the window width

### Changed

- Wide tables with Japanese, Chinese or Korean text keep their width and scroll sideways in the Markdown preview, Reading View and HTML export (fixed widths included), instead of narrowing to the window with Japanese, Chinese and Korean text broken between characters. Responsive export still fits them, and PDF export is unchanged

### Fixed

- In the Markdown preview and Reading View, quotes no longer take a background from the VS Code color theme, `<kbd>` text keeps the preview theme's color, and code in links is no longer underlined
- Scrollbars in the Markdown preview and Reading View take the preview theme's colors instead of the VS Code color theme's

## 0.9.0 - 2026-11-24

### Added

- Footnotes (`[^1]`) and task lists (`- [ ]` / `- [x]`) in the Markdown preview, Reading View and HTML/PDF export, as on GitHub. Task list checkboxes show the state but cannot be clicked
- `@startdot` diagrams (Graphviz DOT) in Fast and Secure modes. They require Graphviz

### Changed

- The Markdown preview, Reading View and HTML/PDF export look even closer to GitHub: line height, the space around blocks, inline code, quotes (no background), tables (only as wide as their content), and HTML such as `<details>`, `<sup>` and the `align` attribute
- Alerts (`> [!NOTE]` and the like) now follow GitHub's rules: text after the marker (`> [!NOTE] My title`) no longer becomes the alert's title, and a marker inside a list item or a quote, or with nothing after it, no longer makes an alert. These are shown as plain quotes. A lowercase marker (`> [!note]`) now makes an alert too
- In PDF export, code blocks, tables and formulas are no longer cut off at the right edge of the page: long code lines wrap, and tables and formulas that are too wide are fitted to the page width
- The bundled PlantUML is now 1.2026.10. Sequence diagrams are drawn with its new default layout engine (Teoz), so they may look different
- Files that PlantUML diagrams read (`!include`, images, sprites, themes and JSON) are generally limited to the workspace root, or to the folder set in `plantumlIncludePath`: a file outside it can no longer be read by its absolute path. Relative paths work as before. With no folder open and `plantumlIncludePath` empty, diagrams cannot read local files
- The environment variables `PLANTUML_SECURITY_PROFILE` and `PLANTUML_INCLUDE_PATH` are now overridden by the extension. To let diagrams read files in other folders, add those folders to `PLANTUML_ALLOWLIST_PATH`
- A D2 diagram that sets its own layout engine (`vars: { d2-config: { layout-engine: elk } }`) is now laid out with it; the `d2Layout` setting applies to diagrams that set none. An engine that is not bundled, such as `tala`, is an error
- Scripts in your Markdown and in diagrams no longer run in exported HTML and PDF, as in the preview
- Formulas in the Markdown preview, Reading View and HTML export now include MathML for screen readers

### Fixed

- Changing `plantumlIncludePath` no longer leaves PlantUML diagrams drawn with the previous folder
- In Fast mode with a fixed `plantumlLocalServerPort`, changing a setting that restarts the local server (such as `plantumlJarPath`) no longer reports the port as already in use by another process
- `allowLocalImages` set to `false` (or `true`) in versions before 0.4.0 is no longer ignored: it now turns local images off (or on) instead of following the mode

### Known Issues

- `@startdot` diagrams may not be drawn when `plantumlJarPath` points to a PlantUML jar older than 1.2026.9. Use 1.2026.9 or later

## 0.8.3 - 2026-11-19

### Changed

- The Markdown preview, Reading View and HTML/PDF export look closer to GitHub: heading sizes, spacing, code blocks, tables and links (underlined only on hover), with more room around the text on screen. Theme colors are unchanged
- As on GitHub, `~text~` with a single tilde is struck through, links typed as plain URLs leave out trailing punctuation, and lists with blank lines between items are spaced evenly
- Bare `ftp://` addresses are no longer turned into links

## 0.8.2 - 2026-11-17

### Added

- Zoom the Markdown preview and Reading View with `Ctrl`+mouse wheel (`Cmd`+mouse wheel on Mac) or from the zoom level in the status bar. One level applies to every Markdown preview and Reading View and is kept across restarts (`previewZoom` setting)

### Removed

- The D2 snippets `d2-layers` and `layers` — the preview draws only the root board of a D2 diagram, so a layers template shows no more than its first board

## 0.8.1 - 2026-11-15

### Changed

- Switching between the source and Markdown Reading View keeps the position, as VS Code's own Markdown preview does

### Fixed

- Opening or switching to a file with Mermaid diagrams no longer leaves the preview or Reading View blank for a second or more; "Rendering..." shows until the diagrams are rendered
- When Mermaid cannot be loaded, each Mermaid diagram says so instead of staying blank
- Saving or copying a diagram that is not rendered, or whose PNG image could not be made, shows an error instead of doing nothing or saving an empty file
- Commands run while a Reading View that cannot show its file is in front, and **Open Include Source** with no PlantUML diagram right-clicked, say why instead of doing nothing

## 0.8.0 - 2026-11-13

### Added

- **Reading View**: view a Markdown, PlantUML, Mermaid or D2 file rendered in its own tab, and switch between it and the source in place with **Switch to Reading View** / **Switch to Source** or `Ctrl+Shift+V` (`Cmd+Shift+V` on Mac)
- Reading View can be made the default editor for a file type with VS Code's **Configure default editor**, so clicking a file opens it rendered

### Changed

- `useAsDefaultPreview` is now on by default: VS Code's standard Markdown preview buttons, context menu items and shortcuts open this extension (VS Code 1.119 or later; earlier versions replace only the shortcuts). Turn it off to keep VS Code's own preview
- With `useAsDefaultPreview` on, `Ctrl+Shift+V` switches between the source and Reading View in the same tab (VS Code 1.100 or later), and `Ctrl+K V` opens the preview beside the editor
- The preview, export and shortcuts now open every Markdown file extension VS Code's preview handles (previously `.md` only), and files of the `prompt`, `instructions`, `chatagent` and `skill` languages such as `SKILL.md`, which also get completion, color picker and snippets
- HTML and PDF export stops with an error instead of overwriting the source file when the output file would be the source itself
- A change to `retainPreviewContext` applies to Reading View after VS Code restarts or the window reloads
- The theme picker labels the follow-vscode group "Follow VS Code Color Theme"
- The title bar button's icon is now a single-color outlined P that follows the light or dark color theme

### Fixed

- D2 diagrams now render on older VS Code versions such as 1.83

## 0.7.17 - 2026-11-12

### Added

- **Use as Default Preview** setting (`useAsDefaultPreview`, off by default): VS Code's standard preview shortcuts (`Ctrl+Shift+V` / `Ctrl+K V`) open this extension's preview (#5)
- A title bar button opens this extension's preview while editing a Markdown, PlantUML, Mermaid or D2 file (#5)
- Preview themes **VS Code Light 2026** and **VS Code Dark 2026**, with clearly visible inline code and blockquotes (#4)
- Preview theme **Follow VS Code Color Theme** (`follow-vscode`): uses the colors of your current VS Code color theme, like VS Code's built-in Markdown preview (#4)

### Changed

- When no preview theme is set, `github-light` is now written to user settings, so a future change of the default theme keeps existing previews as they are
- Code blocks without a known language now get the code block background, and text in code blocks uses the code block color instead of the inline code color
- The theme picker now opens with the cursor on the current preview theme

### Fixed

- "Java is not found" no longer appears while Java is still being checked, which also left the local server stuck starting
- When the local server cannot be used, a notification and the diagram area now say why and how to fix it, instead of a crash dialog or a bare "failed to start"
- The local server starts again after Java is reinstalled or `javaPath` is fixed, without restarting VS Code
- Changing `javaPath` to a missing path no longer discards the rest of the settings change
- No Java warning when the local server Start Mode is `off` or an already running local server is reused
- Switching to Secure mode or changing `javaPath` now checks Java right away
- A `javaPath` given as a command name (e.g. `javaw`), or without `.exe` on Windows, is no longer reported as missing
- A relative `javaPath` such as `jdk/bin/java` is now found the same way as when rendering
- Diagrams waiting for the local server now say it is still starting
- A local server port already in use by another program is now reported right away
- The status bar shows the server error instead of "Server stopped" when Java is missing or too old
- Opening a second diagram file while the first is still rendering no longer drops the second
- The Mermaid file preview now uses the configured Mermaid theme and follows changes to that setting
- Mermaid files with Windows line endings are no longer rendered twice
- D2 diagrams no longer get stuck when rendered again before the previous render finishes
- Previews keep their content, theme and background when VS Code recreates them (e.g. after moving to another window)

## 0.7.16 - 2026-10-07

### Fixed

- Syntax highlighting in `plantuml` / `mermaid` / `d2` code blocks and in standalone `.puml`, `.plantuml`, `.mmd`, `.mermaid` and `.d2` files (#3)
- Comment toggling and bracket matching in those files

### Changed

- PlantUML color customizations need updating: the scope is now `source.wsd` instead of `source.plantuml`

## 0.7.15 - 2026-08-11

### Fixed

- The preview no longer scrolls into place after rendering — opening it, switching files, or returning to its tab now shows the content already at the right position instead of sliding there; following the editor as you scroll still animates

### Changed

- Opening a preview now reports progress in the status bar instead of a notification popup

## 0.7.14 - 2026-08-11

### Added

- Preview a Markdown file as it was at a Git revision — **Open Preview of HEAD Revision to Side** and **Open Preview of Staged Revision to Side** render the committed or staged version in a read-only side panel, so a changed diagram can be compared rendered instead of read as a text diff

## 0.7.13 - 2026-08-11

### Fixed

- Previews now always show the current file — while a Git diff or Local History editor for the same file was open, a preview could show that older revision instead, and neither the reload button nor reopening the preview would clear it
- Scrolling a Git diff or Local History view of the previewed file no longer jumps the preview to a mismatched position

## 0.7.12 - 2026-07-29

### Fixed

- Heading anchor ids (shared by the preview and HTML export) now keep non-ASCII characters such as Japanese, matching GitHub's and VS Code's built-in preview anchor rules — previously ids were ASCII-only, so headings with only non-ASCII text got no id at all; existing documents linking to the old ASCII-only anchors (e.g. `#4-db`) will need updating, since the id now includes the non-ASCII text (e.g. `#4-dbテーブル`)

## 0.7.11 - 2026-07-19

### Changed

- A render that finds the PlantUML server unresponsive now recovers automatically — restarting the server (Start Mode `on`/`lazy`) or reconnecting once it is back (`off`)
- Connection errors in diagrams now say what happened (server unreachable vs. timed out)

## 0.7.10 - 2026-07-18

### Added

- Start Mode for the local PlantUML server (`plantumlLocalServerStartMode`): `lazy` (default) starts the server at the first diagram render, `on` starts it when VS Code opens, and `off` never starts one — the extension just connects to the host and port you configure
- JVM heap settings for the local PlantUML server: `plantumlLocalServerJvmHeapPreset` (`small` / `medium` / `large` / `unlimited` / `custom`, default `medium`), with `plantumlLocalServerJvmInitialHeapMb` and `plantumlLocalServerJvmMaxHeapMb` for the `custom` preset

### Changed

- With default settings the local PlantUML server now starts at the first diagram render instead of when VS Code opens, so windows that never render a diagram no longer keep a JVM running

## 0.7.9 - 2026-07-16

### Changed

- Math (`$...$` inline and `$$...$$` block) now renders with the same KaTeX plugin that VS Code uses for its built-in Markdown preview, keeping math behavior consistent across the editor

## 0.7.8 - 2026-07-14

### Fixed

- D2 diagrams now render on Windows instead of showing the raw source text; files saved with Windows (CRLF) line endings are no longer skipped during diagram detection

## 0.7.7 - 2026-07-12

### Added

- Fast mode can now connect to a PlantUML server you run yourself instead of starting its own — including one on another machine in your LAN. New settings: `plantumlLocalServerAutoStart` (default on), `plantumlLocalServerHost` (default `127.0.0.1`), and the existing `plantumlLocalServerPort`
- With a fixed port, multiple VS Code windows share one local server: the first window starts it and the rest connect to it. If the window that owns the server closes, another open window automatically takes over (restarts or reconnects) instead of losing rendering
- GitHub-style alerts: `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, and `> [!CAUTION]` render as colored callouts with icons, in both the preview and HTML/PDF export. Colors adapt to the active light/dark theme

### Changed

- Updated bundled dependencies (markdown-it, mermaid, KaTeX, esbuild) to their latest compatible versions

### Fixed

- Fix Fast mode getting stuck in a "local server crashed" loop when the configured port was already taken (e.g. by a leftover server from a previous session); the extension now reuses a healthy PlantUML server already running on that port instead of failing to start a second one
- Reliably clean up a leftover local server process on the next launch (VS Code may skip shutdown cleanup on a hard exit, especially on Windows), so it no longer holds the port as a zombie
- Consecutive blockquotes (and alerts) separated by a blank line now render as visually distinct boxes instead of merging into one, matching GitHub

## 0.7.6 - 2026-06-06

### Fixed

- Fix the editor not following when you scroll the preview unless the preview was clicked first; scrolling the preview now syncs the editor immediately

## 0.7.5 - 2026-06-06

### Fixed

- Fix the source editor scrolling or drifting on its own while a preview is open (switching tabs, re-showing the preview, or scrolling the source while the preview is hidden); it now stays put and follows only when you actively scroll the preview

## 0.7.4 - 2026-05-25

### Fixed

- Fix HTML export "Responsive (Left-Aligned)" not actually left-aligning or expanding to viewport width; the body now stretches to the full window with content anchored to the left edge

### Removed

- Remove HTML export "Responsive" (centered) command — center-alignment requires a constrained width, which is incompatible with truly viewport-responsive sizing; use a fixed-width preset (640px–1440px) for centered layout, or the left-aligned responsive variant for full-width

## 0.7.3 - 2026-04-26

### Fixed

- Fix D2 diagrams becoming permanently unrenderable after a memory error; the renderer now recovers automatically without requiring a VS Code restart

### Changed

- Cache D2 diagram renders so that previously rendered diagrams display instantly

## 0.7.2 - 2026-04-24

### Fixed

- Fix D2 diagrams failing to render on Windows with `Only URLs with a scheme in: file, data, node, and electron are supported` error

## 0.7.1 - 2026-04-09

### Fixed

- Fix preview jumping back to a stale source position after scrolling the preview while the source editor was hidden
- Fix source editor not following the preview when its tab is re-opened after being hidden
- Fix sub-line scroll drift when switching focus between the preview and the source editor

## 0.7.0 - 2026-03-26

### Added

- HTML export width submenu: choose Responsive, pixel-width presets (640–1440px), or left-aligned variants from the context menu
- PDF export orientation submenu: choose Portrait or Landscape
- `pdfScale` setting to control PDF export scale — text and diagrams scale uniformly (default 0.625)

### Changed

- Renamed "Fit to Width" to "Responsive" across all languages
- Shortened "Export as HTML & Open in Browser" to "Export as HTML & Open"
- HTML/PDF responsive export now preserves user-configured diagram scale (shrinks only if overflowing)
- D2 default scale changed from 75% to 70%

### Fixed

- Fix Mermaid diagrams not rendered in PDF export
- Fix PlantUML/D2 diagrams distorted (height not scaling with width) in responsive HTML export
- Fix D2 diagrams not shrinking in responsive HTML export

## 0.6.18 - 2026-03-25

### Added

- Bulk diagram export: export all diagrams from a Markdown file as individual PNG or SVG files

### Fixed

- Fix exported SVG files containing invalid XML entities (`&nbsp;`) and comments with double hyphens
- Fix single diagram PNG export failing silently for diagrams with `&nbsp;` in SVG output

## 0.6.17 - 2026-03-23

### Changed

- Improved scroll sync smoothness and accuracy

## 0.6.16 - 2026-03-23

### Fixed

- Fix preview jumping to wrong position when editing or selecting text in the editor

## 0.6.15 - 2026-03-22

### Fixed

- Fix preview scroll jumping on startup when the editor is not at the top

## 0.6.14 - 2026-03-21

### Changed

- Faster diagram patch updates in Secure mode
- Faster diagram patch updates in Easy mode

## 0.6.13 - 2026-03-21

### Fixed

- Secure mode patch rendering no longer sends diagram content to an external server — it now correctly uses the local Java process

## 0.6.12 - 2026-03-20

### Changed

- Significantly faster preview updates when editing diagrams in large files with many diagram blocks (PlantUML, Mermaid, D2)

### Fixed

- Preview no longer scrolls unexpectedly when a diagram changes size during editing
- D2 diagrams no longer disappear with an error while typing incomplete syntax
- `stateDiagram` (v1) keyword completion now works in Mermaid blocks
- HTML export no longer writes an empty file when rendering is cancelled

## 0.6.11 - 2026-03-19

### Fixed

- Scroll sync no longer moves the active view on tab switch; only the non-active side follows
- Reduced visible scroll animation when switching between editor and preview tabs
- Local server restart or port retry could fail silently after a previous stop
- "Go to top" nav button in preview did not sync the editor scroll position on tab switch

## 0.6.10 - 2026-03-18

### Changed

- Improved multilingual README translations

## 0.6.9 - 2026-03-18

### Added

- "Open Include Source" context menu for PlantUML diagrams in the preview — right-click a diagram that uses `!include` to open the included file directly. Supports quick pick when multiple includes are present.

## 0.6.8 - 2026-03-17

### Added

- GitHub Pages documentation site with multi-language support at `yss-tazawa.github.io/plantuml-markdown-preview`
- Language switcher links updated to GitHub Pages URLs for a seamless reading experience

## 0.6.7 - 2026-03-17

### Added

- README translations in 6 languages: Japanese, Simplified Chinese, Traditional Chinese, Korean, Spanish, and Brazilian Portuguese
- UI localization for Traditional Chinese (`zh-TW`), Korean (`ko`), Spanish (`es`), and Brazilian Portuguese (`pt-BR`)
- Language switcher navigation at the top of README.md linking to all 7 language versions

## 0.6.6 - 2026-03-15

### Changed

- Snippet prefixes for diagram templates now use `tmpl-` prefix (e.g., `tmpl-seq`, `tmpl-cls`) to clearly distinguish templates from keyword completions
- Unified snippet prefixes across PlantUML, Mermaid, and D2 for the same diagram types (e.g., class diagram is now `tmpl-cls` in all three)
- Renamed Markdown snippet prefixes for consistency: `mermaid-flowchart` → `mermaid-flow`, `d2-container` → `d2-comp`

## 0.6.5 - 2026-03-15

### Added

- Color swatches and color picker for PlantUML, Mermaid, and D2 color values (`#FF0000`, `#F00`, `#Red`) in standalone files and Markdown fenced blocks
- Keyword completion for PlantUML, Mermaid, and D2 — context-aware suggestions for keywords, skinparam properties, color names, shape types, style properties, and more
- "Go to Include File" context menu: right-click on a `!include` line in `.puml` or Markdown files to open the referenced file
- Auto-refresh preview when an included file is saved

## 0.6.4 - 2026-03-15

### Added

- Status bar indicator showing the current rendering mode and local server state
- "Select Rendering Mode" command to switch between Fast, Secure, and Easy modes from the status bar or Command Palette

## 0.6.3 - 2026-03-14

### Added

- Find widget (Cmd+F / Ctrl+F) support in Diagram Viewer and standalone file previews

## 0.6.2 - 2026-03-13

### Fixed

- Preview panel could not be reopened after switching editor tabs while the preview was open

## 0.6.1 - 2026-03-13

### Fixed

- Preview no longer briefly flashes at the top of the document before jumping to the correct scroll position when opened

## 0.6.0 - 2026-03-13

### Added

- D2 diagram support — render `d2` fenced code blocks in Markdown preview, HTML export, and standalone `.d2` file preview
- D2 theme selection (19 themes) and layout engine setting (`dagre` / `elk`)
- D2 diagram scale setting — `auto` (fit container) or fixed percentage (50%–100%, default 75%)
- Syntax highlighting for `d2` fenced code blocks in Markdown
- D2 snippet templates — type `d2-sequence`, `d2-class`, `d2-er`, `d2-flow`, etc. in Markdown files to insert diagram scaffolds
- D2 snippets inside fenced blocks — type `conn`, `seq`, `class`, `sql`, etc. for diagram templates

### Fixed

- Diagram Viewer now preserves zoom level and pan position when switching tabs or when the diagram content updates

## 0.5.9 - 2026-03-11

### Changed

- Diagram Viewer now opens from the right-click context menu instead of left-clicking the diagram

## 0.5.8 - 2026-03-10

### Added

- Copy Diagram as PNG command — right-click a diagram and copy it to the clipboard instantly

### Changed

- Diagram right-click menu now shows: Copy PNG, Save PNG, Save SVG (copy first for quick access)
- Diagram context menu items appear immediately when the preview opens, without waiting for scripts to load
- Webview text right-click menu now shows Cut/Copy/Paste before export items

## 0.5.7 - 2026-03-10

### Fixed

- Fixed `!include`/`!includesub` diagrams showing wrong content when clicked in markdown preview
- Diagram viewer now updates correctly when the preview panel is hidden behind it

### Removed

- Click-to-open standalone preview feature for included file references

## 0.5.6 - 2026-03-10

### Added

- PlantUML code snippets for Markdown files — type `plantuml-sequence`, `plantuml-class`, etc. to insert full fenced code blocks
- PlantUML snippets inside fenced blocks — type `seq`, `cls`, `act`, etc. for diagram templates
- Syntax highlighting for `plantuml` fenced code blocks in Markdown
- Mermaid code snippets for Markdown files — type `mermaid-sequence`, `mermaid-flowchart`, etc. to insert full fenced code blocks
- Mermaid snippets inside fenced blocks — type `seq`, `cls`, `flow`, etc. for diagram templates
- Syntax highlighting for `mermaid` fenced code blocks in Markdown

### Changed

- Easy mode description now says "PlantUML server" instead of "external server" for clarity

## 0.5.5 - 2026-03-09

### Fixed

- Local PlantUML server not starting automatically on VS Code launch in Fast mode

## 0.5.4 - 2026-03-09

### Added

- PlantUML `!include` support — included files are resolved and rendered inline; use the toolbar reload button to refresh after editing included files
- `plantumlIncludePath` setting to specify a custom base directory for `!include` resolution
- Click an included `.puml` file reference in the diagram to open its standalone preview

### Changed

- Bundled PlantUML jar updated to 1.2026.2

### Fixed

- Diagram Viewer zoom resets to fit-to-window when the diagram updates

## 0.5.3 - 2026-03-08

### Fixed

- Non-existent `plantumlJarPath` no longer causes render errors — automatically falls back to the bundled jar with a warning
- Secure mode now checks Java availability at startup, matching Fast mode behavior

### Changed

- Notification shown when `javaPath` or `plantumlJarPath` is changed to confirm the new setting is applied

## 0.5.2 - 2026-03-08

### Fixed

- Crash when `javaPath` setting is changed to a non-existent path while the extension is running

## 0.5.1 - 2026-03-08

### Fixed

- Mermaid preview: stale error SVG (bomb icon) no longer persists in the background after fixing a syntax error

## 0.5.0 - 2026-03-08

### Added

- Standalone preview for `.puml` and `.mmd` files with pan & zoom, live updates, and theme support — no Markdown wrapper needed
- Same keyboard shortcut (`Cmd+Alt+V` / `Ctrl+Alt+V`) auto-selects based on file type
- Save as PNG / SVG from standalone diagram previews via right-click

## 0.4.10 - 2026-03-07

### Fixed

- Diagram Viewer: horizontal mouse wheel now pans the diagram instead of being ignored

## 0.4.9 - 2026-03-07

### Added

- Save any diagram as PNG or SVG via right-click in the preview or Diagram Viewer

### Changed

- Minimum VS Code version bumped from 1.82.0 to 1.83.0

## 0.4.8 - 2026-03-07

### Changed

- Diagram Viewer: translated the "1:1" button label for all languages
- Diagram Viewer: add subtle button borders for better visibility in dark themes

### Fixed

- Clicking whitespace next to a diagram no longer opens the Diagram Viewer — only clicks on the diagram itself trigger it

## 0.4.7 - 2026-03-07

### Added

- Diagram Viewer: click any PlantUML or Mermaid diagram to open a separate pan & zoom panel with live sync, theme-matched background, and localized toolbar
- `enableDiagramViewer` setting to disable the click-to-open behavior (default: `true`)
- `retainPreviewContext` setting to control whether the preview retains its content when the tab is hidden (default: `true`). Prevents unnecessary re-rendering on tab switch at the cost of slightly higher memory usage.

### Fixed

- Fix theme flash when switching between files after changing the preview theme

## 0.4.6 - 2026-03-06

### Fixed

- Preview now shows an error message when rendering fails instead of displaying stale content
- Re-focusing the editor after a render failure now retries the render automatically
- Fix a race condition that could show the wrong file's content during rapid file switches
- Preview now re-renders correctly when the panel becomes visible after being hidden

## 0.4.5 - 2026-03-06

### Added

- Navigation toolbar with go-to-top / go-to-bottom buttons
- Table of Contents (TOC) sidebar for quick heading navigation
- PDF export via headless Chromium (Chrome, Edge, or Chromium required)
- Fit-to-width HTML export option for responsive diagram scaling

## 0.4.4 - 2026-03-05

### Changed

- File switching in the preview is now faster with no flickering

### Fixed

- Scroll position is now correctly preserved when switching between files
- Preview no longer briefly shows the wrong file's content during file switches

## 0.4.3 - 2026-03-04

### Added

- Java 11+ version check at startup with actionable error message for older versions

## 0.4.2 - 2026-03-04

### Fixed

- Fix local server startup notification message

## 0.4.1 - 2026-03-04

### Fixed

- Improve scroll sync accuracy for PlantUML documents

## 0.4.0 - 2026-03-03

### Added

- **Preset modes** — single `mode` setting (`fast` / `secure` / `easy`) replaces `renderMode` and controls rendering method, debounce timing, and security defaults together
  - **Fast** (default) — local PlantUML server on localhost, instant re-renders, debounce 100ms
  - **Secure** — local rendering only, no network access, local images blocked by default, debounce 300ms
  - **Easy** — no setup required, diagram source sent to PlantUML server, debounce 300ms
- `plantumlLocalServerPort` setting — specify a fixed port for the local server (default: auto-assign)
- Debounce and `allowLocalImages` settings can still be overridden individually
- Chinese (Simplified) localization (zh-cn)

### Changed

- **Breaking:** `renderMode` setting replaced by `mode`. Existing `renderMode` values are ignored — set the new `mode` setting instead.
- **Breaking:** Settings renamed — `jarPath` → `plantumlJarPath`, `serverUrl` → `plantumlServerUrl`, `localServerPort` → `plantumlLocalServerPort`. Existing values under the old names are ignored.
- **Breaking:** `allowLocalImages` changed from boolean (`true`/`false`) to a three-option dropdown (`mode-default`/`on`/`off`). `mode-default` uses the mode preset (Fast: on, Secure: off, Easy: on). Existing `true`/`false` values are ignored — reset to `mode-default` or set `on`/`off` explicitly.
- `debounceNoDiagramChangeMs` / `debounceDiagramChangeMs` now show as empty when unset (previously showed `0`); they inherit from the selected mode preset unless explicitly overridden

### Fixed

- Fix inaccurate descriptions for `debounceNoDiagramChangeMs` / `debounceDiagramChangeMs` settings

## 0.3.6 - 2026-03-03

### Fixed

- Server render mode only showed "HTTP 400 Bad Request" for PlantUML syntax errors. Now the error diagram from the server is displayed, showing exactly where the syntax error occurred

## 0.3.5 - 2026-03-02

### Fixed

- HTML export "Open in Browser" failing on Windows when the file path contains non-ASCII characters (e.g. Japanese)
- "Rendering diagrams..." notification not appearing when switching between Markdown files
- Preview panel stealing focus when opening a file in the same editor column as the preview

## 0.3.4 - 2026-03-02

### Fixed

- Exported HTML had excessive top padding compared to the preview panel

## 0.3.3 - 2026-03-02

### Fixed

- Fix some PlantUML diagrams not rendering when a document contains duplicate diagram blocks
- Faster PlantUML rendering for documents with multiple diagrams

## 0.3.2 - 2026-03-02

### Fixed

- Java not detected on Windows when VS Code is launched from a shortcut
- Java path resolution now checks `JAVA_HOME` environment variable before falling back to `java` on PATH

## 0.3.1 - 2026-03-02

### Fixed

- Mermaid diagrams not rendering in the preview

## 0.3.0 - 2026-03-02

### Added

- **Mermaid diagram support** — render `mermaid` code blocks in the preview and HTML export using client-side mermaid.js; no Java required
- `mermaidTheme` setting — choose from 5 themes (default / dark / forest / neutral / base) with QuickPick integration
- `plantumlScale` setting — control PlantUML diagram size (auto / 70%–120%)
- `mermaidScale` setting — control Mermaid diagram size (auto / 50%–100%)
- `htmlMaxWidth` setting — set the maximum width of exported HTML (640px–1440px / none)
- `htmlAlignment` setting — set the alignment of exported HTML body (center / left)

## 0.2.2 - 2026-03-01

### Fixed

- Excessive top margin in the preview panel — now matches VS Code's built-in Markdown preview

## 0.2.1 - 2026-03-01

### Changed

- Preview no longer freezes while rendering PlantUML diagrams in local mode
- Preview opens instantly with a progress notification

### Fixed

- XSS vulnerability in error messages displayed in the preview
- Scroll sync drifting after images finish loading

## 0.2.0 - 2026-02-28

### Added

- **Server rendering mode** — render diagrams via an external PlantUML server without requiring Java; set `renderMode` to `server` and optionally configure `serverUrl`
- `renderMode` setting — choose between `local` (default) and `server`
- `serverUrl` setting — PlantUML server URL (default: `https://www.plantuml.com/plantuml`)
- Notification when Java is not found, offering to switch to server mode

### Changed

- HTML export supports server rendering mode
- PlantUML themes now work in server mode

## 0.1.9 - 2026-02-28

### Added

- Bundled PlantUML jar — no separate download required; works out of the box with Java

## 0.1.8 - 2026-02-28

### Added

- `allowLocalImages` setting — resolve relative image paths in the preview (enabled by default)
- `allowHttpImages` setting — allow loading images over HTTP in the preview (disabled by default)

## 0.1.7 - 2026-02-27

### Changed

- Tables scroll horizontally for wide content
- Long unbroken text wraps at container boundaries
- Preview uses full viewport width

### Fixed

- Unwanted horizontal scrollbar on PlantUML diagrams in HTML export

## 0.1.6 - 2026-02-27

### Changed

- Preview uses full-width left-aligned layout
- PlantUML diagrams are left-aligned in both preview and HTML export

## 0.1.5 - 2026-02-27

### Fixed

- PlantUML diagrams shrinking when the preview or browser window is narrowed

## 0.1.4 - 2026-02-26

### Fixed

- HTML export "Open in Browser" failing on Windows with non-ASCII file paths

## 0.1.3 - 2026-02-26

### Fixed

- Excessive vertical spacing inside blockquotes

## 0.1.2 - 2026-02-26

### Added

- 8 new preview themes (14 total): Atom Light, One Light, Vue, Pen Paper Coffee, Coy, VS, Atom Dark, Monokai
- Light/Dark separator labels in the theme picker

### Changed

- Default `debouncePlantUmlMs` changed from 100 to 300
- Support all PlantUML diagram types (mind map, WBS, etc.)
- Improved settings descriptions

### Fixed

- Fonts not loading in the preview panel

## 0.1.1 - 2026-02-25

### Changed

- Loading overlay no longer appears during typing and file save

## 0.1.0 - 2026-02-25

Initial release.

### Added

- **Inline PlantUML preview** — render PlantUML code blocks as SVG in the Markdown preview with real-time updates and inline error display
- **HTML export** — export Markdown to a self-contained HTML file with inline SVG diagrams
- **Bidirectional scroll sync** — anchor-based scroll mapping between editor and preview
- **Themes** — 6 preview themes with instant switching; PlantUML theme support
- **Syntax highlighting** — 190+ languages via highlight.js
- **Keyboard shortcut** — `Cmd+Alt+V` / `Ctrl+Alt+V` to open preview
- **Context menus** — explorer, editor, and webview context menu integration
- **Internationalization** — English and Japanese
