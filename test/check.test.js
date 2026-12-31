const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { checkPattern, findReferences } = require('../lib/check');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const rules = (findings) => findings.map((f) => f.rule);

for (const name of [
	'good-native.php',
	'good-php-divider.php',
	'good-php-echo.php',
	'good-small-html.php',
	'good-no-close-tag.php',
	'good-image.php',
	'good-image-block-size.php',
	'good-php-attrs.php',
]) {
	test(`${name} has no findings`, () => {
		const result = checkPattern(fixture(name));
		assert.deepStrictEqual(result.errors, []);
		assert.deepStrictEqual(result.warnings, []);
	});
}

test('good-image-classes.php has no errors, only the media ID warning', () => {
	const result = checkPattern(fixture('good-image-classes.php'));
	assert.deepStrictEqual(result.errors, []);
	assert.deepStrictEqual(rules(result.warnings), ['site-specific']);
});

test('a comment inside wp:html is not an error', () => {
	assert.deepStrictEqual(checkPattern(fixture('good-comment-in-html.php')).errors, []);
});

test('a bare comment between blocks is an error on its line', () => {
	const { errors, warnings } = checkPattern(fixture('bad-bare-comment.php'));
	assert.strictEqual(errors.length, 1);
	assert.strictEqual(errors[0].rule, 'bare-comment');
	assert.strictEqual(errors[0].line, 8);
	assert.match(errors[0].message, /<\?php \/\* \.\.\. \*\/ \?>/);
	assert.deepStrictEqual(warnings, []);
});

test('CRLF line endings keep line numbers right', () => {
	const crlf = fixture('bad-bare-comment.php').replace(/\r?\n/g, '\r\n');
	const { errors } = checkPattern(crlf);
	assert.strictEqual(errors.length, 1);
	assert.strictEqual(errors[0].line, 8);
});

test('a block that is never closed is reported at its opener', () => {
	const { errors } = checkPattern(fixture('bad-unclosed.php'));
	assert.strictEqual(errors.length, 1);
	assert.strictEqual(errors[0].rule, 'unbalanced');
	assert.strictEqual(errors[0].line, 6);
	assert.match(errors[0].message, /wp:group/);
});

test('a closer for the wrong block is reported at the closer', () => {
	const { errors } = checkPattern(fixture('bad-mismatch.php'));
	assert.ok(errors.length >= 1);
	assert.ok(errors.every((e) => e.rule === 'unbalanced'));
	assert.ok(errors.some((e) => e.line === 10 && /column/.test(e.message) && /group/.test(e.message)));
});

test('a pattern that is mostly wp:html gets one warning and no errors', () => {
	const { errors, warnings } = checkPattern(fixture('bad-mostly-html.php'));
	assert.deepStrictEqual(errors, []);
	assert.deepStrictEqual(rules(warnings), ['mostly-html']);
	assert.strictEqual(warnings[0].line, 1);
});

test('an empty file has no findings', () => {
	assert.deepStrictEqual(checkPattern(''), { errors: [], warnings: [] });
});

test('namespaced block names balance', () => {
	const src = '<!-- wp:acme/card {"tone":"dark"} -->\n<div>x</div>\n<!-- /wp:acme/card -->\n';
	assert.deepStrictEqual(checkPattern(src), { errors: [], warnings: [] });
});

test('core more and nextpage markers are not bare comments', () => {
	const src = [
		'<!-- wp:more {"noTeaser":true} -->',
		'<!--more-->',
		'<!--noteaser-->',
		'<!-- /wp:more -->',
		'<!-- wp:nextpage -->',
		'<!--nextpage-->',
		'<!-- /wp:nextpage -->',
	].join('\n');
	assert.deepStrictEqual(checkPattern(src), { errors: [], warnings: [] });
});

test('a delimiter echoed from PHP makes balance a warning, not an error', () => {
	const src = "<?php echo '<!-- wp:paragraph -->'; ?>\n<p>x</p>\n<!-- /wp:paragraph -->\n";
	const { errors, warnings } = checkPattern(src);
	assert.deepStrictEqual(errors, []);
	assert.deepStrictEqual(rules(warnings), ['unbalanced']);
});

test('balance stays an error when PHP holds no delimiters', () => {
	const src = "<?php echo esc_html( 'x' ); ?>\n<!-- wp:group -->\n<div></div>\n";
	assert.deepStrictEqual(rules(checkPattern(src).errors), ['unbalanced']);
});

test('a delimiter with no spaces is an error', () => {
	const src = '<!--wp:paragraph--><p>x</p><!--/wp:paragraph-->\n';
	const { errors } = checkPattern(src);
	assert.strictEqual(errors.length, 2);
	assert.ok(errors.every((e) => e.rule === 'delimiter-spacing' && e.line === 1));
	assert.match(errors[0].message, /<!-- wp:paragraph -->/);
});

test('a self-closing delimiter needs a space before /-->', () => {
	assert.deepStrictEqual(rules(checkPattern('<!-- wp:spacer {"height":"2rem"}/-->\n').errors), ['delimiter-spacing']);
	assert.deepStrictEqual(checkPattern('<!-- wp:spacer {"height":"2rem"} /-->\n'), { errors: [], warnings: [] });
});

test('attributes written straight after the block name are a spacing error, not a bare comment', () => {
	const top = checkPattern('<!-- wp:heading{"level":3} -->\n<h3 class="wp-block-heading">x</h3>\n<!-- /wp:heading -->\n');
	assert.deepStrictEqual(rules(top.errors), ['delimiter-spacing']);
	assert.strictEqual(top.errors[0].line, 1);
	assert.match(top.errors[0].message, /<!-- wp:heading \{\.\.\.\} -->/);
	assert.deepStrictEqual(top.warnings, []);

	const nested = checkPattern(
		'<!-- wp:group -->\n<div class="wp-block-group"><!-- wp:paragraph{"className":"lead"} -->\n<p class="lead">Hi</p>\n<!-- /wp:paragraph --></div>\n<!-- /wp:group -->\n'
	);
	assert.deepStrictEqual(rules(nested.errors), ['delimiter-spacing']);
	assert.strictEqual(nested.errors[0].line, 2);
	assert.deepStrictEqual(nested.warnings, []);

	const selfClosing = checkPattern('<!-- wp:pattern{"slug":"a/b"} /-->\n');
	assert.deepStrictEqual(rules(selfClosing.errors), ['delimiter-spacing']);
	assert.match(selfClosing.errors[0].message, /<!-- wp:pattern \{\.\.\.\} \/-->/);
});

test('a comment inside a block is a warning that names the block', () => {
	const src = '<!-- wp:group -->\n<div class="wp-block-group"><!-- note --></div>\n<!-- /wp:group -->\n';
	const { errors, warnings } = checkPattern(src);
	assert.deepStrictEqual(errors, []);
	assert.deepStrictEqual(rules(warnings), ['bare-comment']);
	assert.strictEqual(warnings[0].line, 2);
	assert.match(warnings[0].message, /inside wp:group/);
	assert.doesNotMatch(warnings[0].message, /between blocks/);
});

test('uppercase and short PHP open tags are blanked', () => {
	for (const tag of ['<?PHP', '<?Php', '<?']) {
		const src = `${tag} echo '<!-- note -->'; ?>\n<!-- wp:paragraph --><p>x</p><!-- /wp:paragraph -->\n`;
		assert.deepStrictEqual(checkPattern(src), { errors: [], warnings: [] }, tag);
	}
});

test('width and height on the image tag inside wp:image are an error on its line', () => {
	const { errors, warnings } = checkPattern(fixture('bad-image-dimensions.php'));
	assert.deepStrictEqual(rules(errors), ['image-dimensions']);
	assert.strictEqual(errors[0].line, 8);
	assert.match(errors[0].message, /aspect-ratio/);
	assert.deepStrictEqual(warnings, []);
});

test('one image dimension attribute is enough, in any case', () => {
	const src = '<!-- wp:image -->\n<figure class="wp-block-image"><img src="a.png" alt="" HEIGHT="600"></figure>\n<!-- /wp:image -->\n';
	assert.deepStrictEqual(rules(checkPattern(src).errors), ['image-dimensions']);
});

test('image dimensions outside wp:image are left alone', () => {
	const src = [
		'<!-- wp:html -->',
		'<img src="a.png" alt="" width="800" height="600">',
		'<!-- /wp:html -->',
		'<!-- wp:acme/card -->',
		'<div><img src="b.png" alt="" width="80" height="80"></div>',
		'<!-- /wp:acme/card -->',
	].join('\n');
	assert.deepStrictEqual(checkPattern(src).errors, []);
});

test('wp:image classes its attributes produce are an error when missing', () => {
	const { errors, warnings } = checkPattern(fixture('bad-image-classes.php'));
	assert.deepStrictEqual(rules(errors), ['image-classes', 'image-classes']);
	assert.ok(errors.every((e) => e.line === 8));
	assert.match(errors[0].message, /figure/);
	assert.match(errors[0].message, /"size-large"/);
	assert.match(errors[1].message, /img/);
	assert.match(errors[1].message, /"wp-image-123"/);
	assert.deepStrictEqual(rules(warnings), ['site-specific']);
});

test('wp:image align and resize classes are expected on the figure', () => {
	const src = '<!-- wp:image {"align":"center","height":"300px"} -->\n<figure class="wp-block-image"><img src="a.png" alt="" style="height:300px"/></figure>\n<!-- /wp:image -->\n';
	const { errors } = checkPattern(src);
	assert.deepStrictEqual(rules(errors), ['image-classes']);
	assert.match(errors[0].message, /"aligncenter", "is-resized"/);
});

test('wp:image without sizeSlug, align, size or id needs no extra classes', () => {
	const src = '<!-- wp:image {"linkDestination":"none"} -->\n<figure class="wp-block-image"><img src="a.png" alt=""/></figure>\n<!-- /wp:image -->\n<!-- wp:image -->\n<figure class="wp-block-image"><img src="b.png" alt=""/></figure>\n<!-- /wp:image -->\n';
	assert.deepStrictEqual(checkPattern(src), { errors: [], warnings: [] });
});

test('wp:image classes are found inside a link and in single quotes', () => {
	const src = '<!-- wp:image {"id":7,"sizeSlug":"full"} -->\n<figure class=\'wp-block-image size-full\'><a href="/x"><img src="a.png" alt="" class=\'wp-image-7\'/></a></figure>\n<!-- /wp:image -->\n';
	const { errors, warnings } = checkPattern(src);
	assert.deepStrictEqual(errors, []);
	assert.deepStrictEqual(rules(warnings), ['site-specific']);
});

test('the wp:image class check is skipped when it cannot be judged', () => {
	const cases = {
		'PHP in the class value': '<!-- wp:image {"sizeSlug":"large"} -->\n<figure class="wp-block-image <?php echo esc_attr( $c ); ?>"><img src="a.png" alt=""/></figure>\n<!-- /wp:image -->\n',
		'PHP prints attributes': '<!-- wp:image {"id":5} -->\n<figure class="wp-block-image"><img src="a.png" alt="" <?php echo $attrs; ?>/></figure>\n<!-- /wp:image -->\n',
		'PHP in the delimiter': '<!-- wp:image {"id":<?php echo (int) $id; ?>} -->\n<figure class="wp-block-image"><img src="a.png" alt=""/></figure>\n<!-- /wp:image -->\n',
		'attrs not JSON': '<!-- wp:image {sizeSlug:"large"} -->\n<figure class="wp-block-image"><img src="a.png" alt=""/></figure>\n<!-- /wp:image -->\n',
		'old div wrapper': '<!-- wp:image {"align":"left"} -->\n<div class="wp-block-image"><figure class="alignleft"><img src="a.png" alt=""/></figure></div>\n<!-- /wp:image -->\n',
	};
	for (const [label, src] of Object.entries(cases)) {
		const errors = rules(checkPattern(src).errors).filter((rule) => rule !== 'delimiter-attributes');
		assert.deepStrictEqual(errors, [], label);
	}
});

test('a className missing from the first element is a warning on the opener line', () => {
	const { errors, warnings } = checkPattern(fixture('bad-class-mismatch.php'));
	assert.deepStrictEqual(errors, []);
	assert.deepStrictEqual(rules(warnings), ['class-mismatch']);
	assert.strictEqual(warnings[0].line, 7);
	assert.match(warnings[0].message, /wp:group/);
	assert.match(warnings[0].message, /"hero"/);
});

test('several classes match in any order, and only the missing ones are named', () => {
	const ok = '<!-- wp:group {"className":"b a"} -->\n<div class="a wp-block-group b"></div>\n<!-- /wp:group -->\n';
	assert.deepStrictEqual(checkPattern(ok), { errors: [], warnings: [] });

	const partial = '<!-- wp:group {"className":"a b c"} -->\n<div class=\'wp-block-group b\'></div>\n<!-- /wp:group -->\n';
	const { warnings } = checkPattern(partial);
	assert.deepStrictEqual(rules(warnings), ['class-mismatch']);
	assert.match(warnings[0].message, /"a", "c"/);
	assert.doesNotMatch(warnings[0].message, /"b"/);
});

test('an element with no class attribute is a mismatch', () => {
	const src = '<!-- wp:paragraph {"className":"lede"} -->\n<p>x</p>\n<!-- /wp:paragraph -->\n';
	assert.deepStrictEqual(rules(checkPattern(src).warnings), ['class-mismatch']);
});

test('the class check is skipped when it cannot be judged', () => {
	const cases = {
		'PHP in the tag': '<!-- wp:group {"className":"hero"} -->\n<div class="<?php echo esc_attr( $c ); ?>"></div>\n<!-- /wp:group -->\n',
		'attrs not JSON': '<!-- wp:group {className:"hero"} -->\n<div class="wp-block-group"></div>\n<!-- /wp:group -->\n',
		'wp:html': '<!-- wp:html {"className":"hero"} -->\n<div></div>\n<!-- /wp:html -->\n',
		'self-closing': '<!-- wp:spacer {"className":"gap"} /-->\n',
		'no wrapper element': '<!-- wp:post-template {"className":"grid"} -->\n<!-- wp:post-title /-->\n<!-- /wp:post-template -->\n',
		'no className': '<!-- wp:group {"layout":{"type":"constrained"}} -->\n<div class="wp-block-group"></div>\n<!-- /wp:group -->\n',
	};
	for (const [label, src] of Object.entries(cases)) {
		const { errors, warnings } = checkPattern(src);
		assert.deepStrictEqual(rules(errors).filter((rule) => rule !== 'delimiter-attributes'), [], label);
		assert.deepStrictEqual(warnings, [], label);
	}
});

test('a template (kind: template) gets the remove-it bare-comment message, not the PHP one', () => {
	const { errors } = checkPattern(fixture('bad-bare-comment-template.html'), { kind: 'template' });
	assert.deepStrictEqual(rules(errors), ['bare-comment', 'delimiter-spacing']);
	assert.strictEqual(errors[0].line, 2);
	assert.match(errors[0].message, /Remove it/);
	assert.doesNotMatch(errors[0].message, /<\?php/);
});

test('a comment inside a block in a template suggests removing it, not PHP', () => {
	const source = '<!-- wp:group --><div class="wp-block-group"><!-- note --></div><!-- /wp:group -->';
	const { warnings } = checkPattern(source, { kind: 'template' });
	assert.deepStrictEqual(rules(warnings), ['bare-comment']);
	assert.doesNotMatch(warnings[0].message, /<\?php/);
	assert.match(checkPattern(source).warnings[0].message, /<\?php/);
});

test('findReferences lists template parts and patterns by slug, with the line', () => {
	const source = [
		'<!-- wp:template-part {"slug":"header","tagName":"header"} /-->',
		'<!-- wp:group -->',
		'<div class="wp-block-group"><!-- wp:pattern {"slug":"demo/hero"} /--></div>',
		'<!-- /wp:group -->',
		'<!-- wp:template-part {"slug":"footer","theme":"parent"} -->',
		'<!-- /wp:template-part -->',
		'<!-- wp:core/pattern {"slug":"core/query-standard-posts"} /-->',
	].join('\n');
	assert.deepStrictEqual(findReferences(source), [
		{ line: 1, block: 'template-part', slug: 'header' },
		{ line: 3, block: 'pattern', slug: 'demo/hero' },
		{ line: 5, block: 'template-part', slug: 'footer', theme: 'parent' },
		{ line: 7, block: 'pattern', slug: 'core/query-standard-posts' },
	]);
});

test('findReferences still finds a reference whose attributes touch the block name', () => {
	assert.deepStrictEqual(findReferences('<!-- wp:template-part{"slug":"header"} /-->'), [
		{ line: 1, block: 'template-part', slug: 'header' },
	]);
});

test('findReferences skips raw blocks, PHP-printed attributes and attributes that are not JSON', () => {
	const source = [
		'<!-- wp:html -->',
		'<!-- wp:template-part {"slug":"inside-html"} /-->',
		'<!-- /wp:html -->',
		'<!-- wp:pattern {"slug":"<?php echo esc_attr( $slug ); ?>"} /-->',
		'<!-- wp:template-part {slug:header} /-->',
		'<!-- wp:template-part /-->',
		'<!-- wp:template-part {"slug":""} /-->',
	].join('\n');
	assert.deepStrictEqual(findReferences(source), []);
});

test('local hosts and uploads URLs are site-specific warnings, one per URL', () => {
	const { errors, warnings } = checkPattern(fixture('bad-site-specific.php'));
	assert.deepStrictEqual(errors, []);
	assert.deepStrictEqual(
		warnings.map((w) => [w.line, w.rule]),
		[
			[7, 'site-specific'],
			[8, 'site-specific'],
			[11, 'site-specific'],
			[11, 'site-specific'],
			[15, 'site-specific'],
			[16, 'site-specific'],
			[19, 'site-specific'],
			[24, 'site-specific'],
		],
	);
	assert.match(warnings[0].message, /media library item 42 \("id"\)/);
	assert.match(warnings[0].message, /wp-image-42/);
	assert.match(warnings[1].message, /"http:\/\/demo\.local\/wp-content\/uploads\/2026\/01\/hero\.jpg" points at demo\.local/);
	assert.match(warnings[1].message, /get_theme_file_uri/);
	assert.match(warnings[2].message, /item 7 \("id"\)/);
	assert.match(warnings[3].message, /localhost, a local development host/);
	assert.match(warnings[4].message, /item 9 \("mediaId"\)/);
	assert.match(warnings[5].message, /"\/wp-content\/uploads\/side\.png" points at this site's media library uploads/);
	assert.match(warnings[6].message, /items 3, 4 \("ids"\)/);
	assert.match(warnings[7].message, /mysite\.test/);
});

test('theme URLs, other hosts and PHP-printed values are not site-specific', () => {
	const cases = {
		'theme asset via PHP': '<!-- wp:image -->\n<figure class="wp-block-image"><img src="<?php echo esc_url( get_theme_file_uri( \'assets/a.jpg\' ) ); ?>" alt=""/></figure>\n<!-- /wp:image -->\n',
		'uploads URL printed by PHP': '<!-- wp:paragraph -->\n<p><a href="<?php echo esc_url( \'http://demo.local/wp-content/uploads/a.pdf\' ); ?>">PDF</a></p>\n<!-- /wp:paragraph -->\n',
		'public host': '<!-- wp:paragraph -->\n<p><a href="https://wordpress.org/local/test">Link</a></p>\n<!-- /wp:paragraph -->\n',
		'host merely containing local': '<!-- wp:paragraph -->\n<p><a href="https://localhost.example.com/">Link</a></p>\n<!-- /wp:paragraph -->\n',
		'ID printed by PHP': '<!-- wp:image {"id":<?php echo (int) $id; ?>} -->\n<figure class="wp-block-image"><img src="a.png" alt=""/></figure>\n<!-- /wp:image -->\n',
		'id on a block that keeps no media': '<!-- wp:heading {"id":"intro"} -->\n<h2 class="wp-block-heading">Intro</h2>\n<!-- /wp:heading -->\n',
		'empty gallery ids': '<!-- wp:gallery {"ids":[]} -->\n<figure class="wp-block-gallery"></figure>\n<!-- /wp:gallery -->\n',
	};
	for (const [label, src] of Object.entries(cases)) {
		assert.deepStrictEqual(checkPattern(src).warnings, [], label);
	}
});

test('URLs on DDEV, Lando, *.localhost and loopback hosts are site-specific', () => {
	const urls = {
		'https://mysite.localhost/wp-content/themes/t/a.png': 'mysite.localhost',
		'https://mysite.ddev.site/wp-content/themes/t/a.png': 'mysite.ddev.site',
		'https://mysite.lndo.site/about/': 'mysite.lndo.site',
		'http://0.0.0.0:8888/about/': '0.0.0.0',
		'http://[::1]:8080/x': '[::1]',
		'http://[::1]/x': '[::1]',
	};
	for (const [url, host] of Object.entries(urls)) {
		const { warnings } = checkPattern(`<!-- wp:paragraph -->\n<p><a href="${url}">Link</a></p>\n<!-- /wp:paragraph -->\n`);
		assert.deepStrictEqual(rules(warnings), ['site-specific'], url);
		assert.ok(warnings[0].message.includes(`points at ${host}, a local development host`), url);
	}
});

test('public hosts that only resemble the new local hosts are not site-specific', () => {
	const urls = [
		'https://ddev.site/docs/',
		'https://localhost.example.com/',
		'https://mysite.ddev.site.example.com/',
		'https://lndo.site/',
		'http://[2001:db8::1]/x',
		'http://10.0.0.0/x',
	];
	for (const url of urls) {
		const src = `<!-- wp:paragraph -->\n<p><a href="${url}">Link</a></p>\n<!-- /wp:paragraph -->\n`;
		assert.deepStrictEqual(checkPattern(src).warnings, [], url);
	}
});

test('a template gets the pattern advice for site-specific URLs, not PHP to paste', () => {
	const src = '<!-- wp:cover {"url":"http://localhost:8888/wp-content/uploads/bg.jpg"} -->\n<div class="wp-block-cover"><img class="wp-block-cover__image-background" alt="" src="http://localhost:8888/wp-content/uploads/bg.jpg"/><div class="wp-block-cover__inner-container"></div></div>\n<!-- /wp:cover -->\n';
	const { warnings } = checkPattern(src, { kind: 'template' });
	assert.deepStrictEqual(rules(warnings), ['site-specific']);
	assert.match(warnings[0].message, /Template files can't run PHP/);
	assert.doesNotMatch(warnings[0].message, /<\?php/);
});

for (const [name, block] of [
	['bad-attrs-trailing-comma.php', 'group'],
	['bad-attrs-single-quotes.php', 'group'],
	['bad-attrs-unquoted-keys.php', 'group'],
]) {
	test(`${name}: attributes that aren't valid JSON are an error`, () => {
		const { errors, warnings } = checkPattern(fixture(name));
		assert.deepStrictEqual(rules(errors), ['delimiter-attributes']);
		assert.strictEqual(errors[0].line, 6);
		assert.match(errors[0].message, new RegExp(`wp:${block}'s attributes aren't valid JSON`));
		assert.match(errors[0].message, /trailing comma, single quotes or unquoted keys/);
		assert.doesNotMatch(errors[0].message, /line \d+ column/);
		assert.deepStrictEqual(warnings, []);
	});
}

test('attributes that are not a JSON object are an error, and the block still balances', () => {
	const { errors, warnings } = checkPattern(fixture('bad-attrs-html.php'));
	assert.deepStrictEqual(rules(errors), ['delimiter-attributes']);
	assert.strictEqual(errors[0].line, 6);
	assert.match(errors[0].message, /Classic block/);
	assert.deepStrictEqual(warnings, []);
});

test('bad attributes on a self-closing block are an error', () => {
	const { errors } = checkPattern('<!-- wp:spacer {"height":"2rem",} /-->\n<!-- wp:separator class="wide" /-->\n');
	assert.deepStrictEqual(rules(errors), ['delimiter-attributes', 'delimiter-attributes']);
	assert.deepStrictEqual(errors.map((e) => e.line), [1, 2]);
});

test('attributes are not judged inside wp:html', () => {
	const source = '<!-- wp:html -->\n<!-- wp:paragraph class="lead" -->\n<!-- /wp:html -->\n';
	assert.deepStrictEqual(checkPattern(source).errors, []);
});
