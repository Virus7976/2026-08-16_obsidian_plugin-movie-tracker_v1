/**
 * What you wrote about a film, in your own notes.
 *
 * A heading that links to the film's note ("## [[Arrival (2016)]]") starts a
 * piece of writing about it. The Spaced Writing plugin makes such headings,
 * and one typed by hand counts the same. Only read here: the text stays in the
 * note it was written in, and Reel keeps no copy.
 */

import type { App, TFile } from "obsidian";

export interface Written {
	file: TFile;
	/** The heading's line, to open the note there. */
	line: number;
	text: string;
}

/** The text under the heading on [line], down to the next heading of any size. */
export function textUnder(markdown: string, line: number): string {
	const lines = markdown.split(/\r?\n/);
	const out: string[] = [];
	let fence = false;
	for (const l of lines.slice(line + 1)) {
		if (/^\s*(```|~~~)/.test(l)) fence = !fence;
		if (!fence && /^#{1,6}\s/.test(l)) break;
		out.push(l);
	}
	return out.join("\n").trim();
}

/** Everything written about the film at [path], newest note first. */
export async function writtenAbout(app: App, path: string): Promise<Written[]> {
	const out: Written[] = [];
	const { resolvedLinks } = app.metadataCache;
	for (const from of Object.keys(resolvedLinks)) {
		if (from === path || !resolvedLinks[from][path]) continue;
		const file = app.vault.getFileByPath(from);
		const cache = file && app.metadataCache.getFileCache(file);
		if (!file || !cache?.headings) continue;
		const heads = new Set(cache.headings.map((h) => h.position.start.line));
		const lines = new Set<number>();
		for (const l of cache.links ?? []) {
			const at = l.position.start.line;
			if (!heads.has(at)) continue;
			if (app.metadataCache.getFirstLinkpathDest(l.link.split("#")[0], from)?.path === path) lines.add(at);
		}
		if (!lines.size) continue;
		const text = await app.vault.cachedRead(file);
		for (const line of lines) {
			const under = textUnder(text, line);
			if (under) out.push({ file, line, text: under });
		}
	}
	return out.sort((a, b) => b.file.stat.ctime - a.file.stat.ctime || b.line - a.line);
}
