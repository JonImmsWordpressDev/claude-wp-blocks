// Checks a block pattern file's markup for the mistakes that break it in the editor.
// Pure: source text in, findings out. The hook script does the file and exit-code work.

const MOSTLY_HTML_RATIO = 0.6;

const BARE_COMMENT =
	'Bare HTML comment between blocks. The editor turns it into a Classic block, and the first save writes it back as an empty paragraph. Use <?php /* ... */ ?> instead.';
const nestedComment = (block) =>
	`HTML comment inside wp:${block}'s markup. Put notes in <?php /* ... */ ?> instead, so they never reach the page.`;
// Block templates and template parts are plain .html files, so there is no PHP comment to move a note into.
const BARE_COMMENT_TEMPLATE =
	'Bare HTML comment between blocks. The editor turns it into a Classic block, and the first save writes it back as an empty paragraph. Remove it: template files are plain HTML, so PHP comments are not available.';
const nestedCommentTemplate = (block) =>
	`HTML comment inside wp:${block}'s markup. Remove it, so it never reaches the page.`;
const IMAGE_DIMENSIONS =
	'width or height on the image tag inside wp:image makes the block invalid in the editor. Remove them, and reserve space with CSS aspect-ratio on the figure, or set the size through the block\'s own "width" / "height" attributes.';
const classMismatch = (block, missing) =>
	`wp:${block} sets className ${missing.map((c) => `"${c}"`).join(', ')} in its delimiter, but the block's first element doesn't have ${missing.length > 1 ? 'those classes' : 'that class'}. The editor reads the class from the markup, so it is dropped on the first save. Add it to the element's class attribute.`;
const imageClasses = (element, missing) =>
	`wp:image's attributes give the ${element} ${missing.length > 1 ? 'the classes' : 'the class'} ${missing.map((c) => `"${c}"`).join(', ')}, but the markup doesn't have ${missing.length > 1 ? 'them' : 'it'}. The editor rebuilds the markup from the attributes, so the block shows as invalid or is rewritten on the first save. Add ${missing.length > 1 ? 'them' : 'it'} to the ${element}'s class attribute.`;
// URLs that only resolve on the site the pattern was written on.
const SITE_URL = /\bhttps?:\/\/[^\s"'<>()\\]+|(?<=["'(=\s])\/\/[^\s"'<>()\\]+|(?<=["'(=])\/wp-content\/uploads\/[^\s"'<>()\\]*/gi;
// *.localhost is loopback (RFC 6761); *.ddev.site and *.lndo.site are the DDEV and Lando defaults.
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|.+\.(?:local|test|localhost|ddev\.site|lndo\.site))$/i;
const siteUrl = (url, why, template) =>
	`"${url}" ${why}, so it breaks on any other site. ` +
	(template
		? "Template files can't run PHP: for an image or file, ship it in the theme's assets folder, put it in a pattern that prints it with get_theme_file_uri( 'assets/...' ), and include that pattern here. For a link, use a path relative to the site root."
		: "For an image or file, ship it in the theme's assets folder and print it with <?php echo esc_url( get_theme_file_uri( 'assets/...' ) ); ?>. For a link, use a path relative to the site root.");
// The attribute each block keeps its media library ID in.
const MEDIA_ID_ATTRIBUTES = { image: 'id', cover: 'id', 'media-text': 'mediaId', gallery: 'ids' };
const mediaId = (block, key, value) => {
	const many = Array.isArray(value);
	const items = many ? `items ${value.join(', ')}` : `item ${value}`;
	const classes = block === 'image' || block === 'cover' ? `, and the wp-image-${value} class with it` : '';
	return `wp:${block} points at media library ${items} ("${key}"), which ${many ? 'are different files' : 'is a different file'} or none at all on another site. Leave "${key}" out${classes}.`;
};

const notAnObject = (block) =>
	`wp:${block}'s delimiter has text after the block name that isn't a JSON object. Gutenberg doesn't read it as a block delimiter, so the content becomes a Classic block. Write the attributes as JSON, like <!-- wp:${block} {"className":"lead"} -->.`;
const invalidJson = (block, reason) =>
	`wp:${block}'s attributes aren't valid JSON (${reason}). The editor drops them all, so className, layout, align and the rest are lost. Check for a trailing comma, single quotes or unquoted keys.`;

const MOSTLY_HTML =
	'Most of this pattern is wp:html, which shows as a code box in the editor. Rebuild it with native blocks and keep wp:html for small pieces.';

const NAME = '([a-z0-9-]+(?:\\/[a-z0-9-]+)?)';
const CLOSER = new RegExp(`^\\/wp:${NAME}\\s*$`);
// A name followed straight by { is matched too, so a missing space before the attributes is reported as such.
const OPENER = new RegExp(`^wp:${NAME}((?:\\s|\\{)[\\s\\S]*)?$`);

// Blocks whose content is raw: wp:html, and the <!--more--> / <!--nextpage--> markers core serializes.
const RAW_BLOCKS = new Set(['html', 'more', 'nextpage']);

// Covers <?php in any case, <?= and short <? tags. An unterminated tag runs to the end of the file, as PHP itself treats it.
const PHP = /<\?(?:php|=|\s)[\s\S]*?(?:\?>|$)/gi;

const IMG_TAG = /<img\b[^>]*>/gi;
const SIZE_ATTRIBUTE = /\s(?:width|height)\s*=/i;

// core/image keeps width and height as block attributes and saves them as inline style, so HTML attributes never match.
function imageDimensionErrors(markup, start, end) {
	const errors = [];
	const content = markup.slice(start, end);
	let tag;
	IMG_TAG.lastIndex = 0;
	while ((tag = IMG_TAG.exec(content))) {
		if (SIZE_ATTRIBUTE.test(tag[0])) {
			errors.push({ line: lineAt(markup, start + tag.index), rule: 'image-dimensions', message: IMAGE_DIMENSIONS });
		}
	}
	return errors;
}

const FIRST_TAG = /^\s*(<[a-z][^>]*>)/i;
const CLASS_ATTRIBUTE = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

// Classes from the delimiter's "className" that the block's first element lacks. Null when it can't be judged:
// attrs that aren't JSON, no className, content that doesn't start with an element, or PHP inside that tag.
function missingClasses(attrs, source, markup, contentStart) {
	let parsed;
	try {
		parsed = JSON.parse(attrs);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed.className !== 'string') return null;
	const wanted = parsed.className.split(/\s+/).filter(Boolean);
	if (wanted.length === 0) return null;

	const tag = markup.slice(contentStart).match(FIRST_TAG);
	if (!tag) return null;
	const tagStart = contentStart + tag[0].length - tag[1].length;
	if (/<\?/.test(source.slice(tagStart, tagStart + tag[1].length))) return null;

	const value = tag[1].match(CLASS_ATTRIBUTE);
	const present = new Set(value ? (value[1] ?? value[2] ?? value[3]).split(/\s+/) : []);
	const missing = wanted.filter((c) => !present.has(c));
	return missing.length ? missing : null;
}

const FIRST_FIGURE = /^\s*(<figure\b[^>]*>)/i;
const FIRST_IMG = /<img\b[^>]*>/i;
const QUOTED_VALUE = /=\s*("[^"]*"|'[^']*')/g;

const classesOf = (tag) => {
	const value = tag.match(CLASS_ATTRIBUTE);
	return new Set(value ? (value[1] ?? value[2] ?? value[3]).split(/\s+/) : []);
};

// PHP in a tag can print classes when it sits inside the class value or outside every quoted value.
// PHP inside another attribute's value (an echoed src, say) can't. The tag is read from the PHP-blanked markup.
function phpMayPrintClass(source, tagStart, tag) {
	const original = source.slice(tagStart, tagStart + tag.length);
	if (!/<\?/.test(original)) return false;
	const safe = [];
	let value;
	QUOTED_VALUE.lastIndex = 0;
	while ((value = QUOTED_VALUE.exec(tag))) {
		const isClass = /\sclass\s*$/i.test(tag.slice(0, value.index));
		if (!isClass) safe.push([value.index, value.index + value[0].length]);
	}
	const php = /<\?/g;
	let at;
	while ((at = php.exec(original))) {
		if (!safe.some(([from, to]) => at.index > from && at.index < to)) return true;
	}
	return false;
}

// core/image writes classes from its own attributes: size-*, align* and is-resized on the figure, wp-image-<id> on the img.
// Judged only when the attributes are plain JSON and the content starts with a <figure> (older saves wrapped it in a div).
function imageClassErrors(block, source, markup, end) {
	if (!block.attrs || /<\?/.test(source.slice(block.attrsStart, block.attrsStart + block.attrs.length))) return [];
	let attrs;
	try {
		attrs = JSON.parse(block.attrs);
	} catch {
		return [];
	}
	if (!attrs || typeof attrs !== 'object') return [];

	const content = markup.slice(block.contentStart, end);
	const figure = content.match(FIRST_FIGURE);
	if (!figure) return [];
	const errors = [];
	const check = (element, tag, tagStart, wanted) => {
		if (wanted.length === 0 || phpMayPrintClass(source, tagStart, tag)) return;
		const present = classesOf(tag);
		const missing = wanted.filter((c) => !present.has(c));
		if (missing.length) errors.push({ line: lineAt(markup, tagStart), rule: 'image-classes', message: imageClasses(element, missing) });
	};

	const figureStart = block.contentStart + figure[0].length - figure[1].length;
	const figureWanted = [];
	if (typeof attrs.sizeSlug === 'string' && attrs.sizeSlug) figureWanted.push(`size-${attrs.sizeSlug}`);
	if (typeof attrs.align === 'string' && attrs.align) figureWanted.push(`align${attrs.align}`);
	if (attrs.width || attrs.height) figureWanted.push('is-resized');
	check('figure', figure[1], figureStart, figureWanted);

	const img = content.match(FIRST_IMG);
	if (img && (typeof attrs.id === 'number' || typeof attrs.id === 'string') && attrs.id) {
		check('img', img[0], block.contentStart + img.index, [`wp-image-${attrs.id}`]);
	}
	return errors;
}

// Each distinct site-only URL once, at its first line. PHP is already blanked, so URLs PHP prints are skipped.
function siteUrlWarnings(markup, template) {
	const warnings = [];
	const seen = new Set();
	let match;
	SITE_URL.lastIndex = 0;
	while ((match = SITE_URL.exec(markup))) {
		const url = match[0];
		if (seen.has(url)) continue;
		const rest = url.startsWith('/wp-content/') ? '' : url.replace(/^(?:https?:)?\/\//i, '');
		// An IPv6 host is bracketed and holds colons, so it can't be split on the port separator.
		const host = rest.startsWith('[') ? rest.slice(0, rest.indexOf(']') + 1) : rest.split(/[/:?#]/)[0];
		let why = null;
		if (host && LOCAL_HOST.test(host)) why = `points at ${host}, a local development host`;
		else if (/\/wp-content\/uploads\//i.test(url)) why = "points at this site's media library uploads";
		if (!why) continue;
		seen.add(url);
		warnings.push({ line: lineAt(markup, match.index), rule: 'site-specific', message: siteUrl(url, why, template) });
	}
	return warnings;
}

// A media library ID in the delimiter of a block that keeps one. Not judged when PHP prints the attributes.
function mediaIdWarning(name, attrs, source, attrsStart) {
	const key = MEDIA_ID_ATTRIBUTES[name];
	if (!key || !attrs || /<\?/.test(source.slice(attrsStart, attrsStart + attrs.length))) return null;
	let parsed;
	try {
		parsed = JSON.parse(attrs);
	} catch {
		return null;
	}
	const value = parsed && typeof parsed === 'object' ? parsed[key] : undefined;
	const present = Array.isArray(value) ? value.length > 0 : (typeof value === 'number' || typeof value === 'string') && Boolean(value);
	return present ? mediaId(name, key, value) : null;
}

// Attributes Gutenberg's parser can't read: text that isn't {...} makes the delimiter a plain comment, and {...}
// that isn't JSON leaves the block with no attributes. Not judged when PHP prints the attributes.
function delimiterAttributesError(name, attrs, source, attrsStart) {
	if (!attrs || /<\?/.test(source.slice(attrsStart, attrsStart + attrs.length))) return null;
	if (!attrs.startsWith('{') || !attrs.endsWith('}')) return notAnObject(name);
	try {
		JSON.parse(attrs);
	} catch (error) {
		return invalidJson(name, error.message.replace(/\s*\(line \d+ column \d+\)$/, ''));
	}
	return null;
}

// Blank out PHP so it can't be mistaken for markup, keeping newlines so line numbers hold.
function stripPhp(source) {
	return source.replace(PHP, (php) => php.replace(/[^\r\n]/g, ' '));
}

// PHP that prints block delimiters makes balance impossible to judge from the source.
const phpPrintsDelimiters = (source) => (source.match(PHP) || []).some((php) => /<!--\s*\/?wp:/.test(php));

function lineAt(text, index) {
	let line = 1;
	for (let i = 0; i < index; i++) if (text[i] === '\n') line++;
	return line;
}

const nonWhitespace = (text) => text.replace(/\s/g, '').length;

// Serialized core blocks drop the "core/" prefix, but either form is valid.
const normalize = (name) => name.replace(/^core\//, '');

// options.kind: 'pattern' (default, a patterns/*.php file) or 'template' (a templates/ or parts/ .html file).
function checkPattern(source, { kind = 'pattern' } = {}) {
	const template = kind === 'template';
	const markup = stripPhp(source);
	const errors = [];
	const warnings = [];
	const stack = [];
	let htmlChars = 0;
	let htmlBlocks = 0;

	const comment = /<!--([\s\S]*?)-->/g;
	let match;
	while ((match = comment.exec(markup))) {
		const raw = match[1];
		const inner = raw.trim();
		const line = lineAt(markup, match.index);
		const top = stack[stack.length - 1];
		const closer = inner.match(CLOSER);
		const opener = closer ? null : inner.match(OPENER);

		// Inside a raw block everything is content until its own closer.
		if (top && RAW_BLOCKS.has(top.name) && !(closer && normalize(closer[1]) === top.name)) continue;

		// Gutenberg's parser needs whitespace after <!--, between the name and its attributes, and before -->
		// (or /--> on a self-closing block). Without it the delimiter is read as a plain comment.
		// Keep treating it as a delimiter for balance.
		if (closer || opener) {
			const selfClosing = Boolean(opener) && inner.endsWith('/');
			const attrsTouchName = Boolean(opener && opener[2] && opener[2].startsWith('{'));
			if (attrsTouchName || !/^\s/.test(raw) || !(selfClosing ? /\s\/$/ : /\s$/).test(raw)) {
				const name = (closer || opener)[1];
				const attrs = attrsTouchName ? ' {...}' : '';
				const fixed = closer
					? `<!-- /wp:${name} -->`
					: selfClosing
						? `<!-- wp:${name}${attrs || ' ...'} /-->`
						: `<!-- wp:${name}${attrs} -->`;
				errors.push({
					line,
					rule: 'delimiter-spacing',
					message: `Block delimiter is missing a space. Write it as ${fixed}. Gutenberg reads it as a plain comment, which becomes a Classic block.`,
				});
			}
		}

		if (closer) {
			const name = normalize(closer[1]);
			if (top && top.name === name) {
				stack.pop();
				if (name === 'image') {
					errors.push(...imageDimensionErrors(markup, top.contentStart, match.index));
					errors.push(...imageClassErrors(top, source, markup, match.index));
				}
				if (name === 'html') {
					htmlBlocks++;
					htmlChars += nonWhitespace(markup.slice(top.contentStart, match.index));
				}
				continue;
			}
			errors.push({
				line,
				rule: 'unbalanced',
				message: top
					? `<!-- /wp:${name} --> closes a block, but the open block is wp:${top.name} (line ${top.line}).`
					: `<!-- /wp:${name} --> has no matching opener.`,
			});
			const at = stack.map((b) => b.name).lastIndexOf(name);
			if (at !== -1) stack.length = at;
		} else if (opener) {
			const name = normalize(opener[1]);
			const attrs = opener[2] ? opener[2].replace(/\/$/, '').trim() : '';
			const attrsStart = attrs ? match.index + match[0].indexOf(attrs) : 0;
			const badAttrs = delimiterAttributesError(name, attrs, source, attrsStart);
			if (badAttrs) errors.push({ line, rule: 'delimiter-attributes', message: badAttrs });
			const media = mediaIdWarning(name, attrs, source, attrsStart);
			if (media) warnings.push({ line, rule: 'site-specific', message: media });
			if (inner.endsWith('/')) continue;
			const contentStart = match.index + match[0].length;
			if (!RAW_BLOCKS.has(name) && opener[2]) {
				const missing = missingClasses(opener[2].trim(), source, markup, contentStart);
				if (missing) warnings.push({ line, rule: 'class-mismatch', message: classMismatch(name, missing) });
			}
			stack.push({ name, line, contentStart, attrs, attrsStart });
		} else if (top) {
			warnings.push({ line, rule: 'bare-comment', message: (template ? nestedCommentTemplate : nestedComment)(top.name) });
		} else {
			errors.push({ line, rule: 'bare-comment', message: template ? BARE_COMMENT_TEMPLATE : BARE_COMMENT });
		}
	}

	for (const block of stack) {
		errors.push({ line: block.line, rule: 'unbalanced', message: `<!-- wp:${block.name} --> is never closed.` });
	}

	if (phpPrintsDelimiters(source)) {
		for (let i = errors.length - 1; i >= 0; i--) {
			if (errors[i].rule !== 'unbalanced') continue;
			const [finding] = errors.splice(i, 1);
			warnings.unshift({ ...finding, message: `${finding.message} PHP in this file prints block delimiters, so check this by hand.` });
		}
	}

	const total = nonWhitespace(markup);
	if (htmlBlocks > 0 && total > 0 && htmlChars / total >= MOSTLY_HTML_RATIO) {
		warnings.push({ line: 1, rule: 'mostly-html', message: MOSTLY_HTML });
	}

	warnings.push(...siteUrlWarnings(markup, template));

	errors.sort((a, b) => a.line - b.line);
	warnings.sort((a, b) => a.line - b.line);
	return { errors, warnings };
}

// Blocks that point at another theme file by slug. The hook script checks the slug exists.
const REFERENCE_BLOCKS = new Set(['template-part', 'pattern']);

// { line, block, slug, theme? } for each wp:template-part and wp:pattern delimiter with a plain string slug.
// Skips delimiters inside raw blocks, and any whose attributes PHP prints or that aren't JSON.
function findReferences(source) {
	const markup = stripPhp(source);
	const references = [];
	let raw = null;
	const comment = /<!--([\s\S]*?)-->/g;
	let match;
	while ((match = comment.exec(markup))) {
		const inner = match[1].trim();
		const closer = inner.match(CLOSER);
		if (raw) {
			if (closer && normalize(closer[1]) === raw) raw = null;
			continue;
		}
		const opener = closer ? null : inner.match(OPENER);
		if (!opener) continue;
		const name = normalize(opener[1]);
		if (RAW_BLOCKS.has(name) && !inner.endsWith('/')) raw = name;
		if (!REFERENCE_BLOCKS.has(name) || /<\?/.test(source.slice(match.index, match.index + match[0].length))) continue;
		let attrs;
		try {
			attrs = JSON.parse((opener[2] || '').replace(/\/$/, '').trim());
		} catch {
			continue;
		}
		if (!attrs || typeof attrs.slug !== 'string' || !attrs.slug.trim()) continue;
		const reference = { line: lineAt(markup, match.index), block: name, slug: attrs.slug.trim() };
		if (typeof attrs.theme === 'string' && attrs.theme) reference.theme = attrs.theme;
		references.push(reference);
	}
	return references;
}

module.exports = { checkPattern, findReferences };
