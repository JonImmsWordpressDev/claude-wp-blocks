const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isPatternFile, isBlockPattern, templateThemeRoots, fileKind, themeRootOf, registeredPatterns } = require('../scripts/check-pattern');

const script = path.join(__dirname, '..', 'scripts', 'check-pattern.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wpb-'));
const patterns = path.join(tmp, 'theme', 'patterns');
fs.mkdirSync(patterns, { recursive: true });

function copy(name) {
	const dest = path.join(patterns, name);
	fs.copyFileSync(path.join(__dirname, 'fixtures', name), dest);
	return dest;
}

function run(input) {
	return spawnSync('node', [script], { input, encoding: 'utf8', cwd: tmp });
}

const write = (file_path) => JSON.stringify({ tool_name: 'Write', tool_input: { file_path, content: 'ignored' } });

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('isPatternFile matches php files inside patterns/, at any depth', () => {
	assert.strictEqual(isPatternFile('/a/theme/patterns/hero.php'), true);
	assert.strictEqual(isPatternFile('C:\\a\\theme\\patterns\\hero.php'), true);
	assert.strictEqual(isPatternFile('/a/theme/patterns/archive/hero.php'), true);
	assert.strictEqual(isPatternFile('/a/theme/patterns/sections/home/hero.php'), true);
	assert.strictEqual(isPatternFile('C:\\a\\theme\\patterns\\archive\\hero.php'), true);
	assert.strictEqual(isPatternFile('/a/theme/patterns/archive/hero.html'), false);
	assert.strictEqual(isPatternFile('/a/theme/template-parts/patterns.php'), false);
	assert.strictEqual(isPatternFile('/a/theme/patterns/hero.html'), false);
	assert.strictEqual(isPatternFile('/a/functions.php'), false);
});

test('isPatternFile ignores case in the folder name and extension', () => {
	assert.strictEqual(isPatternFile('/a/theme/patterns/hero.PHP'), true);
	assert.strictEqual(isPatternFile('C:\\a\\theme\\Patterns\\hero.php'), true);
	assert.strictEqual(isPatternFile('/a/theme/Patterns/archive/hero.php'), true);
});

test('a bare comment after Write blocks with exit 2 and names the line', () => {
	const result = run(write(copy('bad-bare-comment.php')));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /bare-comment/);
	assert.match(result.stderr, /:8/);
	assert.doesNotMatch(result.stderr, new RegExp(os.tmpdir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a pattern in a subfolder of patterns/ is checked too', () => {
	const dest = path.join(patterns, 'sections', 'bad-bare-comment.php');
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(path.join(__dirname, 'fixtures', 'bad-bare-comment.php'), dest);
	const result = run(write(dest));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /bare-comment/);
});

test('an Edit payload is checked from the file on disk', () => {
	const file_path = copy('bad-bare-comment.php');
	const input = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path, old_string: 'x', new_string: 'y' } });
	assert.strictEqual(run(input).status, 2);
});

test('warnings only: exit 0 with additionalContext JSON', () => {
	const result = run(write(copy('bad-mostly-html.php')));
	assert.strictEqual(result.status, 0);
	const out = JSON.parse(result.stdout);
	assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PostToolUse');
	assert.match(out.hookSpecificOutput.additionalContext, /mostly-html/);
});

test('a clean pattern: exit 0, no output', () => {
	const result = run(write(copy('good-native.php')));
	assert.strictEqual(result.status, 0);
	assert.strictEqual(result.stdout, '');
	assert.strictEqual(result.stderr, '');
});

test('a file outside patterns/: exit 0, no output', () => {
	const file = path.join(tmp, 'functions.php');
	fs.writeFileSync(file, '<!-- stray -->');
	const result = run(write(file));
	assert.strictEqual(result.status, 0);
	assert.strictEqual(result.stdout + result.stderr, '');
});

test('stdin that is not JSON: exit 0, no output', () => {
	const result = run('not json');
	assert.strictEqual(result.status, 0);
	assert.strictEqual(result.stdout + result.stderr, '');
});

test('a pattern path that does not exist: exit 0, no output', () => {
	const result = run(write(path.join(patterns, 'missing.php')));
	assert.strictEqual(result.status, 0);
	assert.strictEqual(result.stdout + result.stderr, '');
});

test('templateThemeRoots: the parent of each templates/ or parts/ folder above an .html file', () => {
	assert.deepStrictEqual(templateThemeRoots('/a/theme/templates/home.html'), ['/a/theme']);
	assert.deepStrictEqual(templateThemeRoots('/a/theme/parts/header.html'), ['/a/theme']);
	assert.deepStrictEqual(templateThemeRoots('/a/theme/templates/shop/single.HTML'), ['/a/theme']);
	assert.deepStrictEqual(templateThemeRoots('C:\\a\\theme\\Parts\\header.html'), ['C:/a/theme']);
	assert.deepStrictEqual(templateThemeRoots('templates/home.html'), ['.']);
	assert.deepStrictEqual(templateThemeRoots('/a/theme/templates/home.php'), []);
	assert.deepStrictEqual(templateThemeRoots('/a/theme/home.html'), []);
});

test('fileKind: patterns always, templates only inside a theme', () => {
	const theme = (dir) => dir === '/a/theme';
	assert.strictEqual(fileKind('/a/theme/patterns/hero.php', theme), 'pattern');
	assert.strictEqual(fileKind('/a/theme/templates/home.html', theme), 'template');
	assert.strictEqual(fileKind('/a/theme/parts/footer.html', theme), 'template');
	assert.strictEqual(fileKind('/a/app/templates/email.html', theme), null);
	assert.strictEqual(fileKind('/a/theme/patterns/hero.html', theme), null);
	assert.strictEqual(fileKind('/a/functions.php', theme), null);
});

test('isBlockPattern: a theme pattern, or a file with a pattern header or block markup', () => {
	const theme = (dir) => dir === '/a/theme';
	const read = (text) => () => text;
	assert.strictEqual(isBlockPattern('/a/theme/patterns/hero.php', theme, read('')), true);
	assert.strictEqual(isBlockPattern('/a/plugin/patterns/hero.php', theme, read('<?php\n/**\n * Title: Hero\n */')), true);
	assert.strictEqual(isBlockPattern('/a/plugin/patterns/hero.php', theme, read(' * Slug: acme/hero')), true);
	assert.strictEqual(isBlockPattern('/a/plugin/patterns/hero.php', theme, read('<!-- wp:paragraph --><p>Hi</p>')), true);
	assert.strictEqual(isBlockPattern('/a/app/patterns/card.php', theme, read('<!-- Card -->\n<div class="card"></div>')), false);
	assert.strictEqual(isBlockPattern('/a/app/patterns/card.blade.php', theme, read('<!-- wp:paragraph -->')), false);
	assert.strictEqual(isBlockPattern('/a/theme/patterns/card.BLADE.php', theme, read('')), false);
	assert.strictEqual(isBlockPattern('/a/theme/patterns/hero.html', theme, read('<!-- wp:paragraph -->')), false);
});

test('a Laravel view in a patterns/ folder outside WordPress: exit 0, no output', () => {
	const dir = path.join(tmp, 'laravel', 'resources', 'views', 'patterns');
	fs.mkdirSync(dir, { recursive: true });
	const blade = path.join(dir, 'card.blade.php');
	const view = path.join(dir, 'card.php');
	const markup = '<!-- Card used on the pricing page -->\n<div class="card">\n  <h3>{{ $title }}</h3>\n</div>\n';
	fs.writeFileSync(blade, markup);
	fs.writeFileSync(view, markup);
	for (const file of [blade, view]) {
		const result = run(write(file));
		assert.strictEqual(result.status, 0);
		assert.strictEqual(result.stdout + result.stderr, '');
	}
});

test('a plugin pattern with a Title header is still checked outside a theme', () => {
	const dest = path.join(tmp, 'plugin', 'patterns', 'bad-bare-comment.php');
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(path.join(__dirname, 'fixtures', 'bad-bare-comment.php'), dest);
	const result = run(write(dest));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /bare-comment/);
});

test('a pattern without a header is still checked when it holds block markup', () => {
	const dest = path.join(tmp, 'plugin', 'patterns', 'no-header.php');
	fs.writeFileSync(dest, '<!-- wp:paragraph --><p>One</p><!-- /wp:paragraph -->\n<!-- Divider -->\n');
	const result = run(write(dest));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /bare-comment/);
});

function themeFile(root, rel, marker) {
	const dest = path.join(tmp, root, rel);
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(path.join(__dirname, 'fixtures', 'bad-bare-comment-template.html'), dest);
	if (marker) fs.writeFileSync(path.join(tmp, root, marker[0]), marker[1]);
	return dest;
}

test('a block template in a theme with theme.json is checked, with the template message', () => {
	const result = run(write(themeFile('block-theme', 'templates/home.html', ['theme.json', '{}'])));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /home\.html:2 {2}\[bare-comment\] .*Remove it/);
	assert.doesNotMatch(result.stderr, /<\?php/);
});

test('a template part in a theme with only a style.css header is checked', () => {
	const result = run(write(themeFile('classic-header', 'parts/header.html', ['style.css', '/*\nTheme Name: Acme\n*/\n'])));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /bare-comment/);
});

test('an .html file in a templates/ folder outside a theme: exit 0, no output', () => {
	const result = run(write(themeFile('web-app', 'templates/email.html', ['style.css', 'body { margin: 0; }'])));
	assert.strictEqual(result.status, 0);
	assert.strictEqual(result.stdout + result.stderr, '');
});

test('themeRootOf: the nearest patterns/, templates/ or parts/ folder whose parent is a theme', () => {
	const theme = (dir) => dir === '/a/theme';
	assert.strictEqual(themeRootOf('/a/theme/patterns/sections/hero.php', theme), '/a/theme');
	assert.strictEqual(themeRootOf('/a/theme/templates/home.html', theme), '/a/theme');
	assert.strictEqual(themeRootOf('C:\\a\\theme\\parts\\header.html', () => true), 'C:/a/theme');
	assert.strictEqual(themeRootOf('/a/app/templates/home.html', theme), null);
});

function referenceTheme() {
	const root = path.join(tmp, 'refs');
	const put = (rel, text) => {
		const dest = path.join(root, rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, text);
		return dest;
	};
	put('parent/style.css', '/*\nTheme Name: Parent\nText Domain: parent\n*/\n');
	put('parent/parts/footer.html', '<!-- wp:paragraph -->\n<p>Footer</p>\n<!-- /wp:paragraph -->\n');
	put('parent/patterns/cta.php', '<?php\n/**\n * Title: CTA\n * Slug: parent/cta\n */\n?>\n');
	put('child/style.css', '/*\nTheme Name: Child\nTemplate: parent\nText Domain: child\n*/\n');
	put('child/theme.json', '{}');
	put('child/parts/header.html', '<!-- wp:paragraph -->\n<p>Header</p>\n<!-- /wp:paragraph -->\n');
	put('child/patterns/sections/hero.php', '<?php\n/**\n * Title: Hero\n * Slug: demo/hero\n */\n?>\n');
	return put;
}

test('a template part or theme pattern the theme does not have is a missing-reference warning', () => {
	const put = referenceTheme();
	const file = put(
		'child/templates/home.html',
		[
			'<!-- wp:template-part {"slug":"heade","tagName":"header"} /-->',
			'<!-- wp:pattern {"slug":"demo/does-not-exist"} /-->',
			'<!-- wp:template-part {"slug":"header","tagName":"header"} /-->',
			'<!-- wp:pattern {"slug":"demo/hero"} /-->',
			'<!-- wp:pattern {"slug":"parent/cta"} /-->',
			'<!-- wp:template-part {"slug":"footer","theme":"parent"} /-->',
			'<!-- wp:pattern {"slug":"parent/gone"} /-->',
			'<!-- wp:pattern {"slug":"core/query-standard-posts"} /-->',
			'<!-- wp:pattern {"slug":"woocommerce/product-grid"} /-->',
			'<!-- wp:template-part {"slug":"sidebar","theme":"other-theme"} /-->',
		].join('\n'),
	);
	const result = run(write(file));
	assert.strictEqual(result.status, 0);
	const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
	const lines = context.split('\n');
	assert.strictEqual(lines.length, 3, context);
	assert.match(lines[0], /home\.html:1 {2}\[missing-reference\] wp:template-part "heade" has no parts\/heade\.html/);
	assert.match(lines[1], /home\.html:2 {2}\[missing-reference\] wp:pattern "demo\/does-not-exist"/);
	assert.match(lines[2], /home\.html:7 {2}\[missing-reference\] wp:pattern "parent\/gone"/);
});

test('a pattern that includes a missing part is warned too, and errors still block', () => {
	const put = referenceTheme();
	const file = put('child/patterns/page.php', '<!-- wp:template-part {"slug":"nav"} /-->\n<!-- stray -->\n');
	const result = run(write(file));
	assert.strictEqual(result.status, 2);
	assert.match(result.stderr, /\[bare-comment\]/);
	assert.match(result.stderr, /page\.php:1 {2}\[missing-reference\] wp:template-part "nav"/);
});

test('references are not resolved outside a theme', () => {
	const file = path.join(patterns, 'refs-no-theme.php');
	fs.writeFileSync(file, '<!-- wp:template-part {"slug":"nowhere"} /-->\n');
	const result = run(write(file));
	assert.strictEqual(result.status, 0);
	assert.strictEqual(result.stdout + result.stderr, '');
});

function phpTheme(name, files) {
	const root = path.join(tmp, name);
	for (const [rel, text] of Object.entries({ 'style.css': '/*\nTheme Name: Acme\nText Domain: acme\n*/\n', 'theme.json': '{}', ...files })) {
		const dest = path.join(root, rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, text);
	}
	return root;
}

const heroTemplate = '<!-- wp:pattern {"slug":"acme/hero"} /-->\n<!-- wp:pattern {"slug":"acme/gone"} /-->\n';

test('a pattern registered with register_block_pattern() in the theme PHP is not a missing reference', () => {
	const root = phpTheme('php-patterns', {
		'functions.php': "<?php\nrequire __DIR__ . '/inc/patterns.php';\n",
		'inc/patterns.php':
			"<?php\nadd_action( 'init', function () {\n\tif ( function_exists( 'register_block_pattern' ) ) {\n" +
			"\t\tregister_block_pattern(\n\t\t\t'acme/hero',\n\t\t\tarray( 'title' => 'Hero', 'content' => '' )\n\t\t);\n" +
			"\t\tregister_block_pattern( \"acme/banner\", array() );\n\t\tregister_block_pattern_category( 'acme', array() );\n\t}\n} );\n",
		'vendor/lib/patterns.php': "<?php\nregister_block_pattern( 'acme/gone', array() );\n",
		'templates/index.html': heroTemplate,
	});
	assert.deepStrictEqual(registeredPatterns(root), { slugs: ['acme/hero', 'acme/banner'], computed: false });
	const result = run(write(path.join(root, 'templates', 'index.html')));
	assert.strictEqual(result.status, 0);
	const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
	assert.strictEqual(context.split('\n').length, 1, context);
	assert.match(context, /index\.html:2 {2}\[missing-reference\] wp:pattern "acme\/gone"/);
});

test('a theme that registers patterns with computed slugs skips the pattern part of missing-reference', () => {
	const root = phpTheme('php-computed', {
		'functions.php':
			"<?php\nforeach ( array( 'hero', 'cta' ) as $name ) {\n\tregister_block_pattern( 'acme/' . $name, array() );\n}\n" +
			"register_block_pattern( \"acme/$name-alt\", array() );\n",
		'templates/index.html': heroTemplate + '<!-- wp:template-part {"slug":"nope"} /-->\n',
	});
	assert.strictEqual(registeredPatterns(root).computed, true);
	const result = run(write(path.join(root, 'templates', 'index.html')));
	assert.strictEqual(result.status, 0);
	const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
	assert.strictEqual(context.split('\n').length, 1, context);
	assert.match(context, /wp:template-part "nope"/);
});
