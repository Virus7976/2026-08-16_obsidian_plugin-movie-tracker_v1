/**
 * The link to ObsiTube, the phone app that marks quotes while a movie plays.
 *
 * Two jobs. The film's or series' page asks `quotesFor` for the quotes saved
 * in it. And when an ObsiTube note arrives or changes, `sweep` adds that day
 * to the film's watch history, or ticks the episode on the series, if "Take
 * changes from ObsiTube" is on.
 *
 * An episode is only ever ticked on a series already in the library. A series
 * is never created from an episode note.
 *
 * A film not yet in the library is added as watched, but only when the TMDB
 * key can be read without a prompt. A passphrase box that opens on its own,
 * because a phone synced a note, would be a surprise. Such a film waits for
 * the next sweep after the keys are unlocked.
 */

import { Notice, TFile, debounce } from "obsidian";
import type ReelPlugin from "./main";
import type { Entry } from "./types";
import {
	type ObsiEpisode,
	type ObsiMovie,
	type ObsiQuote,
	episodeKey,
	episodeLabel,
	findSeries,
	isObsiEpisode,
	isObsiMovie,
	needsViewing,
	parseQuotes,
	parseReview,
	readFolderRequest,
	readObsiEpisode,
	readObsiMovie,
	readWatchlist,
	sameFilm,
	shouldUnlike,
	unlikeKey,
	verdictKey,
	viewingDays,
	viewingKey,
} from "./obsitube";
import { todayISO } from "./util/dates";
import { inRange } from "./util/ranges";

export interface QuoteNote {
	file: TFile;
	/** The day it was watched, YYYY-MM-DD. */
	watched?: string;
	/** "S3 E4" for an episode's quotes; none for a film's. */
	label?: string;
	quotes: ObsiQuote[];
}

export class ObsiTubeLink {
	private running = false;
	private again = false;

	constructor(private plugin: ReelPlugin) {}

	/** Start listening. Call once the layout is ready. */
	watch(): void {
		const soon = debounce(() => void this.sweep(), 2000, true);
		this.plugin.registerEvent(
			this.plugin.app.metadataCache.on("changed", (file) => {
				const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
				if (isObsiMovie(fm) || isObsiEpisode(fm) || readWatchlist(fm) || fm?.type === "obsitube-settings") soon();
			})
		);
		soon();
	}

	/** Every ObsiTube note in the vault, with what its frontmatter says. */
	notes(): { file: TFile; movie: ObsiMovie }[] {
		const out: { file: TFile; movie: ObsiMovie }[] = [];
		for (const file of this.plugin.app.vault.getMarkdownFiles()) {
			const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!isObsiMovie(fm)) continue;
			const movie = readObsiMovie(fm as Record<string, unknown>);
			if (movie) out.push({ file, movie });
		}
		return out;
	}

	/** Every ObsiTube episode note in the vault. */
	episodes(): { file: TFile; episode: ObsiEpisode }[] {
		const out: { file: TFile; episode: ObsiEpisode }[] = [];
		for (const file of this.plugin.app.vault.getMarkdownFiles()) {
			const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!isObsiEpisode(fm)) continue;
			const episode = readObsiEpisode(fm as Record<string, unknown>);
			if (episode) out.push({ file, episode });
		}
		return out;
	}

	/**
	 * The ObsiTube notes for this film, newest viewing first, with their quotes. For a series, its
	 * episodes' notes, latest episode first, each labelled "S3 E4".
	 */
	async quotesFor(entry: Entry): Promise<QuoteNote[]> {
		const out: QuoteNote[] = [];
		if (entry.type === "film") {
			const film = { tmdbId: entry.tmdbId, title: entry.title, year: entry.year, imdbId: entry.imdbId };
			for (const n of this.notes().filter((x) => sameFilm(x.movie, film))) {
				const quotes = parseQuotes(await this.plugin.app.vault.cachedRead(n.file));
				if (quotes.length) out.push({ file: n.file, watched: n.movie.watched, quotes });
			}
			return out.sort((a, b) => (b.watched ?? "").localeCompare(a.watched ?? ""));
		}
		const shows = this.plugin.library.shows();
		const mine = this.episodes().filter((n) => findSeries(n.episode, shows)?.path === entry.path);
		mine.sort((a, b) => b.episode.season - a.episode.season || b.episode.episode - a.episode.episode);
		for (const n of mine) {
			const quotes = parseQuotes(await this.plugin.app.vault.cachedRead(n.file));
			if (quotes.length) out.push({ file: n.file, watched: n.episode.watched, label: episodeLabel(n.episode), quotes });
		}
		return out;
	}

	/** Log the days ObsiTube saw. Safe to call any time: each day is logged once. */
	async sweep(): Promise<void> {
		if (!this.plugin.settings.obsitubeLog) return;
		if (this.running) {
			this.again = true;
			return;
		}
		this.running = true;
		try {
			do {
				this.again = false;
				for (const n of this.notes()) await this.logOne(n.file, n.movie);
				// Oldest first, so the last-watched episode ends on the one you watched last.
				const eps = this.episodes().map((n) => n.episode);
				eps.sort((x, y) => (x.watched ?? "").localeCompare(y.watched ?? "") || x.season - y.season || x.episode - y.episode);
				for (const ep of eps) await this.logEpisode(ep);
				await this.watchlist();
				await this.folderRequests();
			} while (this.again);
		} finally {
			this.running = false;
		}
	}

	/**
	 * The phone's watchlist changes. A film to add is added (when the TMDB key can be read without a
	 * prompt). A film to take off goes to the trash, but only while it is still only on the watchlist:
	 * a film with any viewing, rating or review is never removed this way.
	 */
	private async watchlist(): Promise<void> {
		for (const file of this.plugin.app.vault.getMarkdownFiles()) {
			const list = readWatchlist(this.plugin.app.metadataCache.getFileCache(file)?.frontmatter);
			if (!list) continue;
			for (const id of list.want) {
				if (this.plugin.library.byTmdbId(id, "film")) continue;
				if (!this.plugin.credentials.readyWithoutAsking) break;
				try {
					await this.plugin.notes.createFromResult({ id, media_type: "movie" }, { date: todayISO(), watchlist: true });
				} catch {
					/* offline: the next sweep tries again */
				}
			}
			for (const id of list.dropped) {
				const e = this.plugin.library.byTmdbId(id, "film");
				if (!e || e.status !== "watchlist" || e.watched.length || e.rating != null) continue;
				const f = this.plugin.app.vault.getAbstractFileByPath(e.path);
				if (f instanceof TFile) await this.plugin.app.fileManager.trashFile(f);
			}
		}
	}

	/**
	 * Folder changes made in the phone's Movie settings. The phone cannot write Reel's settings while
	 * Obsidian runs, so it leaves a request note. Each real change is applied the way the folder box
	 * in Reel's settings applies it (save, then re-read the library; no notes are moved), and said in
	 * one Notice. Each request is applied once.
	 */
	private async folderRequests(): Promise<void> {
		const s = this.plugin.settings;
		const names = { filmFolder: "Films folder", seriesFolder: "Series folder", posterFolder: "Poster folder" };
		for (const file of this.plugin.app.vault.getMarkdownFiles()) {
			const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
			const req = readFolderRequest(fm, s, s.obsitubeSettingsStamp);
			if (!req) continue;
			for (const c of req.changes) s[c.key] = c.to;
			s.obsitubeSettingsStamp = req.stamp;
			await this.plugin.saveSettings();
			if (!req.changes.length) continue;
			this.plugin.library.rebuild();
			new Notice(req.changes.map((c) => `${names[c.key]} is now ${c.to} (changed in ObsiTube).`).join("\n"));
		}
	}

	private async logOne(file: TFile, m: ObsiMovie): Promise<void> {
		if (!m.watched) return;
		const key = viewingKey(m);
		const verdict = verdictKey(m);
		const reviewKey = `${key}|review`;
		const done = this.plugin.settings.obsitubeLogged;
		const review = parseReview(await this.plugin.app.vault.cachedRead(file));
		const wantReview = !!review && !done.includes(reviewKey);
		const unliked = unlikeKey(m);
		const wantUnlike = m.liked === false && !done.includes(unliked);
		// The earlier days of the note's `watches` list, each logged once under its own key.
		const phoneDays = viewingDays(m);
		const earlier = phoneDays.filter((d) => d !== m.watched).map((d) => ({ date: d, key: viewingKey({ ...m, watched: d }) }));
		const wantEarlier = earlier.filter((e) => !done.includes(e.key));
		if (done.includes(key) && done.includes(verdict) && !wantReview && !wantUnlike && !wantEarlier.length) return;

		const entry =
			(m.tmdbId ? this.plugin.library.byTmdbId(m.tmdbId, "film") : undefined) ??
			this.plugin.library.films().find((e) => sameFilm(m, { tmdbId: e.tmdbId, title: e.title, year: e.year, imdbId: e.imdbId }));
		const added: string[] = [];
		try {
			if (entry) {
				const film = this.plugin.app.vault.getAbstractFileByPath(entry.path);
				if (!(film instanceof TFile)) return;
				const fm = this.plugin.app.metadataCache.getFileCache(film)?.frontmatter;
				// Before anything else is written: the un-like is weighed against likes made in Reel.
				if (wantUnlike) {
					if (fm?.liked && shouldUnlike(m, this.plugin.notes.likeChangedOn(fm))) {
						await this.plugin.notes.unlikeFromPhone(film);
					}
					added.push(unliked);
				}
				// Oldest first. Only the date: the rating, like and review belong to the latest day.
				const had = Array.isArray(fm?.watched) ? (fm.watched as { date?: unknown }[]).map((w) => String(w?.date ?? w)) : [];
				for (const e of wantEarlier) {
					if (needsViewing(fm?.watched, e.date, done, e.key)) {
						const rewatch = had.some((d) => d < e.date) || phoneDays.some((d) => d < e.date);
						await this.plugin.notes.logFilm(film, { date: e.date, rewatch, fromPhone: true });
					}
					added.push(e.key);
				}
				if (!done.includes(key)) {
					if (needsViewing(fm?.watched, m.watched, done, key)) {
						await this.plugin.notes.logFilm(film, { date: m.watched, rating: m.rating, liked: m.liked || undefined, fromPhone: true });
					}
					added.push(key);
				}
				if (!done.includes(verdict) && (m.rating || m.liked)) {
					await this.plugin.notes.rateViewing(film, m.watched, m.rating ?? 0, !!m.liked);
				}
				added.push(verdict);
				if (wantReview) {
					await this.plugin.notes.appendReview(film, m.watched, m.rating, review);
					added.push(reviewKey);
				}
			} else {
				// Not in the library yet. Needs the TMDB number and a key nobody has to type.
				if (!m.tmdbId || !this.plugin.credentials.readyWithoutAsking) return;
				if (!earlier.length) {
					await this.plugin.notes.createFromResult(
						{ id: m.tmdbId, media_type: "movie" },
						{ date: m.watched, rating: m.rating, liked: m.liked || undefined, review: review || undefined }
					);
				} else {
					// Created on the first day, then each later day in order; the latest carries the verdict.
					const film = await this.plugin.notes.createFromResult({ id: m.tmdbId, media_type: "movie" }, { date: earlier[0].date });
					for (const e of earlier.slice(1)) await this.plugin.notes.logFilm(film, { date: e.date, rewatch: true, fromPhone: true });
					await this.plugin.notes.logFilm(film, {
						date: m.watched,
						rewatch: true,
						rating: m.rating,
						liked: m.liked || undefined,
						review: review || undefined,
						fromPhone: true,
					});
				}
				added.push(key, verdict, ...earlier.map((e) => e.key));
				if (review) added.push(reviewKey);
				if (m.liked === false) added.push(unliked);
			}
		} catch {
			// Offline, or TMDB said no. The next sweep tries again.
			return;
		}
		await this.remember(done, added);
	}

	/**
	 * Tick one episode the phone saw, on a series already in the library. Each episode is ticked
	 * once: untick it here and a later sweep leaves it alone. A series not in the library is left
	 * alone too, and the episode is ticked if you add the series later.
	 */
	private async logEpisode(ep: ObsiEpisode): Promise<void> {
		const series = findSeries(ep, this.plugin.library.shows());
		if (!series) return;
		const key = episodeKey(ep, series.tmdbId || series.path);
		const rated = ep.rating ? `${key}|${ep.rating}` : null;
		const done = this.plugin.settings.obsitubeLogged;
		if (done.includes(key) && (!rated || done.includes(rated))) return;

		const file = this.plugin.app.vault.getAbstractFileByPath(series.path);
		if (!(file instanceof TFile)) return;
		const row = series.seasons.find((s) => s.n === ep.season);
		const seen = inRange(row?.watched, ep.episode);
		const added: string[] = [];
		try {
			if (rated && !done.includes(rated)) {
				// Rating an episode ticks it too, the same as the stars on the series page.
				await this.plugin.notes.rateEpisode(file, ep.season, ep.episode, ep.rating!);
				added.push(rated);
			}
			if (!done.includes(key)) {
				// The same path as "Mark watched" on the series page, with the phone's day. Already ticked
				// here: leave the last-watched episode where you put it.
				if (!seen) await this.plugin.notes.markEpisode(file, ep.season, ep.episode, ep.watched ?? todayISO());
				added.push(key);
			}
		} catch {
			return;
		}
		await this.remember(done, added);
	}

	/** One key per episode adds up quickly over a long series, so the memory is longer than films alone needed. */
	private async remember(done: string[], added: string[]): Promise<void> {
		if (!added.length) return;
		this.plugin.settings.obsitubeLogged = [...done, ...added.filter((k) => !done.includes(k))].slice(-4000);
		await this.plugin.saveSettings();
	}
}
