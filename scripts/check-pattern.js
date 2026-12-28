#!/usr/bin/env node
// PostToolUse hook: after Claude writes or edits a block pattern, template or template part, check it.
// Errors exit 2 so Claude sees them on stderr and fixes the file.
// Warnings go back as additionalContext and don't block.
// Anything unexpected exits 0 silently: a noisy hook is worse than a missed issue.

const fs = require('node:fs');
const path = require('node:path');
const { checkPattern, findReferences } = require('../lib/check');

// Since WordPress 6.4 a theme's patterns/ folder is scanned recursively,
// so patterns/sections/hero.php registers like patterns/hero.php.
function isPatternFile(filePath) {
	const parts = String(filePath).split(/[\\/]/);
	const name = parts.pop();
	return name.toLowerCase().endsWith('.php') && parts.some((part) => part.toLowerCase() === 'patterns');
}

const TEMPLATE_FOLDERS = new Set(['templates', 'parts']);

// Folders that would be the theme root if filePath is a block template or template part: the parent of each
// templates/ or parts/ folder above an .html file. WordPress scans both folders recursively.
function templateThemeRoots(filePath) {
	const parts = String(filePath).split(/[\\/]/);
	const name = parts.pop();
	if (!name.toLowerCase().endsWith('.html')) return [];
	const roots = [];
	parts.forEach((part, i) => {
		if (TEMPLATE_FOLDERS.has(part.toLowerCase())) roots.push(parts.slice(0, i).join('/') || '.');
	});
	return roots;
}

// Many non-WordPress projects have a templates/ folder of .html files, so only check one that sits in a theme.
function isThemeRoot(dir) {
	try {
		if (fs.existsSync(path.join(dir, 'theme.json'))) return true;
		return /^[ \t\/*#@]*Theme Name:/im.test(fs.readFileSync(path.join(dir, 'style.css'), 'utf8').slice(0, 8192));
	} catch {
		return false;
	}
}

// The theme folder a pattern, template or part belongs to: the nearest patterns/, templates/ or parts/ folder
// whose parent is a theme. Null when there is none.
function themeRootOf(filePath, themeRoot = isThemeRoot) {
	const parts = String(filePath).split(/[\\/]/);
	parts.pop();
	for (let i = parts.length - 1; i >= 0; i--) {
		if (!['patterns', ...TEMPLATE_FOLDERS].includes(parts[i].toLowerCase())) continue;
		const root = parts.slice(0, i).join('/') || '.';
		if (themeRoot(root)) return root;
	}
	return null;
}

function readHeader(file, name) {
	try {
		const match = fs.readFileSync(file, 'utf8').slice(0, 8192).match(new RegExp(`^[ \\t\\/*#@]*${name}:[ \\t]*(.+)$`, 'im'));
		return match ? match[1].trim() : null;
	} catch {
		return null;
	}
}

function phpFiles(dir) {
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries.flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return phpFiles(full);
		return entry.name.toLowerCase().endsWith('.php') ? [full] : [];
	});
}

const SKIP_FOLDERS = new Set(['patterns', 'vendor', 'node_modules']);
const MAX_PHP_FILES = 300;
const MAX_PHP_BYTES = 512 * 1024;

// PHP files outside patterns/, vendor/, node_modules/ and dot folders, up to MAX_PHP_FILES + 1 so callers can
// tell the cap was hit.
function codeFiles(dir, found = []) {
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return found;
	}
	for (const entry of entries) {
		if (found.length > MAX_PHP_FILES) break;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!entry.name.startsWith('.') && !SKIP_FOLDERS.has(entry.name.toLowerCase())) codeFiles(full, found);
		} else if (entry.name.toLowerCase().endsWith('.php')) {
			found.push(full);
		}
	}
	return found;
}

// Slugs the theme registers in PHP with register_block_pattern( 'ns/slug', ... ). `computed` is true when a call
// passes something other than a plain string literal, or a file is too large or there are too many to read,
// so the registered slugs cannot all be known.
function registeredPatterns(dir) {
	const files = codeFiles(dir);
	const result = { slugs: [], computed: files.length > MAX_PHP_FILES };
	for (const file of files.slice(0, MAX_PHP_FILES)) {
		let source;
		try {
			if (fs.statSync(file).size > MAX_PHP_BYTES) {
				result.computed = true;
				continue;
			}
			source = fs.readFileSync(file, 'utf8');
		} catch {
			continue;
		}
		for (const call of source.matchAll(/\bregister_block_pattern\s*\(\s*/g)) {
			const rest = source.slice(call.index + call[0].length, call.index + call[0].length + 512);
			const literal = rest.match(/^(?:'([^'\\]*)'|"([^"\\$]*)")\s*[,)]/);
			if (literal) result.slugs.push(literal[1] ?? literal[2]);
			else result.computed = true;
		}
	}
	return result;
}

// The theme and its parent (from style.css Template:), with what each can resolve.
function themeChain(root) {
	const themes = [root];
	const parent = readHeader(path.join(root, 'style.css'), 'Template');
	if (parent && parent !== path.basename(path.resolve(root))) {
		const parentRoot = path.join(root, '..', parent);
		if (fs.existsSync(parentRoot)) themes.push(parentRoot);
	}
	return themes.map((dir) => {
		const registered = registeredPatterns(dir);
		return {
			dir,
			slug: path.basename(path.resolve(dir)),
			textDomain: readHeader(path.join(dir, 'style.css'), 'Text Domain'),
			patternSlugs: phpFiles(path.join(dir, 'patterns'))
				.map((file) => readHeader(file, 'Slug'))
				.filter(Boolean)
				.concat(registered.slugs),
			computedPatterns: registered.computed,
		};
	});
}

const missingPart = (slug) =>
	`wp:template-part "${slug}" has no parts/${slug}.html in this theme or its parent. The editor shows "Template part has been deleted or is unavailable" and the front end renders nothing there. Fix the slug, or create the part.`;
const missingPattern = (slug) =>
	`wp:pattern "${slug}" matches no "Slug:" header in this theme's patterns/ folder or its parent's, and no register_block_pattern() call in their PHP. The editor shows an empty placeholder and the front end renders nothing there. Fix the slug, or create the pattern.`;

// Warnings for template parts and theme patterns that the theme does not have. Patterns from another
// namespace (core, plugins) and parts that name a different theme are left alone.
function missingReferences(references, filePath, themeRoot = isThemeRoot) {
	if (!references.length) return [];
	const root = themeRootOf(filePath, themeRoot);
	if (!root) return [];
	const themes = themeChain(root);
	const themeSlugs = new Set(themes.map((t) => t.slug));
	const patternSlugs = new Set(themes.flatMap((t) => t.patternSlugs));
	const patternsKnown = !themes.some((t) => t.computedPatterns);
	const namespaces = new Set(
		themes.flatMap((t) => [t.slug, t.textDomain, ...t.patternSlugs.map((s) => s.split('/')[0])]).filter(Boolean),
	);

	const warnings = [];
	for (const ref of references) {
		if (ref.block === 'template-part') {
			if (ref.theme && !themeSlugs.has(ref.theme)) continue;
			if (themes.some((t) => fs.existsSync(path.join(t.dir, 'parts', `${ref.slug}.html`)))) continue;
			warnings.push({ line: ref.line, rule: 'missing-reference', message: missingPart(ref.slug) });
		} else if (ref.block === 'pattern') {
			const namespace = ref.slug.includes('/') ? ref.slug.split('/')[0] : null;
			if (!patternsKnown || !namespace || !namespaces.has(namespace) || patternSlugs.has(ref.slug)) continue;
			warnings.push({ line: ref.line, rule: 'missing-reference', message: missingPattern(ref.slug) });
		}
	}
	return warnings;
}

function readStart(file) {
	try {
		return fs.readFileSync(file, 'utf8').slice(0, 8192);
	} catch {
		return '';
	}
}

// Other projects have patterns/ folders of PHP too (Laravel views, pattern libraries), so a file there is
// a block pattern only when its patterns/ folder sits in a theme, or it has a pattern header or block markup.
// That keeps plugin pattern folders checked. Blade views are never patterns.
function isBlockPattern(filePath, themeRoot = isThemeRoot, read = readStart) {
	if (!isPatternFile(filePath) || /\.blade\.php$/i.test(filePath)) return false;
	if (themeRootOf(filePath, themeRoot)) return true;
	const head = read(filePath);
	return /^[ \t\/*#@]*(?:Title|Slug):/im.test(head) || /<!--\s*wp:/.test(head);
}

// 'pattern', 'template' (block template or template part) or null for files the hook skips.
function fileKind(filePath, themeRoot = isThemeRoot, read = readStart) {
	if (isBlockPattern(filePath, themeRoot, read)) return 'pattern';
	return templateThemeRoots(filePath).some(themeRoot) ? 'template' : null;
}

// Keep home-directory paths out of what Claude echoes back.
function displayPath(filePath) {
	const relative = path.relative(process.cwd(), filePath);
	return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : path.basename(filePath);
}

const format = (file, findings) => findings.map((f) => `${file}:${f.line}  [${f.rule}] ${f.message}`).join('\n');

function main() {
	try {
		const input = JSON.parse(fs.readFileSync(0, 'utf8'));
		const filePath = input && input.tool_input && input.tool_input.file_path;
		const kind = filePath && fileKind(filePath);
		if (!kind) return 0;

		const source = fs.readFileSync(filePath, 'utf8');
		const { errors, warnings: found } = checkPattern(source, { kind });
		const warnings = [...found, ...missingReferences(findReferences(source), filePath)];
		const file = displayPath(filePath);

		if (errors.length) {
			process.stderr.write(`${format(file, [...errors, ...warnings])}\n`);
			return 2;
		}
		if (warnings.length) {
			process.stdout.write(
				JSON.stringify({
					hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: format(file, warnings) },
				}),
			);
		}
		return 0;
	} catch {
		return 0;
	}
}

if (require.main === module) process.exitCode = main();

module.exports = { isPatternFile, isBlockPattern, templateThemeRoots, fileKind, themeRootOf, missingReferences, registeredPatterns };
