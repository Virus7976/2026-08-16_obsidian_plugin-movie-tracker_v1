/**
 * The diary — every viewing, newest first, grouped by month.
 *
 * The library grid shows *titles*; this shows *viewings*. That's the whole
 * distinction, and it's why the watch history is an array: a film seen twice
 * appears in the grid once, at its most recent date, and the earlier viewing is
 * invisible anywhere else. Here it gets its own row.
 */

import { onHold } from "../ui/titleMenu";
import { MarkdownPostProcessorContext, MarkdownRenderChild, TFile } from "obsidian";
import type ReelPlugin from "../main";
import type { Entry } from "../types";
import { prettyDate } from "../util/dates";
import { renderStarsStatic } from "../ui/stars";
import { renderEmpty } from "../ui/empty";
import { markJumpRow } from "../util/jump";

interface Viewing {
	entry: Entry;
	date: string;
	rating?: number;
	rewatch: boolean;
	/** "S1E4" for a series entry. Absent for films, which have no episode. */
	episode?: string;
}

export function registerDiaryBlock(plugin: ReelPlugin): void {
	plugin.registerMarkdownCodeBlockProcessor(
		"diary",
		(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
			ctx.addChild(new DiaryBlock(plugin, el, parseOptions(source)));
		}
	);
}

interface DiaryOptions {
	year?: number;
	limit?: number;
}

function parseOptions(source: string): DiaryOptions {
	const opts: DiaryOptions = {};
	for (const line of source.split("\n")) {
		const [k, v] = line.split(":").map((s) => s?.trim().toLowerCase());
		if (!k || !v) continue;
		if (k === "year" && /^\d{4}$/.test(v)) opts.year = parseInt(v, 10);
		if (k === "limit") {
			const n = parseInt(v, 10);
			if (Number.isFinite(n) && n > 0) opts.limit = n;
		}
	}
	return opts;
}

/** Flatten watch history — films and series alike — into one dated stream. */
export function viewings(entries: Entry[], year?: number): Viewing[] {
	const out: Viewing[] = [];
	for (const entry of entries) {
		for (const w of entry.watched) {
			if (!w.date) continue;
			if (year && !w.date.startsWith(String(year))) continue;
			out.push({ entry, date: w.date, rating: w.rating ?? undefined, rewatch: w.rewatch === true });
		}

		// Series had no way into the Diary at all.
		//
		// Only films keep a dated watch history. A series records progress as
		// a range of episode numbers per season, which carries no dates, so a
		// week of television left the Diary completely empty — reading as if
		// the app had lost it rather than never having stored it.
		//
		// `last_watched` is the one date a series does keep, set whenever you
		// tick an episode. So: one entry per series, not one per episode.
		// Inventing dates for the other twenty episodes of a season you binged
		// would be fabricating history, and a wrong date is worse than a
		// missing one in the view whose entire job is recording when.
		if (entry.type === "tv" && entry.lastWatched?.date) {
			const date = entry.lastWatched.date;
			if (!year || date.startsWith(String(year))) {
				out.push({
					entry,
					date,
					rating: entry.rating ?? undefined,
					rewatch: false,
					episode: `S${entry.lastWatched.season}E${entry.lastWatched.episode}`,
				});
			}
		}
	}
	return out.sort((a, b) => b.date.localeCompare(a.date));
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

class DiaryBlock extends MarkdownRenderChild {
	constructor(
		private plugin: ReelPlugin,
		containerEl: HTMLElement,
		private opts: DiaryOptions
	) {
		super(containerEl);
	}

	onload(): void {
		this.containerEl.addClass("reel-block");
		this.render();
		this.registerEvent(this.plugin.library.on("changed", () => this.render()));
	}

	private render(): void {
		const el = this.containerEl;
		el.empty();

		const visible = this.plugin.visible(this.plugin.library.all());
		let rows = viewings(visible, this.opts.year);
		if (this.opts.limit) rows = rows.slice(0, this.opts.limit);

		if (!rows.length) {
			// The commonest cause by far is a library of films marked watched
			// with no dated viewing behind them — imported notes, or an older
			// version of Reel. Saying so is more use than "nothing here".
			const hasFilms = this.plugin.library.all().some((e) => e.status === "watched");
			renderEmpty(el, {
				icon: "calendar-days",
				title: "No viewings logged yet",
				body: hasFilms
					? "You have watched titles, but none carry a date. The Diary reads dates, so anything without one stays out of it. Log a viewing to place it."
					: "Log something you have seen and it appears here, newest first.",
				actions: [{ label: "Log a viewing", primary: true, onClick: () => this.plugin.openSearch() }],
			});
			return;
		}

		el.createDiv({
			cls: "reel-block-count",
			text: `${rows.length} viewing${rows.length === 1 ? "" : "s"}`,
		});

		const list = el.createDiv({ cls: "reel-diary" });
		paintDiaryRows(this.plugin, list, rows, async (v) => {
			const file = this.plugin.app.vault.getAbstractFileByPath(v.entry.path);
			if (file instanceof TFile) await this.plugin.app.workspace.getLeaf(false).openFile(file);
		});
	}
}

/**
 * The diary's rows, in one place, because there were two.
 *
 * This list is rendered by the ```diary``` block *and* by the Diary tab, and
 * the two copies had drifted — which is what duplicated rendering always does,
 * given time. The block's rows carried `role="button"`, a tabindex and an
 * aria-label naming the title, the date and the rating; the tab's carried none
 * of the three, and dropped the year from the title as well. So the version
 * nobody has to go looking for was the accessible one, and the tab — the screen
 * actually opened every day — announced each of four hundred rows as nothing at
 * all.
 *
 * Neither copy was wrong on purpose. The tab was written first and the block
 * was improved later, which is the ordinary way this happens and the reason the
 * fix is to have one of them rather than to keep them matching.
 *
 * `extras` is the one genuine difference: the tab shows what you wrote that
 * night under the night you wrote it, and the block does not.
 */
export function paintDiaryRows(
	plugin: ReelPlugin,
	list: HTMLElement,
	rows: Viewing[],
	onOpen: (v: Viewing) => void,
	opts: { extras?: (body: HTMLElement, v: Viewing) => void } = {}
): void {
	let currentMonth = "";
	let currentDay = "";

	// What each month holds, so its header can say so: how many viewings, and
	// the average of the ones you rated.
	const months = new Map<string, { n: number; rated: number; sum: number }>();
	for (const v of rows) {
		const key = v.date.slice(0, 7);
		const m = months.get(key) ?? { n: 0, rated: 0, sum: 0 };
		m.n += 1;
		if (v.rating != null) {
			m.rated += 1;
			m.sum += v.rating;
		}
		months.set(key, m);
	}

	for (const v of rows) {
		const month = v.date.slice(0, 7);
		const newMonth = month !== currentMonth;
		if (newMonth) {
			currentMonth = month;
			currentDay = "";
			const [y, m] = month.split("-");
			const head = list.createDiv({ cls: "reel-diary-month" });
			head.createSpan({ cls: "reel-diary-month-name", text: `${MONTHS[parseInt(m, 10) - 1]} ${y}` });
			const stat = months.get(month);
			if (stat) {
				const avg = stat.rated ? ` · avg ${(stat.sum / stat.rated).toFixed(1)}★` : "";
				head.createSpan({ cls: "reel-diary-month-stat", text: `${stat.n} viewing${stat.n === 1 ? "" : "s"}${avg}` });
			}
		}

		const row = list.createDiv({ cls: "reel-diary-row" });
		// { and } jump from month to month.
		// One stop that Enter opens, named by its title (the row starts with the day).
		markJumpRow(row, { label: v.entry.title, open: true, group: newMonth });
		// The day number, the poster and the stars are all visual, so without
		// this there is nothing for a screen reader to announce.
		row.setAttr("role", "button");
		row.setAttr("tabindex", "0");
		row.setAttr(
			"aria-label",
			`${v.entry.title}, watched ${prettyDate(v.date)}${v.rating != null ? `, rated ${v.rating} out of 5` : ""}`
		);

		// The day shows once; later viewings the same day line up beneath it, so
		// a night with three films reads as one night, not three rows to decode.
		const day = row.createDiv({ cls: "reel-diary-day" });
		if (v.date !== currentDay) {
			currentDay = v.date;
			day.createSpan({ cls: "reel-diary-daynum", text: String(parseInt(v.date.slice(8, 10), 10)) });
			const [yy, mm, dd] = v.date.split("-").map((x) => parseInt(x, 10));
			day.createSpan({
				cls: "reel-diary-weekday",
				text: new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { weekday: "short" }),
			});
		} else {
			row.addClass("is-same-day");
		}

		const thumb = row.createDiv({ cls: "reel-diary-thumb" });
		plugin.posters.attach(thumb, v.entry);

		const body = row.createDiv({ cls: "reel-diary-body" });
		const title = body.createDiv({ cls: "reel-diary-title" });
		title.createSpan({ text: v.entry.title });
		if (v.entry.year) title.createSpan({ cls: "reel-dim", text: ` ${v.entry.year}` });

		const meta = body.createDiv({ cls: "reel-diary-meta" });
		// The episode reads first: for a series, "S1E4" is the entry, and the
		// title alone would make three weeks of a run look identical.
		if (v.episode) meta.createSpan({ cls: "reel-badge", text: v.episode });
		if (v.rating != null) renderStarsStatic(meta, v.rating);
		if (v.rewatch) meta.createSpan({ cls: "reel-badge subtle", text: "rewatch" });
		if (v.entry.liked) meta.createSpan({ cls: "reel-diary-liked", text: "♥", attr: { "aria-label": "Liked" } });

		opts.extras?.(body, v);

		onHold(plugin, row, v.entry);
		row.addEventListener("click", () => onOpen(v));
		row.addEventListener("keydown", (ev: KeyboardEvent) => {
			if (ev.key === "Enter" || ev.key === " ") {
				ev.preventDefault();
				onOpen(v);
			}
		});
	}
}
