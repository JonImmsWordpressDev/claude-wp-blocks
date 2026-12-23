<?php
/**
 * Rebuild a post's content from a block pattern file in the active theme.
 *
 * Patterns are copied into post_content when inserted, so editing the pattern
 * file never updates pages that already use it. This re-copies it.
 *
 * Usage: wp eval-file refresh-page.php <pattern-slug> <post-id> [confirm]
 * The slug is the file's path under patterns/ without .php, like "hero" or
 * "sections/hero". A bare slug also finds a single match in a subfolder.
 * Without "confirm" it only shows which post would change.
 */

if ( ! defined( 'WP_CLI' ) || ! WP_CLI ) {
	return;
}

$wpb_slug    = isset( $args[0] ) ? (string) $args[0] : '';
$wpb_id      = isset( $args[1] ) ? (string) $args[1] : '';
$wpb_confirm = isset( $args[2] ) && 'confirm' === $args[2];

// Slashes allow subfolders, but no dots or backslashes, so the path cannot leave patterns/.
if ( ! preg_match( '/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/', $wpb_slug ) ) {
	WP_CLI::error( 'Pattern slug must be lowercase letters, numbers, hyphens and underscores, like "hero", with "/" for a subfolder, like "sections/hero".' );
}

if ( ! preg_match( '/^[1-9][0-9]*$/', $wpb_id ) ) {
	WP_CLI::error( 'Post ID must be a positive whole number.' );
}
$wpb_id = (int) $wpb_id;

$wpb_file = get_theme_file_path( "/patterns/{$wpb_slug}.php" );
if ( ! is_file( $wpb_file ) && false === strpos( $wpb_slug, '/' ) ) {
	// WordPress 6.4+ registers patterns from subfolders too, so look there for a bare slug.
	$wpb_matches = array();
	foreach ( array_unique( array( get_stylesheet_directory(), get_template_directory() ) ) as $wpb_theme_dir ) {
		$wpb_dir = $wpb_theme_dir . '/patterns';
		if ( ! is_dir( $wpb_dir ) ) {
			continue;
		}
		$wpb_files = new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $wpb_dir, FilesystemIterator::SKIP_DOTS ) );
		foreach ( $wpb_files as $wpb_found ) {
			if ( $wpb_found->isFile() && "{$wpb_slug}.php" === $wpb_found->getFilename() ) {
				$wpb_relative = str_replace( '\\', '/', substr( $wpb_found->getPathname(), strlen( $wpb_dir ) + 1, -4 ) );
				$wpb_matches[ $wpb_relative ] = true;
			}
		}
	}
	$wpb_matches = array_keys( $wpb_matches );
	sort( $wpb_matches );
	if ( count( $wpb_matches ) > 1 ) {
		WP_CLI::error( "Several patterns are named {$wpb_slug}.php. Use the full slug, one of: " . implode( ', ', $wpb_matches ) );
	}
	if ( 1 === count( $wpb_matches ) ) {
		$wpb_slug = $wpb_matches[0];
		$wpb_file = get_theme_file_path( "/patterns/{$wpb_slug}.php" );
	}
}
if ( ! is_file( $wpb_file ) ) {
	WP_CLI::error( "No patterns/{$wpb_slug}.php in the active theme." );
}

$wpb_post = get_post( $wpb_id );
if ( ! $wpb_post ) {
	WP_CLI::error( "No post with ID {$wpb_id}." );
}

// Undo needs a revision of the current content. Core keeps none when revisions are off for
// this post, and with a limit of one it prunes the old copy when it saves the new content.
$wpb_keep    = wp_revisions_enabled( $wpb_post ) ? wp_revisions_to_keep( $wpb_post ) : 0;
$wpb_no_undo = '';
if ( 0 === $wpb_keep ) {
	$wpb_no_undo = 'revisions are off for this post';
} elseif ( 1 === $wpb_keep ) {
	$wpb_no_undo = 'WordPress keeps only one revision of this post';
}

ob_start();
include $wpb_file;
$wpb_content = ob_get_clean();

if ( ! $wpb_confirm ) {
	// Top-level blocks, not counting the whitespace parse_blocks() returns between them.
	$wpb_count_blocks = static function ( $content ) {
		$count = 0;
		foreach ( parse_blocks( $content ) as $block ) {
			if ( null === $block['blockName'] && '' === trim( $block['innerHTML'] ) ) {
				continue;
			}
			++$count;
		}
		return $count;
	};
	$wpb_describe = static function ( $blocks, $content ) {
		return sprintf( '%d %s, %d characters', $blocks, 1 === $blocks ? 'block' : 'blocks', mb_strlen( $content ) );
	};
	$wpb_old_blocks = $wpb_count_blocks( $wpb_post->post_content );
	$wpb_new_blocks = $wpb_count_blocks( $wpb_content );

	WP_CLI::log( sprintf( 'Post %d: "%s" (%s, %s)', $wpb_post->ID, $wpb_post->post_title, $wpb_post->post_type, $wpb_post->post_status ) );
	WP_CLI::log( "Pattern file: patterns/{$wpb_slug}.php" );
	WP_CLI::log( 'Current content: ' . $wpb_describe( $wpb_old_blocks, $wpb_post->post_content ) . '.' );
	WP_CLI::log( 'Pattern: ' . $wpb_describe( $wpb_new_blocks, $wpb_content ) . '.' );
	WP_CLI::log( 'Everything in the post is replaced by the pattern.' );
	if ( '' === $wpb_no_undo ) {
		WP_CLI::log( 'Undo: a revision of the current content will be kept.' );
	} else {
		WP_CLI::warning( "No undo: {$wpb_no_undo}, so the current content cannot be restored afterwards. Save a copy first: wp post get {$wpb_id} --field=post_content > post-{$wpb_id}-backup.html" );
	}
	if ( $wpb_old_blocks > $wpb_new_blocks ) {
		$wpb_extra = $wpb_old_blocks - $wpb_new_blocks;
		WP_CLI::warning( sprintf( 'The post has %d more top-level %s than the pattern. Everything else on the page will be removed, so only continue if this pattern is the whole page, not one section of it.', $wpb_extra, 1 === $wpb_extra ? 'block' : 'blocks' ) );
	}
	return;
}

// WP-CLI runs as no user, so kses would strip SVG, iframes and other wp:html content.
// Whoever runs this already has shell access to the site.
kses_remove_filters();

$wpb_old_content = $wpb_post->post_content;
if ( '' === $wpb_no_undo ) {
	// Core saves a revision after an update, so it holds the new content, and a post never edited
	// since it was created has none of the old. This saves one only if the latest differs.
	wp_save_post_revision( $wpb_id );
}

// wp_update_post() unslashes its input, which would eat the backslashes in block attributes (", -).
$wpb_result = wp_update_post(
	wp_slash(
		array(
			'ID'           => $wpb_id,
			'post_content' => $wpb_content,
		)
	),
	true
);

if ( is_wp_error( $wpb_result ) ) {
	WP_CLI::error( $wpb_result->get_error_message() );
}

$wpb_undo_id = 0;
if ( '' === $wpb_no_undo ) {
	foreach ( wp_get_post_revisions( $wpb_id ) as $wpb_revision ) {
		if ( ! wp_is_post_autosave( $wpb_revision ) && $wpb_revision->post_content === $wpb_old_content ) {
			$wpb_undo_id = $wpb_revision->ID;
			break;
		}
	}
}

if ( $wpb_undo_id ) {
	WP_CLI::log( "Updated post {$wpb_id}. The previous content is in revision {$wpb_undo_id}; restore it from the post's Revisions screen to undo." );
} elseif ( '' !== $wpb_no_undo ) {
	WP_CLI::log( "Updated post {$wpb_id}." );
	WP_CLI::warning( "No revision of the previous content was kept: {$wpb_no_undo}." );
} else {
	WP_CLI::log( "Updated post {$wpb_id}." );
	WP_CLI::warning( 'No revision of the previous content was found, so it cannot be restored from the Revisions screen.' );
}
