/**
 * ObsiTube, the phone app, writes one note per movie you mark quotes in.
 *
 * Its frontmatter says `type: obsitube-movie`, with `title`, `year`,
 * `tmdb_id` (when the movie was picked from TMDB), `watched` (the day) and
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

export const OBSITUBE_TYPE = "obsitube-movie";
export const WATCHLIST_TYPE = "obsitube-watchlist";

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
	/** The day it was watched, YYYY-MM-DD. */
	watched?: string;
	/** Stars, 0.5 to 5. */
	rating?: number;
	liked?: boolean;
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
	const num = (v: unknown): number | undefined => {
		const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
		return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined;
	};
	const day = typeof fm.watched === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fm.watched.trim()) ? fm.watched.trim() : undefined;
	const stars = typeof fm.rating === "number" ? fm.rating : typeof fm.rating === "string" ? Number(fm.rating) : NaN;
	return {
		title,
		year: num(fm.year),
		tmdbId: num(fm.tmdb_id),
		watched: day,
		rating: Number.isFinite(stars) && stars > 0 ? Math.min(5, stars) : undefined,
		liked: fm.liked === true || fm.liked === "true" ? true : undefined,
	};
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
 * The TMDB number decides when both sides have one. Without it the title must
 * match, and the year too when both know it: two films called "Dune" are not
 * one film.
 */
export function sameFilm(m: ObsiMovie, film: { tmdbId: number; title: string; year?: number }): boolean {
	if (m.tmdbId && film.tmdbId) return m.tmdbId === film.tmdbId;
	if (plain(m.title) !== plain(film.title) || !plain(m.title)) return false;
	return !m.year || !film.year || m.year === film.year;
}

function secondsOf(time: string): number {
	const parts = time.split(":").map((p) => Number(p));
	if (parts.some((p) => !Number.isFinite(p))) return -1;
	return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** A colour dot ObsiTube puts before the first line. */
const DOT = /^[\u{1F534}\u{1F7E0}\u{1F7E1}\u{1F7E2}\u{1F535}\u{1F7E3}\u{1F7E4}⚫⚪]️?\s*/u;
const TIME = /^[—–-]\s*(\d{1,2}(?::\d{2}){1,2})\s*$/;

/** The quotes in an ObsiTube note's body, in movie order. */
export function parseQuotes(markdown: string): ObsiQuote[] {
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	const out: ObsiQuote[] = [];
	let block: string[] = [];
	const flush = (): void => {
		if (!block.length) return;
		let time: string | undefined;
		const last = block[block.length - 1].match(TIME);
		if (last) {
			time = last[1];
			block = block.slice(0, -1);
		}
		const text = block
			.map((l, i) => (i === 0 ? l.replace(DOT, "") : l))
			.join(" ")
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
