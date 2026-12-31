# WP Blocks for Claude Code

Claude Code writes WordPress block patterns that break in the editor: `wp:html` boxes nobody can edit, stray comments that become Classic blocks and then empty paragraphs, edits that never reach the pages using them. This plugin gives Claude the rules, checks every pattern file it writes, and adds a command to refresh a page from its pattern.

## Install

```
/plugin marketplace add JonImmsWordpressDev/claude-dashboard
/plugin install wp-blocks@jonimms
```

Restart Claude Code after installing. Requires Node.js 18 or newer for the check. The refresh command also needs WP-CLI.

## The rules

Claude loads these when it works on patterns, templates or template parts. Full reasons and examples are in [skills/block-patterns/SKILL.md](skills/block-patterns/SKILL.md).

1. Default to native blocks, with `className` for BEM-style hooks.
2. Use `wp:html` only when it earns its keep, and keep it small.
3. NEVER put bare HTML comments between blocks. Use `<?php /* ... */ ?>`.
4. Reset theme.json's default `<p>` margin when a `div` or `span` becomes a paragraph.
5. Patterns are templates, not live references. Editing the file doesn't update existing pages.

## What the check catches

After Claude writes or edits a `.php` file inside a `patterns/` folder, including subfolders like `patterns/sections/` (WordPress 6.4+ registers those too), the plugin checks it when it is a block pattern: the `patterns/` folder sits in a theme, or the file has a `Title:` or `Slug:` header or `<!-- wp:` block markup, so plugin pattern folders are checked and other projects' `patterns/` folders (Laravel views, for example) are left alone. `.blade.php` files are never checked. It also checks block templates and template parts: `.html` files inside a theme's `templates/` or `parts/` folder (a theme is a folder with `theme.json`, or a `style.css` with a `Theme Name:` header, so other projects' `templates/` folders are left alone). In those files the bare-comment message says to remove the comment, since PHP comments aren't available in plain HTML. The checks:

- **bare-comment** (error) — an HTML comment between blocks. A comment inside a block's own markup is a warning.
- **delimiter-spacing** (error) — a delimiter written without spaces, like `<!--wp:paragraph-->` or `<!-- wp:paragraph{"className":"lead"} -->`. Gutenberg reads it as a plain comment.
- **delimiter-attributes** (error): a delimiter whose attributes Gutenberg can't read. Attributes that aren't valid JSON (a trailing comma, single quotes, unquoted keys) are dropped, so `className`, `layout`, `align` and the rest are lost; text that isn't a JSON object, like `<!-- wp:paragraph class="lead" -->`, stops it being a delimiter at all, so the content becomes a Classic block. Skipped when PHP prints the attributes.
- **unbalanced** (error) — a block that isn't closed, or a closer for the wrong block.
- **image-dimensions** (error): `width` or `height` on the image tag inside `wp:image`. The block keeps its size in its own attributes, so the editor marks it invalid.
- **image-classes** (error): a class that `wp:image` writes from its own attributes is missing from its markup: `size-<sizeSlug>`, `align<align>` or `is-resized` (when `width` or `height` is set) on the figure, or `wp-image-<id>` on the image tag. The editor rebuilds the markup from the attributes, so the block shows as invalid or is rewritten on the first save. Skipped when PHP could print those classes.
- **class-mismatch** (warning): the delimiter's `className` has a class that the block's first element doesn't. The editor reads classes from the markup, so the class is lost on the first save. Skipped when PHP prints that element's tag.
- **mostly-html** (warning) — most of the pattern is `wp:html`.
- **missing-reference** (warning): a `wp:template-part` slug with no `parts/<slug>.html`, or a `wp:pattern` slug in the theme's own namespace that no `Slug:` header in `patterns/` and no `register_block_pattern( '<slug>', ... )` call in the theme's other PHP files (not `vendor/` or `node_modules/`) registers, in the theme or its parent (from `style.css` `Template:`). When a `register_block_pattern()` call passes a computed slug, the pattern part of the check is skipped for that theme, since its slugs cannot be known. The editor shows the part as unavailable or the pattern as empty, and the front end renders nothing. Core and plugin patterns, and parts that name another theme, are left alone.
- **site-specific** (warning): a reference that only works on the site the file was written on: a URL on a local development host (`localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`, `*.local`, `*.test`, `*.localhost`, `*.ddev.site`, `*.lndo.site`), a URL or path into `/wp-content/uploads/`, or a media library ID (`id` on `wp:image` and `wp:cover`, `mediaId` on `wp:media-text`, `ids` on `wp:gallery`). On another site the image is broken or a different file. Skipped where PHP prints the value.

Errors go straight back to Claude, which fixes the file in the same turn. Warnings are passed along without blocking. Every other file is skipped, and if anything goes wrong the check stays quiet rather than getting in the way.

## Refreshing a page from its pattern

```
/wp-blocks:refresh-page about-page 42
```

This replaces the whole content of post 42 with `patterns/about-page.php` from the active theme, so use it with full-page patterns. A one-section pattern like a hero would leave the page with only that section. For a pattern in a subfolder, give its path, like `/wp-blocks:refresh-page pages/about 42`; plain `about` also works when only one subfolder has an `about.php`. Claude shows you the post's title, type and status first, with how many blocks the post and the pattern have, and warns you when the post has more blocks than the pattern. Nothing changes until you confirm. A revision of the current content is kept first, so you can undo it from the post's Revisions screen. When the post cannot keep one (revisions are off for it, or limited to one), Claude warns you before the change and shows a command to save a copy.

Run Claude from the site's root folder, or tell it the WordPress path. On Local, start Claude from the site shell.

## Pairs well with

- [WordPress/agent-skills](https://github.com/WordPress/agent-skills) — the WordPress project's own skills for block development, themes, plugins, WP-CLI and the REST API.

## Also by me

[Claude Mission Control](https://github.com/JonImmsWordpressDev/claude-dashboard) — one page that shows every Claude Code session on your machine, what it costs, and which one is waiting on you.

## License

MIT
