/**
 * Citing a quote you marked in ObsiTube, from inside a note you are writing.
 *
 * Three jobs, all plain functions so they can be tested without Obsidian:
 *
 *   findQuotes   the search behind the quote picker and the Quotes screen. Words rank the way the phone
 *                ranks them (quoteMatch), and a few filters narrow: film:, year:, #tag, is:, has:, -word.
 *                A word with one slip in it still finds its line, so a half-remembered quote is enough.
 *
 *   citation     the quote as it goes into your note: its words, the film and year (the film's name opens
 *                Reel), and the time, which links to the quote's block in the phone's note. Because the time
 *                is a real Obsidian link, Obsidian itself remembers every place a quote is cited.
 *
 *   citations    reads those links back: for each quote, the notes (and lines) that cite it.
 *
 * Reel never writes into the phone's note. A citation only links to it.
 */

import { type ObsiQuote, quoteMatch } from "./obsitube";

export type CiteStyle = "quote" | "callout" | "inline";

export const CITE_STYLES: { id: CiteStyle; label: string }[] = [
	{ id: "quote", label: "Quote block" },
	{ id: "callout", label: "Callout" },
	{ id: "inline", label: "Inline" },
];

/** The film a quote is from, as a citation names it. */
export interface CiteFilm {
	title: string;
	year?: number;
	/** "S2 E4" for an episode. */
	label?: string;
	/** obsidian://reel?... for the film's page in Reel. */
	reelLink?: string;
}

export interface CiteOptions {
	style: CiteStyle;
	/** Add your note and AI's context under the words (block styles only). */
	withNotes?: boolean;
}

/** Brackets in a film's name would end a markdown link early. */
function linkText(s: string): string {
	return s.replace(/([[\]])/g, "\\$1");
}

/** "[Blade Runner](obsidian://reel…) (1982)", or "Severance S2 E4" with the series name linked. */
export function filmCredit(film: CiteFilm): string {
	const name = film.reelLink ? `[${linkText(film.title)}](${film.reelLink})` : film.title;
	if (film.label) return `${name} ${film.label}`;
	return film.year ? `${name} (${film.year})` : name;
}

/** What the citation quotes: the words, or for a moment your note, or "A scene". */
export function quotedWords(q: ObsiQuote): string {
	return (q.text || q.note || "A scene").replace(/\s+/g, " ").trim();
}

/**
 * The quote as it goes into a note.
 *
 * [noteLink] makes the link to the quote in the phone's note with the words shown, so it follows your link
 * settings (wikilink or markdown, shortest path). The time is what it shows; a quote with no time shows "note".
 */
export function citation(q: ObsiQuote, film: CiteFilm, noteLink: (shown: string) => string, opts: CiteOptions): string {
	const words = quotedWords(q);
	const at = noteLink(q.time ?? "note");
	const credit = filmCredit(film);
	if (opts.style === "inline") return `\u201C${words}\u201D (${credit}, ${at})`;

	const body: string[] = [words];
	if (opts.withNotes) {
		// The words the film said are the quote; a moment's note already is its words.
		if (q.note && q.text) body.push("", ...q.note.split("\n"));
		const about = [q.headline ? `**${q.headline}.**` : "", q.context ?? ""].filter(Boolean).join(" ");
		if (about) body.push("", about);
		for (const p of q.points ?? []) body.push(`- ${p}`);
		if (q.source) body.push("", `Source: ${q.source}`);
	}
	const quoted = body.map((l) => (l ? `> ${l}` : ">"));
	// The same shapes as Clips' Quote callout and Quote ways: " · " in a callout's title, and a quote block's
	// credit on its own line after an empty quote line.
	if (opts.style === "callout") return [`> [!quote] ${credit} \u00B7 ${at}`, ...quoted].join("\n");
	return [...quoted, ">", `> ${credit}, ${at}`].join("\n");
}

/**
 * Where a citation goes at the cursor, the way Clips puts a clip in. A block style starts on a line of its own,
 * with a blank line above it when the line before has words, and always a blank line after it: words typed right
 * under a quote would be part of the quote. Inline text gets a space on each side where a word touches it.
 * [prev] is the line above the cursor's line. Returns the text and how far into it the cursor goes.
 */
export function placeAtCursor(text: string, style: CiteStyle, before: string, after: string, prev = ""): { text: string; cursor: number } {
	if (style === "inline") {
		const pad = before && !/\s$/.test(before) ? " " : "";
		const tail = after && !/^[\s.,;:!?)\]]/.test(after) ? " " : "";
		const out = pad + text + tail;
		return { text: out, cursor: pad.length + text.length + tail.length };
	}
	const lead = before.trim() ? "\n\n" : prev.trim() ? "\n" : "";
	const out = lead + text.replace(/\s+$/, "") + "\n\n";
	return { text: out, cursor: out.length };
}

/* ------------------------------------------------------------------ */
/* Search                                                               */
/* ------------------------------------------------------------------ */

export interface QuoteRowLike {
	q: ObsiQuote;
	/** "Blade Runner (1982)". */
	film: string;
	year?: number;
	/** How many notes cite it. */
	cited?: number;
}

interface Filters {
	words: string;
	film: string[];
	tags: string[];
	not: string[];
	years: [number, number][];
	is: string[];
	has: string[];
	no: string[];
}

function fold(s: string): string {
	return s
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[\u2018\u2019]/g, "'");
}

/** Splits a query into its filters and the words left over. A value may be in quotes: film:"blade runner". */
export function readQuery(query: string): Filters {
	const f: Filters = { words: "", film: [], tags: [], not: [], years: [], is: [], has: [], no: [] };
	const rest: string[] = [];
	const re = /(-?)(film|year|is|has|no|tag):(?:"([^"]*)"|(\S*))|(-?)#([\p{L}\p{N}_/-]+)|(-)(\S+)|"([^"]+)"|(\S+)/giu;
	for (const m of query.matchAll(re)) {
		if (m[2]) {
			const key = m[2].toLowerCase();
			const val = fold((m[3] ?? m[4] ?? "").trim());
			if (!val) continue;
			const neg = m[1] === "-";
			if (key === "film") f.film.push(val);
			else if (key === "tag") (neg ? f.not : f.tags).push(neg ? `#${val.replace(/^#/, "")}` : val.replace(/^#/, ""));
			else if (key === "year") {
				const r = val.match(/^(\d{4})(?:(?:\.\.|-)(\d{4}))?$/);
				const d = val.match(/^(\d{2}|\d{3}0)s$/);
				if (r) f.years.push([Number(r[1]), Number(r[2] ?? r[1])]);
				else if (d) {
					// "80s" is the 1980s, "10s" the 2010s, "1990s" itself.
					const n = Number(d[1]);
					const from = d[1].length === 4 ? n : n < 30 ? 2000 + n : 1900 + n;
					f.years.push([from, from + 9]);
				}
			} else if (key === "is") (neg ? f.no : f.is).push(neg ? `is:${val}` : val);
			else if (key === "has") (neg ? f.no : f.has).push(val);
			else if (key === "no") f.no.push(val);
		} else if (m[6]) {
			if (m[5] === "-") f.not.push(`#${fold(m[6])}`);
			else f.tags.push(fold(m[6]));
		} else if (m[7]) f.not.push(fold(m[8]));
		else if (m[9]) rest.push(`"${m[9]}"`);
		else if (m[10]) rest.push(m[10]);
	}
	f.words = rest.join(" ");
	return f;
}

/** True when the quote has this part: note, context, tags, picture, time, cited. */
function has(r: QuoteRowLike, what: string): boolean {
	const q = r.q;
	switch (what) {
		case "note":
			return !!q.note;
		case "context":
			return !!(q.context || q.points?.length);
		case "tag":
		case "tags":
			return !!q.tags?.length;
		case "picture":
		case "pictures":
			return !!q.pictures?.length;
		case "time":
			return !!q.time;
		case "cited":
		case "citation":
			return (r.cited ?? 0) > 0;
		case "source":
			return !!q.source;
		default:
			return false;
	}
}

/** The edit distance between two short words, stopping early past 1. */
function withinOne(a: string, b: string): boolean {
	if (a === b) return true;
	if (Math.abs(a.length - b.length) > 1) return false;
	let i = 0;
	let j = 0;
	let edits = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			i++;
			j++;
			continue;
		}
		if (++edits > 1) return false;
		if (a.length > b.length) i++;
		else if (b.length > a.length) j++;
		else if (a[i + 1] === b[j] && a[i] === b[j + 1]) {
			// Two letters swapped is one slip.
			i += 2;
			j += 2;
		} else {
			i++;
			j++;
		}
	}
	return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * A looser match for a half-remembered line: every word of four letters or more must be in the quote with
 * at most one slip (or be the start of one of its words), shorter words must be there as typed. Scores low,
 * so an exact match always ranks first.
 */
export function looseMatch(query: string, text: string): number | null {
	const words = fold(query).replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
	if (!words.length) return null;
	const theirs = fold(text).replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
	let score = 0;
	for (const w of words) {
		if (theirs.some((t) => t.startsWith(w))) score += 2;
		else if (w.length >= 4 && theirs.some((t) => withinOne(w, t) || (t.length > w.length && withinOne(w, t.slice(0, w.length))))) score += 1;
		else return null;
	}
	return score;
}

/**
 * The rows that match [query], best first. With no words left after the filters, the rows keep their order.
 */
export function findQuotes<T extends QuoteRowLike>(query: string, rows: T[]): T[] {
	const f = readQuery(query.trim());
	const pass = (r: T): boolean => {
		const film = fold(r.film);
		if (f.film.some((x) => !film.includes(x))) return false;
		const tags = (r.q.tags ?? []).map(fold);
		if (f.tags.some((t) => !tags.some((x) => x.startsWith(t)))) return false;
		if (f.years.length && !f.years.some(([a, b]) => !!r.year && r.year >= a && r.year <= b)) return false;
		if (f.is.some((k) => (r.q.kind ?? "quote") !== k.replace(/s$/, ""))) return false;
		if (f.has.some((h) => !has(r, h))) return false;
		for (const n of f.no) {
			if (n.startsWith("is:")) {
				if ((r.q.kind ?? "quote") === n.slice(3).replace(/s$/, "")) return false;
			} else if (has(r, n)) return false;
		}
		if (f.not.length) {
			const all = fold(`${r.q.text} ${r.q.note ?? ""} ${tags.map((t) => `#${t}`).join(" ")} ${r.film}`);
			if (f.not.some((n) => (n.startsWith("#") ? tags.includes(n.slice(1)) : all.includes(n)))) return false;
		}
		return true;
	};
	const kept = rows.filter(pass);
	const words = f.words.replace(/"/g, "").trim();
	if (!words) return kept;
	const scored: { r: T; s: number }[] = [];
	for (const r of kept) {
		const exact = quoteMatch(words, r.q, r.film);
		if (exact != null) {
			scored.push({ r, s: 100 + exact });
			continue;
		}
		const loose = looseMatch(words, `${r.q.text} ${r.q.note ?? ""} ${r.film}`);
		if (loose != null) scored.push({ r, s: loose });
	}
	return scored.sort((a, b) => b.s - a.s).map((x) => x.r);
}

/** The filters the search box knows, for the hint under it. */
export const QUERY_HINTS: { token: string; does: string }[] = [
	{ token: "film:", does: "quotes from one film" },
	{ token: "year:", does: "a year, or 1990..1999, or 80s" },
	{ token: "#", does: "a tag" },
	{ token: "is:", does: "quote, moment or scene" },
	{ token: "has:", does: "note, context, picture or cited" },
	{ token: "-", does: "leave a word or tag out" },
];

/* ------------------------------------------------------------------ */
/* Where a quote is cited                                               */
/* ------------------------------------------------------------------ */

export interface CitingLink {
	/** The link's target as written, e.g. "Blade Runner#^hl-2". */
	link: string;
	/** The line it is on, from 0. */
	line: number;
}

export interface CitedAt {
	path: string;
	line: number;
}

/** "Blade Runner#^hl-2" as its note and block, or null when it does not point at a block. */
export function splitBlockLink(link: string): { note: string; block: string } | null {
	const m = link.match(/^([^#]*)#\^([A-Za-z0-9-]+)$/);
	return m ? { note: m[1], block: m[2] } : null;
}

/**
 * Every block link from [files] into a quote note, as "notePath#block" -> where it is cited.
 * [resolve] turns a link's note part into the path it reaches from the file it is in. Links inside a quote
 * note to itself (the app links quotes to each other) are not citations.
 */
export function citations(
	files: { path: string; links: CitingLink[] }[],
	resolve: (note: string, from: string) => string | null,
	quoteNotes: Set<string>
): Map<string, CitedAt[]> {
	const out = new Map<string, CitedAt[]>();
	for (const f of files) {
		for (const l of f.links) {
			const parts = splitBlockLink(l.link);
			if (!parts || !parts.note) continue;
			const to = resolve(parts.note, f.path);
			if (!to || to === f.path || !quoteNotes.has(to)) continue;
			const key = `${to}#${parts.block}`;
			const list = out.get(key) ?? [];
			if (!list.some((x) => x.path === f.path && x.line === l.line)) list.push({ path: f.path, line: l.line });
			out.set(key, list);
		}
	}
	return out;
}

/** The notes citing a quote, each once, in the order first seen. */
export function citingNotes(at: CitedAt[] | undefined): CitedAt[] {
	const seen = new Set<string>();
	return (at ?? []).filter((x) => (seen.has(x.path) ? false : (seen.add(x.path), true)));
}
