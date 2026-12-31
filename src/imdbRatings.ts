/**
 * IMDb's star rating, with no key.
 *
 * OMDb gives the IMDb rating too, but only with a key most people never get,
 * so most libraries showed no IMDb score at all. IMDb's own site reads its
 * ratings from the same endpoint the parents guide uses, and that endpoint
 * answers many titles in one request. This is the phone app's approach
 * (obsi-core `ImdbRatings`), ported: ask for a page of ids at once, keep the
 * answers, and write them into the note the way OMDb does.
 *
 * Polite by construction. Asks are gathered for a moment and sent together,
 * at most 25 ids a request and one request at a time. Every answer, including
 * "IMDb has no rating", is kept in the response cache, so a title is asked
 * about once per cache period, not once per screen.
 *
 * Optional, like every other enrichment: a refusal or a changed endpoint
 * leaves the score off and nothing else changes.
 */

import { requestUrl, TFile } from "obsidian";
import type ReelPlugin from "./main";
import type { Entry } from "./types";

export interface ImdbRating {
	/** Out of 10. */
	score: number;
	votes: number;
}

/** What an IMDb title id looks like. Anything else is never sent. */
export const IMDB_ID = /^tt\d{5,10}$/;

/** Ids per request. IMDb answers this many comfortably in one go. */
const BATCH = 25;

/** One query asking for every id at once, each under its own alias. */
export function ratingsQuery(ids: string[]): string {
	return "{" + ids.map((id, n) => `t${n}:title(id:"${id}"){id ratingsSummary{aggregateRating voteCount}}`).join(" ") + "}";
}

/** Read IMDb's answer. Titles with no rating, or a zero, are left out. */
export function parseRatings(json: unknown): Map<string, ImdbRating> {
	const out = new Map<string, ImdbRating>();
	const data = (json as { data?: Record<string, unknown> } | null)?.data;
	if (!data || typeof data !== "object") return out;
	for (const v of Object.values(data)) {
		const o = v as { id?: unknown; ratingsSummary?: { aggregateRating?: unknown; voteCount?: unknown } } | null;
		if (!o || typeof o.id !== "string") continue;
		const score = Number(o.ratingsSummary?.aggregateRating);
		if (!Number.isFinite(score) || score <= 0) continue;
		const votes = Number(o.ratingsSummary?.voteCount);
		out.set(o.id, { score, votes: Number.isFinite(votes) && votes > 0 ? Math.round(votes) : 0 });
	}
	return out;
}

type Cached = ImdbRating | { none: true };

export class ImdbRatings {
	/** Known answers. null means IMDb was asked and has none. */
	private known = new Map<string, ImdbRating | null>();
	private waiting = new Map<string, ((r: ImdbRating | null) => void)[]>();
	private queue = new Set<string>();
	private timer: number | null = null;
	private running = false;
	/** TMDB "m123" or "t123" to an IMDb id, or null when TMDB has none. */
	private ids = new Map<string, Promise<string | null>>();
	/** TMDB id lookups in flight, so a shelf of forty asks four at a time. */
	private lookups = 0;
	private lookupQueue: (() => void)[] = [];
	/** Notes already tried this session, so a repaint does not ask again. */
	private tried = new Set<string>();
	private filling = false;

	constructor(private plugin: ReelPlugin) {}

	/** Off with "Enrich new notes automatically": this is a call to a third party on Reel's initiative. */
	get enabled(): boolean {
		return this.plugin.settings.enrich !== false;
	}

	/** The rating if it is already known, without asking. */
	peek(imdbId: string | undefined): ImdbRating | undefined {
		return imdbId ? this.known.get(imdbId) ?? undefined : undefined;
	}

	/** The rating for one IMDb id. Gathered with any others asked for in the same moment. */
	async get(imdbId: string): Promise<ImdbRating | null> {
		if (!IMDB_ID.test(imdbId)) return null;
		if (this.known.has(imdbId)) return this.known.get(imdbId) ?? null;
		const cached = await this.plugin.tmdb.readExternalCache<Cached>(`imdbr-${imdbId}`);
		if (cached) {
			const r = "none" in cached ? null : cached;
			this.known.set(imdbId, r);
			return r;
		}
		if (!this.enabled) return null;
		return new Promise((resolve) => {
			const list = this.waiting.get(imdbId) ?? [];
			list.push(resolve);
			this.waiting.set(imdbId, list);
			this.queue.add(imdbId);
			this.schedule();
		});
	}

	/** The rating for a TMDB title, finding its IMDb id first. */
	async forTmdb(tmdbId: number, type: "movie" | "tv"): Promise<{ imdbId: string; rating: ImdbRating | null } | null> {
		if (!tmdbId) return null;
		const imdbId = await this.imdbIdFor(tmdbId, type);
		if (!imdbId) return null;
		return { imdbId, rating: await this.get(imdbId) };
	}

	private imdbIdFor(tmdbId: number, type: "movie" | "tv"): Promise<string | null> {
		const key = `${type === "tv" ? "t" : "m"}${tmdbId}`;
		const had = this.ids.get(key);
		if (had) return had;
		const owned = this.plugin.library.byTmdbId(tmdbId, type === "tv" ? "tv" : "film");
		const p =
			owned?.imdbId && IMDB_ID.test(owned.imdbId)
				? Promise.resolve(owned.imdbId)
				: this.lookup(() => this.plugin.tmdb.imdbIdFor(tmdbId, type)).catch(() => null);
		this.ids.set(key, p);
		return p;
	}

	/** Four TMDB lookups at a time. */
	private async lookup<T>(run: () => Promise<T>): Promise<T> {
		if (this.lookups >= 4) await new Promise<void>((go) => this.lookupQueue.push(go));
		this.lookups++;
		try {
			return await run();
		} finally {
			this.lookups--;
			this.lookupQueue.shift()?.();
		}
	}

	private schedule(): void {
		if (this.timer != null || this.running) return;
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.drain();
		}, 150);
	}

	private async drain(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			while (this.queue.size) {
				const batch = [...this.queue].slice(0, BATCH);
				batch.forEach((id) => this.queue.delete(id));
				const found = await this.fetch(batch);
				for (const id of batch) {
					// A failed request is not an answer: leave it unknown so a later visit asks again.
					if (found === null) {
						this.settle(id, null, false);
						continue;
					}
					const r = found.get(id) ?? null;
					this.settle(id, r, true);
					await this.plugin.tmdb.writeExternalCache<Cached>(`imdbr-${id}`, r ?? { none: true }, false);
				}
				if (this.queue.size) await new Promise((go) => window.setTimeout(go, 400));
			}
		} finally {
			this.running = false;
		}
	}

	private settle(id: string, r: ImdbRating | null, remember: boolean): void {
		if (remember) this.known.set(id, r);
		const list = this.waiting.get(id) ?? [];
		this.waiting.delete(id);
		for (const done of list) done(r);
	}

	/** One request for up to 25 ids. Null when the request itself failed. */
	private async fetch(ids: string[]): Promise<Map<string, ImdbRating> | null> {
		const clean = ids.filter((id) => IMDB_ID.test(id));
		if (!clean.length) return new Map();
		try {
			const res = await requestUrl({
				url: "https://api.graphql.imdb.com/",
				method: "POST",
				contentType: "application/json",
				headers: { Accept: "application/json", "x-imdb-client-name": "imdb-web-next-localized" },
				body: JSON.stringify({ query: ratingsQuery(clean) }),
				throw: false,
			});
			if (res.status >= 400) return null;
			return parseRatings(res.json);
		} catch {
			return null;
		}
	}

	/**
	 * Write IMDb's rating into notes that have none.
	 *
	 * Only where `imdb_rating` is empty, so a score OMDb wrote is never
	 * overwritten. A note with no `imdb_id` gets one from TMDB first, and it is
	 * written alongside, since it is a fact about the title like any other.
	 * Each note is tried once a session. Returns how many notes were written.
	 */
	async fillNotes(entries: Entry[], limit = 150): Promise<number> {
		if (!this.enabled || this.filling) return 0;
		const todo = entries.filter((e) => e.imdbRating == null && !this.tried.has(e.path) && (e.imdbId || e.tmdbId > 0)).slice(0, limit);
		if (!todo.length) return 0;
		this.filling = true;
		let written = 0;
		try {
			const jobs = todo.map(async (e) => {
				this.tried.add(e.path);
				let imdbId = e.imdbId && IMDB_ID.test(e.imdbId) ? e.imdbId : null;
				if (!imdbId && e.tmdbId > 0 && this.plugin.credentials.readyWithoutAsking) {
					imdbId = await this.imdbIdFor(e.tmdbId, e.type === "tv" ? "tv" : "movie");
				}
				if (!imdbId) return;
				const r = await this.get(imdbId);
				if (!r) return;
				if (await this.write(e.path, imdbId, r)) written++;
			});
			await Promise.all(jobs);
		} finally {
			this.filling = false;
		}
		return written;
	}

	/** Write one note's rating, the same keys OMDb writes. False when nothing changed. */
	private async write(path: string, imdbId: string, r: ImdbRating): Promise<boolean> {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return false;
		let changed = false;
		await this.plugin.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			if (fm.imdb_rating != null && fm.imdb_rating !== "") return;
			fm.imdb_rating = r.score;
			if (r.votes) fm.imdb_votes = r.votes;
			if (!fm.imdb_id) fm.imdb_id = imdbId;
			changed = true;
		});
		return changed;
	}
}
