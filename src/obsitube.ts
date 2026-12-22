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
	};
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

/** A colour dot ObsiTube puts before the first line. */
const DOT = /^[\u{1F534}\u{1F7E0}\u{1F7E1}\u{1F7E2}\u{1F535}\u{1F7E3}\u{1F7E4}⚫⚪]️?\s*/u;
const TIME = /^[—–-]\s*(\d{1,2}(?::\d{2}){1,2})\s*$/;
/** The newer time line: a link into the film, then any tags. "[2:53](obsitube://movie/x?t=173) #bias" */
const TIME_LINK = /^\[(\d{1,2}(?::\d{2}){1,2})\]\([^)]*\)/;

/**
 * The quotes in an ObsiTube note's body, in movie order. Two shapes are read: the older "🟡 line" with
 * "— 1:52:10" under it, and the newer "==🟡line==" with a time link. A callout ("[!context]") is AI's
 * note about the film, not something said in it.
 */
export function parseQuotes(markdown: string): ObsiQuote[] {
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	const out: ObsiQuote[] = [];
	let block: string[] = [];
	const flush = (): void => {
		if (!block.length) return;
		if (/^\[!/.test(block[0])) {
			block = [];
			return;
		}
		let time: string | undefined;
		const end = block[block.length - 1];
		const last = end.match(TIME) ?? end.match(TIME_LINK);
		if (last) {
			time = last[1];
			block = block.slice(0, -1);
		}
		const text = block
			.map((l, i) => (i === 0 ? l.replace(/^==/, "").replace(DOT, "") : l))
			.join(" ")
			.replace(/==/g, "")
			.replace(/\s+/g, " ")
			.trim();
		if (text) out.push({ text, time, seconds: time ? secondsOf(time) : -1 });
		block = [];
	};
	for (const raw of body.split(/\r?\n/)) {
		const m = raw.match(/^\s*>\s?(.*)$/);
		if (m) block.push(m[1].trim());
		else flush();
	}
	flush();
	return out.sort((a, b) => (a.seconds < 0 ? 1e9 : a.seconds) - (b.seconds < 0 ? 1e9 : b.seconds));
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
