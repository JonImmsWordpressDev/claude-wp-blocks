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
	'good-image-classes.php',
]) {
	test(`${name} has no findings`, () => {
		const result = checkPattern(fixture(name));
		assert.deepStrictEqual(result.errors, []);
		assert.deepStrictEqual(result.warnings, []);
	});
}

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
	assert.deepStrictEqual(warnings, []);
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
	assert.deepStrictEqual(checkPattern(src), { errors: [], warnings: [] });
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
		assert.deepStrictEqual(rules(checkPattern(src).errors), [], label);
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
		assert.deepStrictEqual(checkPattern(src), { errors: [], warnings: [] }, label);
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
