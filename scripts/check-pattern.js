#!/usr/bin/env node
// PostToolUse hook: after Claude writes or edits a block pattern, template or template part, check it.
// Errors exit 2 so Claude sees them on stderr and fixes the file.
// Warnings go back as additionalContext and don't block.
// Anything unexpected exits 0 silently: a noisy hook is worse than a missed issue.

const fs = require('node:fs');
const path = require('node:path');
const { checkPattern } = require('../lib/check');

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

// 'pattern', 'template' (block template or template part) or null for files the hook skips.
function fileKind(filePath, themeRoot = isThemeRoot) {
	if (isPatternFile(filePath)) return 'pattern';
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

		const { errors, warnings } = checkPattern(fs.readFileSync(filePath, 'utf8'), { kind });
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

module.exports = { isPatternFile, templateThemeRoots, fileKind };
