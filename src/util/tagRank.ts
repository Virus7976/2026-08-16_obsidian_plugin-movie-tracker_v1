/**
 * Ordering tags in the "Tags and lists" picker.
 *
 * The picker was a wall of chips in alphabetical order with a separate box to
 * create a new one. Past twenty tags you hunted for a name you already knew.
 * Now the box filters as you type, loosely, the way Obsidian's quick switcher
 * does: "hwn" finds "Halloween". With nothing typed, the tags you use most come
 * first, because those are the ones you are most likely to want again.
 *
 * Pure, so the ranking is tested without a DOM.
 */

export interface TagCount {
	name: string;
	/** How many titles carry the tag. */
	count: number;
}

/**
 * How well `query` matches `name`. Higher is better, null is no match.
 * Exact beats prefix beats a word start beats a substring beats a loose
 * subsequence, and a tighter subsequence beats a scattered one.
 */
export function tagScore(name: string, query: string): number | null {
	const n = name.toLowerCase();
	const q = query.trim().toLowerCase();
	if (!q) return 0;
	if (n === q) return 1000;
	if (n.startsWith(q)) return 800;
	const at = n.indexOf(q);
	if (at > 0 && /[\s\-_/]/.test(n[at - 1])) return 600;
	if (at > 0) return 400;
	// Loose subsequence: every query letter in order, gaps allowed.
	let i = 0;
	let first = -1;
	let last = -1;
	for (let j = 0; j < n.length && i < q.length; j++) {
		if (n[j] === q[i]) {
			if (first < 0) first = j;
			last = j;
			i++;
		}
	}
	if (i < q.length) return null;
	const spread = last - first + 1 - q.length;
	return Math.max(1, 200 - spread * 10 - first);
}

/**
 * The tags to show for `query`, best first. With no query, every tag, most
 * used first, then by name. With a query, only matches, best match first,
 * then most used.
 */
export function rankTags(tags: TagCount[], query: string): TagCount[] {
	const scored: { t: TagCount; s: number }[] = [];
	for (const t of tags) {
		const s = tagScore(t.name, query);
		if (s != null) scored.push({ t, s });
	}
	scored.sort((a, b) => b.s - a.s || b.t.count - a.t.count || a.t.name.localeCompare(b.t.name));
	return scored.map((x) => x.t);
}

/** The existing tag a query names exactly, ignoring case, if any. */
export function exactTag(tags: TagCount[], query: string): TagCount | undefined {
	const q = query.trim().toLowerCase();
	return q ? tags.find((t) => t.name.toLowerCase() === q) : undefined;
}
