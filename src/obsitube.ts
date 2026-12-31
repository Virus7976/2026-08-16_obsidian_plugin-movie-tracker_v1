/**
 * ObsiTube, the phone app, writes one note per movie you mark quotes in.
 *
 * Its frontmatter says `type: obsitube-movie`, with `title`, `year`,
 * `tmdb_id` (when the movie was picked from TMDB), `watched` (the latest day),
 * `watches` (every viewing day, oldest first; newer notes only) and
 * `quotes` (how many). The body is the quotes, each a block quote with the
 * movie time on its last line:
 *
 *     > 🟡 I've seen things you people wouldn't believe.
 *     > — 1:52:10
 *
 * Reel reads those notes. It shows the quotes on the film's page, and it can
 * log the day you watched. It never writes to an ObsiTube note: that note
 * belongs to the phone app, and the phone app rewrites it.
 */

import type { WatchEvent } from "./types";
import { normaliseFolder } from "./util/folders";

export const OBSITUBE_TYPE = "obsitube-movie";
export const EPISODE_TYPE = "obsitube-episode";
export const WATCHLIST_TYPE = "obsitube-watchlist";
export const SETTINGS_TYPE = "obsitube-settings";

/** The Reel folders the phone's Movie settings may change. */
export const REQUESTABLE_FOLDERS = ["filmFolder", "seriesFolder", "posterFolder"] as const;
export type RequestableFolder = (typeof REQUESTABLE_FOLDERS)[number];

export interface FolderChange {
	key: RequestableFolder;
	from: string;
	to: string;
}

/**
 * The folder changes the phone asks for, from its `type: obsitube-settings` note.
 *
 * Null when the note is not a settings note, has no `updated` stamp, or is no newer than the last
 * request Reel took ([lastStamp]): each request is applied once. Otherwise the stamp to remember and
 * the keys whose folder really differs from Reel's. A key the note leaves out, or leaves empty, is no
 * request at all.
 */
export function readFolderRequest(
	fm: unknown,
	current: Record<RequestableFolder, string>,
	lastStamp: string
): { stamp: string; changes: FolderChange[] } | null {
	if (!fm || typeof fm !== "object" || (fm as Record<string, unknown>).type !== SETTINGS_TYPE) return null;
	const o = fm as Record<string, unknown>;
	const stamp = o.updated instanceof Date ? o.updated.toISOString().slice(0, 19) : typeof o.updated === "string" ? o.updated.trim() : "";
	if (!stamp || (lastStamp && stamp <= lastStamp)) return null;
	const changes: FolderChange[] = [];
	for (const key of REQUESTABLE_FOLDERS) {
		const to = typeof o[key] === "string" ? normaliseFolder(o[key] as string) : "";
		const from = current[key] ?? "";
		if (to && to !== normaliseFolder(from)) changes.push({ key, from, to });
	}
	return { stamp, changes };
}

/** The phone's watchlist changes: TMDB numbers to add, and to take off. */
export function readWatchlist(fm: unknown): { want: number[]; dropped: number[] } | null {
	if (!fm || typeof fm !== "object" || (fm as Record<string, unknown>).type !== WATCHLIST_TYPE) return null;
	const ids = (v: unknown): number[] =>
		(Array.isArray(v) ? v : [])
			.map((x) => (typeof x === "number" ? x : Number(x)))
			.filter((n) => Number.isInteger(n) && n > 0);
	const o = fm as Record<string, unknown>;
	return { want: ids(o.want), dropped: ids(o.dropped) };
}

export interface ObsiQuote {
	text: string;
	/** Movie time as the note writes it, e.g. "1:52:10". */
	time?: string;
	/** Seconds into the movie, for sorting. -1 when no time is known. */
	seconds: number;
	/** "quote" (words), "scene" (a picture with no words) or "moment" (a time and your note). */
	kind?: QuoteKind;
	/** The colour of the dot before the words: "yellow", "green"... */
	colour?: string;
	/** Its #tags, without the #. */
	tags?: string[];
	/** Your own note under it. */
	note?: string;
	/** AI's few words on what it is about, the title of its [!context] callout. */
	headline?: string;
	/** AI's context, without its bullet points. */
	context?: string;
	/** The context's bullet points. */
	points?: string[];
	/** Who first said it, when the app found out. */
	source?: string;
	/** Its block id without the ^, e.g. "hl-abc123": the note opens right at it. */
	block?: string;
	/** The link back into the phone app at this moment (obsitube://movie/...?t=...). */
	link?: string;
	/** Pictures saved with it (a scene), as the link text in the note. */
	pictures?: string[];
}

export type QuoteKind = "quote" | "scene" | "moment";

/** Everything Reel reads from the body of one ObsiTube note. */
export interface QuoteNoteParts {
	quotes: ObsiQuote[];
	/** AI's "How these fit together" for the whole film, when there is one. */
	overview?: string;
}

export interface ObsiMovie {
	title: string;
	year?: number;
	tmdbId?: number;
	/** The day it was watched, YYYY-MM-DD: the latest viewing. */
	watched?: string;
	/** Every viewing day, oldest first, from the note's `watches` list. Empty on older notes. */
	watches?: string[];
	/** Stars, 0.5 to 5. */
	rating?: number;
	/**
	 * true when liked on the phone, false only when the note says `liked: false` (un-liked on the
	 * phone), undefined when the note says nothing. Only an explicit false may clear a like.
	 */
	liked?: boolean;
	/** The film's IMDb id, e.g. "tt0083658", when the phone had no TMDB key. */
	imdbId?: string;
	/** The day the phone last wrote the note, YYYY-MM-DD. */
	updated?: string;
	/** How many quotes the note says it holds (its `quotes` property). */
	quoteCount?: number;
	/** The US rating the phone found, "PG-13" (its `rated` property). Reel calls it the certification. */
	certification?: string;
	/** Minutes. */
	runtime?: number;
	genres?: string[];
	/** IMDb's parents guide as note lines, "Violence: Severe": the shape Reel writes too. */
	parentsGuide?: string[];
}

/** One TV episode watched on the phone: a `type: obsitube-episode` note. */
export interface ObsiEpisode {
	/** The series title. */
	title: string;
	season: number;
	episode: number;
	episodeTitle?: string;
	tmdbTvId?: number;
	/** The series' IMDb id, when the note has one. */
	imdbId?: string;
	watched?: string;
	/** Every viewing day, oldest first. Empty on older notes. */
	watches?: string[];
	rating?: number;
	updated?: string;
	/** How many quotes the note says it holds. */
	quoteCount?: number;
}

/** True for a note ObsiTube wrote. */
export function isObsiMovie(fm: unknown): boolean {
	return !!fm && typeof fm === "object" && (fm as Record<string, unknown>).type === OBSITUBE_TYPE;
}

/** The facts Reel needs, from an ObsiTube note's frontmatter. */
export function readObsiMovie(fm: Record<string, unknown>): ObsiMovie | null {
	if (!isObsiMovie(fm)) return null;
	const title = typeof fm.title === "string" ? fm.title.trim() : "";
	if (!title) return null;
	const watches = days(fm.watches);
	return {
		title,
		year: num(fm.year),
		tmdbId: num(fm.tmdb_id),
		watched: day(fm.watched) ?? watches[watches.length - 1],
		watches,
		rating: stars(fm.rating),
		liked: fm.liked === true || fm.liked === "true" ? true : fm.liked === false || fm.liked === "false" ? false : undefined,
		imdbId: imdb(fm.imdb_id),
		updated: day(fm.updated),
		quoteCount: count(fm.quotes),
		certification: text(fm.rated),
		runtime: num(fm.runtime),
		genres: list(fm.genres),
		parentsGuide: list(fm.parents_guide),
	};
}

/**
 * The facts a Reel note is missing that the phone's note has: certification,
 * runtime, genres and the parents guide. Only what Reel has none of, so the
 * phone never overwrites a value Reel or you wrote.
 */
export function missingFacts(m: ObsiMovie, fm: Record<string, unknown> | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const empty = (v: unknown): boolean => v == null || v === "" || (Array.isArray(v) && !v.length);
	if (m.certification && empty(fm?.certification)) out.certification = m.certification;
	if (m.runtime && empty(fm?.runtime)) out.runtime = m.runtime;
	if (m.genres?.length && empty(fm?.genres)) out.genres = m.genres;
	if (m.parentsGuide?.length && empty(fm?.parents_guide)) out.parents_guide = m.parentsGuide;
	return out;
}

/** True for an episode note ObsiTube wrote. */
export function isObsiEpisode(fm: unknown): boolean {
	return !!fm && typeof fm === "object" && (fm as Record<string, unknown>).type === EPISODE_TYPE;
}

/** The facts Reel needs, from an ObsiTube episode note. Null without a title, season and episode. */
export function readObsiEpisode(fm: Record<string, unknown>): ObsiEpisode | null {
	if (!isObsiEpisode(fm)) return null;
	const title = typeof fm.title === "string" ? fm.title.trim() : "";
	const season = whole(fm.season);
	const episode = num(fm.episode);
	if (!title || season == null || !episode) return null;
	const epTitle = typeof fm.episode_title === "string" ? fm.episode_title.trim() : "";
	const watches = days(fm.watches);
	return {
		title,
		season,
		episode,
		episodeTitle: epTitle || undefined,
		tmdbTvId: num(fm.tmdb_tv_id),
		imdbId: imdb(fm.imdb_id),
		watched: day(fm.watched) ?? watches[watches.length - 1],
		watches,
		rating: stars(fm.rating),
		updated: day(fm.updated),
		quoteCount: count(fm.quotes),
	};
}

/** "S3 E4", the way the series page labels an episode's quotes. */
export function episodeLabel(e: { season: number; episode: number }): string {
	return `S${e.season} E${e.episode}`;
}

function num(v: unknown): number | undefined {
	const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
	return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined;
}

/** A count from a property: 0 is a real answer, nonsense is none. */
function count(v: unknown): number | undefined {
	const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
	return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
}

/** Like num, but 0 counts: season 0 is the specials. */
function whole(v: unknown): number | undefined {
	const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
	return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
}

function day(v: unknown): string | undefined {
	return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : undefined;
}

/** The valid YYYY-MM-DD days of a list, oldest first, each once. */
function days(v: unknown): string[] {
	if (!Array.isArray(v)) return [];
	const out = new Set<string>();
	for (const x of v) {
		const d = day(x);
		if (d) out.add(d);
	}
	return [...out].sort();
}

function stars(v: unknown): number | undefined {
	const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
	return Number.isFinite(n) && n > 0 ? Math.min(5, n) : undefined;
}

/** A trimmed string, or undefined. "N/A" is the phone's way of saying none. */
function text(v: unknown): string | undefined {
	const s = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
	return s && s.toUpperCase() !== "N/A" ? s : undefined;
}

/** A list property: a YAML list, or one comma-separated string. Undefined when empty. */
function list(v: unknown): string[] | undefined {
	const items = Array.isArray(v) ? v.map((x) => String(x ?? "").trim()) : typeof v === "string" ? v.split(",").map((x) => x.trim()) : [];
	const out = items.filter(Boolean);
	return out.length ? out : undefined;
}

function imdb(v: unknown): string | undefined {
	const s = typeof v === "string" ? v.trim().toLowerCase() : "";
	return /^tt\d+$/.test(s) ? s : undefined;
}

function plain(s: string): string {
	return s
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/&/g, "and")
		.replace(/^(the|a|an)\s+/, "")
		.replace(/[^a-z0-9]+/g, "");
}

/**
 * Is this ObsiTube note about this film?
 *
 * The TMDB number decides when both sides have one. Then the IMDb id, when
 * both have one. Without either the title must match, and the year too when
 * both know it: two films called "Dune" are not one film.
 */
export function sameFilm(m: ObsiMovie, film: { tmdbId: number; title: string; year?: number; imdbId?: string }): boolean {
	if (m.tmdbId && film.tmdbId) return m.tmdbId === film.tmdbId;
	const theirs = imdb(film.imdbId);
	if (m.imdbId && theirs) return m.imdbId === theirs;
	if (plain(m.title) !== plain(film.title) || !plain(m.title)) return false;
	return !m.year || !film.year || m.year === film.year;
}

/**
 * The series this episode note is about, from the library's series.
 *
 * By TMDB number first, then the series' IMDb id, then the exact title (case,
 * accents and a leading "The" aside). Never a guess: no match is undefined.
 */
export function findSeries<T extends { tmdbId: number; title: string; imdbId?: string }>(ep: ObsiEpisode, shows: T[]): T | undefined {
	if (ep.tmdbTvId) {
		const hit = shows.find((s) => s.tmdbId === ep.tmdbTvId);
		if (hit) return hit;
	}
	if (ep.imdbId) {
		const hit = shows.find((s) => imdb(s.imdbId) === ep.imdbId);
		if (hit) return hit;
	}
	const want = plain(ep.title);
	if (!want) return undefined;
	const named = shows.filter((s) => plain(s.title) === want);
	// Two series with one name ("Shameless") and nothing else to tell them apart: leave it.
	return named.length === 1 ? named[0] : undefined;
}

/**
 * Should Reel clear the film's like because the phone un-liked it?
 *
 * Only for an explicit `liked: false`, and only when the note is no older than
 * the last like change made in Reel ([lastChange], a YYYY-MM-DD day). With no
 * such day the note's word stands. A note with no `updated` day cannot prove
 * it is newer, so it loses to a known change.
 */
export function shouldUnlike(m: ObsiMovie, lastChange?: string): boolean {
	if (m.liked !== false) return false;
	if (!lastChange) return true;
	return !!m.updated && m.updated >= lastChange;
}

/** One key per series episode, so a note saved again marks it once. */
export function episodeKey(ep: ObsiEpisode, seriesId: number | string): string {
	return `tv:${seriesId}:${ep.season}:${ep.episode}`;
}

function secondsOf(time: string): number {
	const parts = time.split(":").map((p) => Number(p));
	if (parts.some((p) => !Number.isFinite(p))) return -1;
	return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** The colour dots ObsiTube puts before the words, and the colour each one is. */
const DOTS: Record<string, string> = {
	"\u{1F534}": "red",
	"\u{1F7E0}": "orange",
	"\u{1F7E1}": "yellow",
	"\u{1F7E2}": "green",
	"\u{1F535}": "blue",
	"\u{1F7E3}": "purple",
	"\u{1F7E4}": "brown",
	"\u26AB": "black",
	"\u26AA": "white",
	"\u2B50": "star",
};
/** A colour dot ObsiTube puts before the first line. */
const DOT = /^[\u{1F534}\u{1F7E0}\u{1F7E1}\u{1F7E2}\u{1F535}\u{1F7E3}\u{1F7E4}⚫⚪\u2B50]️?\s*/u;
const TIME = /^[—–-]\s*(\d{1,2}(?::\d{2}){1,2})\s*$/;
/** The newer time line: a link into the film, then any tags. "[2:53](obsitube://movie/x?t=173) #bias" */
const TIME_LINK = /^\[(\d{1,2}(?::\d{2}){1,2})\]\(([^)]*)\)(.*)$/;
/** A moment marked by time alone: "- [1:23:45](obsitube://...) your note #tag ^hl-x". */
const MOMENT = /^\s*-\s+\[(\d{1,2}(?::\d{2}){1,2})\]\(([^)]*)\)\s*(.*)$/;
const BLOCK_LINE = /^\s*\^([A-Za-z0-9-]+)\s*$/;
const BLOCK_END = /(?:^|\s+)\^([A-Za-z0-9-]+)\s*$/;
const EMBED = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\(([^)]+)\)/g;
/**
 * A place link at the end of a line of the quote, in any layout the app lets you pick: "[1:52:10](obsitube://…)",
 * "— [2:53](…) #tag", or "[↗](…)" for a quote with no time. Group 1 is the time (or the arrow), 2 the link,
 * 3 what follows it (tags).
 */
const PLACE_END = /\[(\d{1,2}(?::\d{2}){1,2}|[^\]]*\u2197)\]\(([^)]*)\)((?:\s+#[\p{L}\p{N}_/-]+)*)\s*$/u;
/** The text style of AI's context: "**Context:** **Head.** words · point · point Source: who ^hl-x". */
const CONTEXT_LINE = /^\*\*Context:\*\*\s*(.*)$/;
/** A line that is only pictures, as the app puts them under a quote. */
const PICTURES_LINE = /^(?:\s*(?:!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)))+\s*$/;
const TAGS_END = /(?:^|\s)((?:#[\p{L}\p{N}_/-]+\s*)+)$/u;

/** "#one #two" at the end of a line, taken off: the words before them, and the tags. */
function splitTags(line: string): { text: string; tags: string[] } {
	const m = line.match(TAGS_END);
	if (!m) return { text: line.trim(), tags: [] };
	const tags = m[1].trim().split(/\s+/).map((t) => t.replace(/^#/, "")).filter((t) => t && !/^\d+$/.test(t));
	return { text: line.slice(0, line.length - m[1].length).trim(), tags };
}

function addTags(q: ObsiQuote, tags: string[]): void {
	if (!tags.length) return;
	const all = new Set([...(q.tags ?? []), ...tags]);
	q.tags = [...all];
}

/** Context words and their "- " points, as the app writes them in a callout. */
function readCallout(lines: string[]): { words: string; points: string[]; source?: string } {
	const words: string[] = [];
	const points: string[] = [];
	let source: string | undefined;
	for (const raw of lines) {
		const l = raw.trim();
		if (!l) continue;
		if (/^\*\*Linked:\*\*/.test(l)) continue;
		const src = l.match(/^Source:\s*(.+)$/);
		if (src) {
			source = src[1].trim();
			continue;
		}
		const pt = l.match(/^[-•]\s+(.+)$/);
		if (pt) points.push(plainLinks(pt[1]));
		else words.push(plainLinks(l));
	}
	return { words: words.join(" ").trim(), points, source };
}

/** A picture's link as the vault knows it: "%20" back to a space, the size part of a wikilink gone. */
function pictureLink(raw: string): string {
	const t = raw.trim();
	try {
		return decodeURI(t);
	} catch {
		return t;
	}
}

/**
 * The one-line context: "**Head.** words · point · point Source: who". The headline is the bold start,
 * the points are what " · " splits off, and "Source:" may close it or stand alone.
 */
function readContextLine(q: ObsiQuote, raw: string): void {
	let rest = raw.trim();
	const src = rest.match(/(?:^|\s)Source:\s*(.+)$/);
	if (src && src.index !== undefined) {
		q.source = plainLinks(src[1].trim());
		rest = rest.slice(0, src.index).trim();
	}
	const head = rest.match(/^\*\*(.+?)\.?\*\*\s*/);
	if (head) {
		q.headline = head[1].trim();
		rest = rest.slice(head[0].length);
	}
	const [words, ...points] = rest.split(/\s+\u00b7\s+/);
	if (words?.trim()) q.context = plainLinks(words.trim());
	const pts = points.map((p) => plainLinks(p.trim())).filter(Boolean);
	if (pts.length) q.points = pts;
}

/** "[[#^hl-x|some words]]" as "some words": the app links one quote to another this way. */
function plainLinks(s: string): string {
	return s.replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, "$1").replace(/\[\[([^\]]+)\]\]/g, "$1");
}

/**
 * Everything in an ObsiTube note's body, the way the app writes it: each quote with its colour, time, link
 * back into the app, #tags, your own note, AI's `[!context]` callout (headline, words, points, source) and its
 * block id; moments marked by time alone with your note; scenes (pictures); and the film's "How these fit
 * together". Two shapes of quote are read: the older "🟡 line" with "— 1:52:10" under it, and the newer
 * "==🟡line==" with a time link. Quotes come in movie order, untimed ones last. A moment with no note says
 * nothing, so it is left out.
 */
export function parseQuoteNote(markdown: string): QuoteNoteParts {
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	const out: ObsiQuote[] = [];
	let overview: string | undefined;
	/** The quote that lines below it still belong to: its note, its callout, its block id. */
	let open = null as ObsiQuote | null;
	let block: string[] = [];

	const flush = (): void => {
		if (!block.length) return;
		const lines = block;
		block = [];
		const head = lines[0].match(/^\[!([A-Za-z-]+)\][+-]?\s*(.*)$/);
		if (head) {
			const type = head[1].toLowerCase();
			const title = head[2].trim();
			const read = readCallout(lines.slice(1));
			// "[!context] Source" holds only who said it first, on its own line.
			const sourceOnly = /^source$/i.test(title) && !read.source && !read.points.length;
			const words = sourceOnly ? "" : read.words;
			const points = read.points;
			const source = sourceOnly ? read.words || undefined : read.source;
			if (type === "abstract" && !out.length && words) overview = words;
			else if (open && (type === "context" || (type === "info" && /^context$/i.test(title)))) {
				if (source) open.source = source;
				// "Source" alone is a callout that only says who said it first.
				if (words || points.length) {
					if (title && !/^(context|source)$/i.test(title)) open.headline = title;
					if (words) open.context = words;
					if (points.length) open.points = points;
				}
			}
			return;
		}
		let time: string | undefined;
		let link: string | undefined;
		let tags: string[] = [];
		let rows = lines;
		const end = rows[rows.length - 1];
		const old = end.match(TIME);
		const fresh = end.match(TIME_LINK);
		const place = old || fresh ? null : end.match(PLACE_END);
		if (old) {
			time = old[1];
			rows = rows.slice(0, -1);
		} else if (fresh) {
			time = fresh[1];
			link = fresh[2].trim() || undefined;
			tags = splitTags(fresh[3]).tags;
			rows = rows.slice(0, -1);
		} else if (place && place.index !== undefined) {
			// A layout of your own: the place link closes the quote's last line, maybe after its words.
			if (/^\d/.test(place[1])) time = place[1];
			link = place[2].trim() || undefined;
			tags = splitTags(place[3]).tags;
			const before = end.slice(0, place.index).replace(/[\s\u2014\u2013\-\u00b7|,(]+$/, "").trim();
			rows = before ? [...rows.slice(0, -1), before] : rows.slice(0, -1);
		}
		let colour: string | undefined;
		const pictures: string[] = [];
		const text = rows
			.map((l, i) => {
				let line = l.replace(EMBED, (_m, wiki: string | undefined, md: string | undefined) => {
					pictures.push(pictureLink(wiki ?? md ?? ""));
					return " ";
				});
				if (i === 0) {
					line = line.replace(/^==/, "");
					const dot = line.match(DOT);
					if (dot) {
						colour = DOTS[dot[0].replace(/\uFE0F/g, "").trim()];
						line = line.slice(dot[0].length);
					}
				}
				return line;
			})
			.join(" ")
			.replace(/==/g, "")
			.replace(/\s+/g, " ")
			.trim();
		const said = splitTags(text);
		if (!said.text && !pictures.length) return;
		const q: ObsiQuote = { text: said.text, time, seconds: time ? secondsOf(time) : -1, kind: said.text ? "quote" : "scene" };
		if (colour) q.colour = colour;
		if (link) q.link = link;
		if (pictures.length) q.pictures = pictures.filter(Boolean);
		addTags(q, [...said.tags, ...tags]);
		out.push(q);
		open = q;
	};

	for (const raw of body.split(/\r?\n/)) {
		const m = raw.match(/^\s*>\s?(.*)$/);
		if (m) {
			block.push(m[1].trim());
			continue;
		}
		flush();
		const line = raw.trim();
		if (!line) continue;
		if (/^#{1,6}\s/.test(line)) {
			// A heading ("## Review") ends what a quote may own: the words under it are not its note.
			open = null;
			continue;
		}
		const id = line.match(BLOCK_LINE);
		if (id) {
			if (open) open.block = id[1];
			// The block id closes the quote: what follows is not its note.
			open = null;
			continue;
		}
		const moment = line.match(MOMENT);
		if (moment) {
			let rest = moment[3];
			const idEnd = rest.match(BLOCK_END);
			if (idEnd) rest = rest.slice(0, rest.length - idEnd[0].length);
			const { text, tags } = splitTags(rest);
			const q: ObsiQuote = { text: "", time: moment[1], seconds: secondsOf(moment[1]), kind: "moment" };
			if (moment[2].trim()) q.link = moment[2].trim();
			if (text) q.note = text.replace(/^\\/, "");
			addTags(q, tags);
			if (idEnd) q.block = idEnd[1];
			if (q.note) out.push(q);
			open = null;
			continue;
		}
		if (!open) continue;
		// Pictures under the quote are its pictures, not your words.
		if (PICTURES_LINE.test(line)) {
			const pics: string[] = [];
			line.replace(EMBED, (_m, wiki: string | undefined, md: string | undefined) => {
				pics.push(pictureLink(wiki ?? md ?? ""));
				return "";
			});
			open.pictures = [...(open.pictures ?? []), ...pics.filter(Boolean)];
			continue;
		}
		if (/^\*\*Linked:\*\*/.test(line)) continue;
		// AI's context in its one-line style. Its block id closes the quote.
		const ctx = line.match(CONTEXT_LINE);
		if (ctx) {
			let rest = ctx[1];
			const idEnd = rest.match(BLOCK_END);
			if (idEnd) rest = rest.slice(0, rest.length - idEnd[0].length);
			readContextLine(open, rest);
			if (idEnd) {
				open.block = idEnd[1];
				open = null;
			}
			continue;
		}
		// Your note, a line at a time, with any #tags at its end.
		let text = line;
		const idEnd = text.match(BLOCK_END);
		if (idEnd) text = text.slice(0, text.length - idEnd[0].length);
		const said = splitTags(text);
		addTags(open, said.tags);
		if (said.text) {
			const words = said.text.replace(/^\\/, "");
			open.note = open.note ? `${open.note}\n${words}` : words;
		}
		if (idEnd) {
			open.block = idEnd[1];
			open = null;
		}
	}
	flush();
	const quotes = out.sort((a, b) => (a.seconds < 0 ? 1e9 : a.seconds) - (b.seconds < 0 ? 1e9 : b.seconds));
	return overview ? { quotes, overview } : { quotes };
}

/** The quotes in an ObsiTube note's body, in movie order. See parseQuoteNote. */
export function parseQuotes(markdown: string): ObsiQuote[] {
	return parseQuoteNote(markdown).quotes;
}

/**
 * Should the day ObsiTube saw be added to the film's watch history?
 *
 * Not when that day is already there, and not when Reel already logged this
 * note's day once: you may have deleted that viewing on purpose.
 */
export function needsViewing(watched: unknown, day: string, done: string[], key: string): boolean {
	if (done.includes(key)) return false;
	const list = Array.isArray(watched) ? (watched as WatchEvent[]) : [];
	return !list.some((w) => w && typeof w === "object" && w.date === day);
}

/** The review ObsiTube wrote under "## Review", or "". */
export function parseReview(markdown: string): string {
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	const m = body.match(/^## Review[ \t]*\r?\n([\s\S]*?)(?=^>|^## |(?![\s\S]))/m);
	return m ? m[1].trim() : "";
}

/** A key for one verdict, so a changed rating is sent again and an unchanged one is not. */
export function verdictKey(m: ObsiMovie): string {
	return `${viewingKey(m)}|${m.rating ?? 0}|${m.liked ? 1 : 0}`;
}

/** One key per film and day, so a note that is saved again is logged once. */
export function viewingKey(m: ObsiMovie): string {
	return `${m.tmdbId ?? plain(m.title)}@${m.watched ?? ""}`;
}

/**
 * Every day the phone saw this film, oldest first: the `watches` list plus `watched`.
 * The last one is `watched`, the viewing a rating, like or review belongs to.
 */
export function viewingDays(m: ObsiMovie): string[] {
	const all = new Set(m.watches ?? []);
	if (m.watched) all.add(m.watched);
	return [...all].sort();
}

/** One key per un-like the phone wrote, so an old one is not applied again after you like it here. */
export function unlikeKey(m: ObsiMovie): string {
	return `${viewingKey(m)}|unliked@${m.updated ?? ""}`;
}

function norm(s: string): string {
	return s
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[^\p{L}\p{N}'# ]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * How well a quote from the film called [film] matches [query], the way ObsiTube's own quote search
 * ranks (QuoteContext.match): every word must be somewhere in its words, note, tags, context or the film's
 * name. Words in the quote count most, then your note and tags, then the context, then the film. The
 * whole phrase in the quote beats the same words apart. Null when a word is missing; 0 for no query.
 */
export function quoteMatch(query: string, q: ObsiQuote, film: string): number | null {
	const words = norm(query).split(" ").filter(Boolean);
	if (!words.length) return 0;
	const text = norm(q.text);
	const mine = norm(`${q.note ?? ""} ${(q.tags ?? []).map((t) => `#${t}`).join(" ")}`);
	const about = norm(`${q.headline ?? ""} ${q.context ?? ""} ${(q.points ?? []).join(" ")} ${q.source ?? ""}`);
	const name = norm(film);
	let score = 0;
	for (const w of words) {
		const bare = w.replace(/^#/, "");
		if (new RegExp(`(^| )${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)) score += 10;
		else if (text.includes(w)) score += 8;
		else if (mine.includes(w) || (w.startsWith("#") && mine.includes(`#${bare}`))) score += 6;
		else if (about.includes(w)) score += 3;
		else if (name.includes(w)) score += 2;
		else return null;
	}
	if (words.length > 1 && text.includes(words.join(" "))) score += 12;
	return score;
}

/** The quote ready to paste anywhere: its words in quote marks, then the film and time, then your note. */
export function shareQuote(q: ObsiQuote, filmLine: string): string {
	const parts: string[] = [];
	if (q.text) parts.push(`\u201C${q.text}\u201D`);
	const where = [filmLine, q.time].filter(Boolean).join(", ");
	if (where) parts.push(where);
	if (q.note) parts.push("", q.note);
	return parts.join("\n").trim();
}
