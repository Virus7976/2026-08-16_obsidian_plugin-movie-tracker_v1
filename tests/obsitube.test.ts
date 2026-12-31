/**
 * ObsiTube notes, read by Reel.
 *
 * The phone app writes the note; Reel only reads it. These pin the two things
 * that can go quietly wrong: a quote that loses its words or its time, and a
 * note matched to the wrong film (two films called "Dune").
 */

import {
	episodeLabel,
	findSeries,
	isObsiMovie,
	missingFacts,
	needsViewing,
	parseQuoteNote,
	parseQuotes,
	parseReview,
	quoteMatch,
	shareQuote,
	readFolderRequest,
	readObsiEpisode,
	readObsiMovie,
	readWatchlist,
	sameFilm,
	shouldUnlike,
	verdictKey,
	viewingDays,
	viewingKey,
} from "../src/obsitube";
import { readReelLink, reelLinkFor } from "../src/reelLink";
import { ObsiTubeLink } from "../src/obsitubeLink";
import { NoteWriter } from "../src/notes";
import { TFile } from "obsidian";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = ""): void {
	if (cond) {
		passed++;
		console.log(`  ok   ${name}`);
	} else {
		failed++;
		console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ""}`);
	}
}

// The exact shape ObsiTube's MovieNote.markdown writes.
const NOTE = [
	"---",
	"type: obsitube-movie",
	'title: "Blade Runner"',
	"year: 1982",
	"tmdb_id: 78",
	"watched: 2026-12-18",
	'where: "Web Video Caster"',
	"quotes: 3",
	"updated: 2026-12-18",
	"tags:",
	"  - movie",
	"---",
	"",
	"> 🟡 All those moments will be lost in time,",
	"> like tears in rain.",
	"> — 1:52:10",
	"",
	"My favourite.",
	"",
	"#scifi",
	"",
	"> Wake up. Time to die.",
	"> — 1:40:02",
	"",
	"> A line with no time",
	"",
].join("\n");

const q = parseQuotes(NOTE);
ok("three quotes", q.length === 3, JSON.stringify(q));
ok("movie order", q[0].time === "1:40:02" && q[1].time === "1:52:10", JSON.stringify(q.map((x) => x.time)));
ok("lines joined, dot gone", q[1].text === "All those moments will be lost in time, like tears in rain.", q[1].text);
ok("note text is not a quote", !q.some((x) => x.text.includes("favourite")));
ok("untimed quote last", q[2].text === "A line with no time" && q[2].seconds === -1);

// The shape ObsiTube writes since AI notes came: colored highlights, time links, tags and callouts.
const NEW_NOTE = [
	"---",
	"type: obsitube-movie",
	"---",
	"",
	"> [!abstract] How these fit together",
	"> The lines share one idea.",
	"",
	"> ==🟡Second line,==",
	"> ==that goes on.==",
	"> [1:02:35](obsitube://movie/x?t=3755) #bias #hope",
	"",
	"> [!context] What happens here",
	"> This comes near the end.",
	"",
	"^hl-1",
	"",
	"> ==🟢First line.==",
	"> [2:53](obsitube://movie/x?t=173)",
	"",
	"My own note.",
].join("\n");
const nq = parseQuotes(NEW_NOTE);
ok("AI callouts are not quotes", nq.length === 2, JSON.stringify(nq));
ok("newer time link read, in movie order", nq[0].time === "2:53" && nq[1].time === "1:02:35", JSON.stringify(nq));
ok("marks, link and tags gone", nq[0].text === "First line." && nq[1].text === "Second line, that goes on.", JSON.stringify(nq));
ok("Windows line ends", JSON.stringify(parseQuotes(NEW_NOTE.replace(/\n/g, "\r\n"))) === JSON.stringify(nq));

const fm = { type: "obsitube-movie", title: "Blade Runner", year: 1982, tmdb_id: 78, watched: "2026-12-18" };
const m = readObsiMovie(fm)!;
ok("reads the frontmatter", m.tmdbId === 78 && m.year === 1982 && m.watched === "2026-12-18");
ok("other notes are not ObsiTube", !isObsiMovie({ type: "film" }) && !isObsiMovie(null));
ok("bad day is dropped", readObsiMovie({ ...fm, watched: "yesterday" })!.watched === undefined);

// The facts the phone found: its `rated` is Reel's certification.
const facts = readObsiMovie({
	...fm,
	rated: "R",
	runtime: 117,
	genres: ["Science Fiction", "Drama"],
	parents_guide: ["Sex: Mild", "Violence: Severe", "Language: Moderate"],
})!;
ok("rated read as certification", facts.certification === "R", String(facts.certification));
ok("runtime read", facts.runtime === 117);
ok("genres read", JSON.stringify(facts.genres) === JSON.stringify(["Science Fiction", "Drama"]));
ok("parents guide read as lines", JSON.stringify(facts.parentsGuide) === JSON.stringify(["Sex: Mild", "Violence: Severe", "Language: Moderate"]));
ok("a comma string reads as a list", JSON.stringify(readObsiMovie({ ...fm, genres: "Drama, Crime" })!.genres) === JSON.stringify(["Drama", "Crime"]));
ok("N/A is no rating", readObsiMovie({ ...fm, rated: "N/A" })!.certification === undefined);
ok("only what Reel lacks is copied", JSON.stringify(missingFacts(facts, { certification: "PG-13", runtime: 117, genres: [] })) ===
	JSON.stringify({ genres: ["Science Fiction", "Drama"], parents_guide: ["Sex: Mild", "Violence: Severe", "Language: Moderate"] }));
ok("nothing missing, nothing copied", Object.keys(missingFacts(m, {})).length === 0);

ok("same TMDB number matches", sameFilm(m, { tmdbId: 78, title: "Something else" }));
ok("other TMDB number does not", !sameFilm(m, { tmdbId: 79, title: "Blade Runner", year: 1982 }));
const noId = readObsiMovie({ type: "obsitube-movie", title: "Dune", year: 2021 })!;
ok("title and year match", sameFilm(noId, { tmdbId: 438631, title: "Dune", year: 2021 }));
ok("same title, other year does not", !sameFilm(noId, { tmdbId: 841, title: "Dune", year: 1984 }));
ok("'The' and case do not matter", sameFilm(readObsiMovie({ type: "obsitube-movie", title: "the matrix" })!, { tmdbId: 603, title: "The Matrix", year: 1999 }));

const key = viewingKey(m);
ok("new day needs a viewing", needsViewing([{ date: "2026-01-01" }], "2026-12-18", [], key));
ok("day already there does not", !needsViewing([{ date: "2026-12-18" }], "2026-12-18", [], key));
ok("logged once, never again", !needsViewing([], "2026-12-18", [key], key));

// A rated note, as ObsiTube writes it after the movie.
const RATED = [
	"---",
	"type: obsitube-movie",
	'title: "Blade Runner"',
	"tmdb_id: 78",
	"watched: 2026-12-18",
	"rating: 4.5",
	"liked: true",
	"---",
	"",
	"## Review",
	"",
	"Rain, neon, and that speech.",
	"Still holds up.",
	"",
	"> Wake up. Time to die.",
	"> — 1:40:02",
	"",
].join("\n");
const rm = readObsiMovie({ type: "obsitube-movie", title: "Blade Runner", tmdb_id: 78, watched: "2026-12-18", rating: 4.5, liked: true })!;
ok("rating and liked read", rm.rating === 4.5 && rm.liked === true);
ok("review read, quotes left out", parseReview(RATED) === "Rain, neon, and that speech.\nStill holds up.", JSON.stringify(parseReview(RATED)));
ok("no review is empty", parseReview(NOTE) === "");
ok("quotes still read under a review", parseQuotes(RATED).length === 1 && parseQuotes(RATED)[0].text === "Wake up. Time to die.");
ok("a new rating is a new verdict", verdictKey(rm) !== verdictKey({ ...rm, rating: 4 }));
ok("unrated has no stars", readObsiMovie({ type: "obsitube-movie", title: "X", rating: 0 })!.rating === undefined);

const wl = readWatchlist({ type: "obsitube-watchlist", want: [438631, "603", -1, "x"], dropped: [78] });
ok("watchlist note read", JSON.stringify(wl) === JSON.stringify({ want: [438631, 603], dropped: [78] }), JSON.stringify(wl));
ok("a movie note is not a watchlist", readWatchlist({ type: "obsitube-movie", want: [1] }) === null);
ok("empty lists are fine", JSON.stringify(readWatchlist({ type: "obsitube-watchlist" })) === JSON.stringify({ want: [], dropped: [] }));

// ---- IMDb ids, episodes and un-likes ----

const imdbOnly = readObsiMovie({ type: "obsitube-movie", title: "Blade Runner", imdb_id: "TT0083658" })!;
ok("imdb id read, lower-cased", imdbOnly.imdbId === "tt0083658" && imdbOnly.tmdbId === undefined);
ok("imdb id matches with no TMDB number", sameFilm(imdbOnly, { tmdbId: 78, title: "Another name", imdbId: "tt0083658" }));
ok("other imdb id does not", !sameFilm(imdbOnly, { tmdbId: 78, title: "Blade Runner", imdbId: "tt1856101" }));
ok("no imdb id on the film: title decides", sameFilm(imdbOnly, { tmdbId: 78, title: "Blade Runner" }));

ok("liked: false is read as false", readObsiMovie({ ...fm, liked: false })!.liked === false);
ok("no liked is undefined", readObsiMovie(fm)!.liked === undefined);
ok("false with no known change unlikes", shouldUnlike({ ...m, liked: false }));
ok("false as new as the change unlikes", shouldUnlike({ ...m, liked: false, updated: "2026-12-18" }, "2026-12-18"));
ok("false older than the change does not", !shouldUnlike({ ...m, liked: false, updated: "2026-12-17" }, "2026-12-18"));
ok("false with no updated loses to a change", !shouldUnlike({ ...m, liked: false }, "2026-12-18"));
ok("missing liked never unlikes", !shouldUnlike({ ...m, updated: "2026-12-30" }));

const EP_FM = {
	type: "obsitube-episode",
	title: "Monk",
	season: 3,
	episode: 4,
	episode_title: "Mr. Monk Gets Cabin Fever",
	tmdb_tv_id: 1695,
	imdb_id: "tt0312172",
	watched: "2026-12-18",
	quotes: 2,
	updated: "2026-12-18",
};
const ep = readObsiEpisode(EP_FM)!;
ok("episode read", ep.season === 3 && ep.episode === 4 && ep.tmdbTvId === 1695 && ep.imdbId === "tt0312172" && ep.episodeTitle === "Mr. Monk Gets Cabin Fever");
ok("episode label", episodeLabel(ep) === "S3 E4");
ok("a movie note is not an episode", readObsiEpisode({ ...EP_FM, type: "obsitube-movie" }) === null);
ok("an episode needs its number", readObsiEpisode({ ...EP_FM, episode: undefined }) === null);
const shows = [
	{ tmdbId: 1695, title: "Monk", imdbId: "tt0312172", path: "a" },
	{ tmdbId: 2000, title: "Corner Gas", imdbId: "tt0407362", path: "b" },
	{ tmdbId: 3000, title: "Shameless", path: "c" },
	{ tmdbId: 3001, title: "Shameless", path: "d" },
];
ok("series by TMDB number", findSeries(ep, shows)?.path === "a");
ok("series by imdb id", findSeries(readObsiEpisode({ ...EP_FM, title: "x", tmdb_tv_id: undefined, imdb_id: "tt0407362" })!, shows)?.path === "b");
ok("series by title", findSeries(readObsiEpisode({ ...EP_FM, title: "corner gas", tmdb_tv_id: undefined, imdb_id: undefined })!, shows)?.path === "b");
ok("two series with one name: no guess", findSeries(readObsiEpisode({ ...EP_FM, title: "Shameless", tmdb_tv_id: undefined, imdb_id: undefined })!, shows) === undefined);
ok("unknown series is undefined", findSeries(readObsiEpisode({ ...EP_FM, title: "Psych", tmdb_tv_id: 9, imdb_id: undefined })!, shows) === undefined);

// ---- Folder requests from the phone's Movie settings ----
const CUR = { filmFolder: "Movies", seriesFolder: "Series", posterFolder: "Movies/_posters" };
const REQ = { type: "obsitube-settings", filmFolder: "Film notes", seriesFolder: "/Series/", updated: "2026-12-18T21:40:00" };
const r1 = readFolderRequest(REQ, CUR, "");
ok("only the folder that differs is a request", JSON.stringify(r1?.changes) === JSON.stringify([{ key: "filmFolder", from: "Movies", to: "Film notes" }]), JSON.stringify(r1));
ok("the stamp comes back to remember", r1?.stamp === "2026-12-18T21:40:00");
ok("an applied request is not asked again", readFolderRequest(REQ, CUR, "2026-12-18T21:40:00") === null);
ok("an older request is ignored", readFolderRequest(REQ, CUR, "2026-12-19T08:00:00") === null);
ok("a newer request is real", readFolderRequest({ ...REQ, updated: "2026-12-20T09:00:00" }, CUR, "2026-12-18T21:40:00")?.changes.length === 1);
ok("no stamp, no request", readFolderRequest({ ...REQ, updated: undefined }, CUR, "") === null);
ok("an empty folder is no request", readFolderRequest({ type: "obsitube-settings", filmFolder: "  ", updated: "2026-12-18T21:40:00" }, CUR, "")?.changes.length === 0);
ok("other notes are not requests", readFolderRequest({ ...REQ, type: "obsitube-watchlist" }, CUR, "") === null);
ok("a parsed date stamp works", readFolderRequest({ ...REQ, updated: new Date("2026-12-18T21:40:00Z") }, CUR, "")?.stamp === "2026-12-18T21:40:00");

// `watches`: every viewing day, oldest first. `watched` stays the latest.
{
	const m = readObsiMovie({ type: "obsitube-movie", title: "Heat", watched: "2026-12-18", watches: ["2026-12-18", "2025-03-02", "nope", "2025-03-02", "2026-01-10"] })!;
	ok("watches read oldest first, once each, junk dropped", JSON.stringify(m.watches) === JSON.stringify(["2025-03-02", "2026-01-10", "2026-12-18"]), JSON.stringify(m.watches));
	ok("viewing days end on watched", JSON.stringify(viewingDays(m)) === JSON.stringify(["2025-03-02", "2026-01-10", "2026-12-18"]));
	const old = readObsiMovie({ type: "obsitube-movie", title: "Heat", watched: "2026-12-18" })!;
	ok("an older note without watches: just watched", JSON.stringify(viewingDays(old)) === JSON.stringify(["2026-12-18"]) && old.watches!.length === 0);
	const noLatest = readObsiMovie({ type: "obsitube-movie", title: "Heat", watches: ["2025-03-02", "2026-01-10"] })!;
	ok("no watched: the latest of watches stands in", noLatest.watched === "2026-01-10");
	ok("the latest day keeps the old key", viewingKey(m) === viewingKey(old));
	const ep = readObsiEpisode({ type: "obsitube-episode", title: "Monk", season: 1, episode: 2, watches: ["2026-01-01", "2026-02-01"] })!;
	ok("episode watches read too", ep.watches!.length === 2 && ep.watched === "2026-02-01");
}

/* A vault just real enough for the link and the real note writer. */
function makeVault(notes: { path: string; fm: Record<string, unknown>; body?: string }[]) {
	const files = new Map<string, { file: TFile; fm: Record<string, unknown>; body: string }>();
	for (const n of notes) {
		const file = new TFile();
		file.path = n.path;
		file.basename = n.path.replace(/\.md$/, "").split("/").pop() ?? n.path;
		files.set(n.path, { file, fm: n.fm, body: n.body ?? "" });
	}
	const entry = (path: string, f: Record<string, unknown>) => ({
		path,
		type: f.type,
		tmdbId: Number(f.tmdb_id ?? 0),
		title: String(f.title ?? ""),
		year: f.year,
		imdbId: f.imdb_id,
		liked: f.liked === true,
		watched: Array.isArray(f.watched) ? f.watched : [],
		seasons: Array.isArray(f.seasons) ? f.seasons : [],
	});
	const of = (type: string) => [...files.entries()].filter(([, r]) => r.fm.type === type).map(([p, r]) => entry(p, r.fm));
	let saves = 0;
	const plugin: Record<string, unknown> = {
		app: {
			vault: {
				getMarkdownFiles: () => [...files.values()].map((r) => r.file),
				getAbstractFileByPath: (p: string) => files.get(p)?.file ?? null,
				cachedRead: async (f: TFile) => files.get(f.path)?.body ?? "",
				append: async (f: TFile, text: string) => {
					const row = files.get(f.path);
					if (row) row.body += text;
				},
			},
			metadataCache: { getFileCache: (f: TFile) => ({ frontmatter: files.get(f.path)?.fm }) },
			fileManager: {
				processFrontMatter: async (f: TFile, fn: (fm: Record<string, unknown>) => void) => {
					const row = files.get(f.path);
					if (row) fn(row.fm);
				},
			},
		},
		settings: {
			obsitubeLog: true,
			obsitubeLogged: [] as string[],
			obsitubeLikedAt: {} as Record<string, string>,
			obsitubeSettingsStamp: "",
			linkFromDailyNote: false,
			filmFolder: "Movies",
			seriesFolder: "Series",
			posterFolder: "Movies/_posters",
		},
		saveSettings: async () => void saves++,
		library: {
			films: () => of("film"),
			shows: () => of("tv"),
			byTmdbId: (id: number, type: string) => of(type).find((e) => e.tmdbId === id),
			rebuild: () => {},
		},
		credentials: { readyWithoutAsking: false },
		undo: { record: () => {}, recordCreation: () => {}, offer: () => {} },
	};
	plugin.notes = new NoteWriter(plugin as never);
	const link = new ObsiTubeLink(plugin as never);
	return { link, plugin, fm: (p: string) => files.get(p)!.fm, notes: plugin.notes as NoteWriter, file: (p: string) => files.get(p)!.file };
}

async function main(): Promise<void> {
	// Quote counts for the posters, and every quote for the Quotes screen.
	{
		const v = makeVault([
			{ path: "Movies/Blade Runner (1982).md", fm: { type: "film", tmdb_id: 78, title: "Blade Runner", year: 1982, watched: [] } },
			{ path: "Movies/Heat.md", fm: { type: "film", tmdb_id: 949, title: "Heat", year: 1995, watched: [] } },
			{ path: "Obsi/ObsiTube/Blade Runner.md", fm: { type: "obsitube-movie", title: "Blade Runner", tmdb_id: 78, quotes: 5, watched: "2026-12-18" }, body: FULL },
			{ path: "Obsi/ObsiTube/Unknown.md", fm: { type: "obsitube-movie", title: "Not Here", quotes: 1, watched: "2026-12-01" }, body: "> Hello.\n> \u2014 0:10\n" },
			{ path: "Obsi/ObsiTube/Empty.md", fm: { type: "obsitube-movie", title: "Heat", tmdb_id: 949, quotes: 0 } },
		]);
		const br = { path: "Movies/Blade Runner (1982).md" } as never;
		const heat = { path: "Movies/Heat.md" } as never;
		ok("count from the note's property before any body is read", v.link.quoteCount(br) === 5);
		ok("a note with no quotes counts nothing", v.link.quoteCount(heat) === 0);
		ok("quotes exist", v.link.hasQuotes());
		const all = await v.link.allQuotes();
		ok("every note with quotes, matched where it can be", all.length === 2 && all[0].entry?.path === "Movies/Blade Runner (1982).md" && !all[1].entry, JSON.stringify(all.map((x) => x.title)));
		ok("after reading, the count is what the body holds", v.link.quoteCount(br) === 4, String(v.link.quoteCount(br)));
		ok("the overview travels with the note", all[0].parts.overview?.startsWith("Both lines") === true);
		const none = makeVault([{ path: "Movies/Heat.md", fm: { type: "film", tmdb_id: 949, title: "Heat", watched: [] } }]);
		ok("no ObsiTube notes: the Quotes screen stays hidden", !none.link.hasQuotes());
	}

	// A folder request is applied once, without asking, and only for the folder that changed.
	{
		const v = makeVault([{ path: "Obsi/ObsiTube/Reel settings.md", fm: { ...REQ } }]);
		const st = v.plugin.settings as Record<string, string>;
		await v.link.sweep();
		ok("requested folder applied", st.filmFolder === "Film notes" && st.seriesFolder === "Series", JSON.stringify(st));
		ok("request stamp remembered", st.obsitubeSettingsStamp === "2026-12-18T21:40:00");
		st.filmFolder = "Movies";
		await v.link.sweep();
		ok("an applied request is not applied again", st.filmFolder === "Movies");
	}

	// An episode is ticked once, with the phone's day, and a second sweep changes nothing.
	{
		const v = makeVault([
			{ path: "Series/Monk.md", fm: { type: "tv", tmdb_id: 1695, title: "Monk", status: "watching", seasons: [{ n: 3, watched: "1-2", total: 16 }] } },
			{ path: "Obsi/ObsiTube/Monk S3E4.md", fm: { ...EP_FM }, body: "> Here's what happened.\n> — 12:01\n" },
		]);
		await v.link.sweep();
		const after = JSON.stringify(v.fm("Series/Monk.md"));
		const s3 = (v.fm("Series/Monk.md").seasons as { n: number; watched: string }[]).find((s) => s.n === 3)!;
		ok("episode ticked", s3.watched === "1-2,4", s3.watched);
		const last = v.fm("Series/Monk.md").last_watched as { season: number; episode: number; date: string };
		ok("last watched is the phone's episode and day", last.season === 3 && last.episode === 4 && last.date === "2026-12-18", JSON.stringify(last));
		await v.link.sweep();
		ok("a second sweep changes nothing", JSON.stringify(v.fm("Series/Monk.md")) === after);
		// Unticked here on purpose: the phone's note must not tick it again.
		(v.fm("Series/Monk.md").seasons as { n: number; watched: string }[])[0].watched = "1-2";
		await v.link.sweep();
		ok("an episode unticked here stays unticked", (v.fm("Series/Monk.md").seasons as { watched: string }[])[0].watched === "1-2");
		const q = await v.link.quotesFor({ type: "tv", path: "Series/Monk.md", tmdbId: 1695, title: "Monk", seasons: [] } as never);
		ok("episode quotes on the series, labelled", q.length === 1 && q[0].label === "S3 E4" && q[0].quotes.length === 1, JSON.stringify(q.map((x) => x.label)));
	}

	// An episode of a series not in the library is ignored: nothing created, nothing remembered.
	{
		const v = makeVault([
			{ path: "Series/Monk.md", fm: { type: "tv", tmdb_id: 1695, title: "Monk", seasons: [{ n: 3, watched: "", total: 16 }] } },
			{ path: "Obsi/ObsiTube/Psych S1E1.md", fm: { ...EP_FM, title: "Psych", tmdb_tv_id: 1447, imdb_id: "tt0491738" } },
		]);
		await v.link.sweep();
		ok("unknown series: nothing ticked", (v.fm("Series/Monk.md").seasons as { watched: string }[])[0].watched === "");
		ok("unknown series: nothing remembered", ((v.plugin.settings as { obsitubeLogged: string[] }).obsitubeLogged).length === 0);
	}

	// Matching by IMDb id: a movie note with no TMDB number logs the day on the right film.
	{
		const v = makeVault([
			{ path: "Movies/Blade Runner (1982).md", fm: { type: "film", tmdb_id: 78, title: "Blade Runner", year: 1982, imdb_id: "tt0083658", status: "watchlist", watched: [] } },
			{ path: "Movies/Other.md", fm: { type: "film", tmdb_id: 1, title: "Blade Runner", year: 1982, imdb_id: "tt9999999", watched: [] } },
			{ path: "Obsi/ObsiTube/Blade Runner.md", fm: { type: "obsitube-movie", title: "Blade Runner", year: 1982, imdb_id: "tt0083658", watched: "2026-12-18" } },
		]);
		await v.link.sweep();
		const w = v.fm("Movies/Blade Runner (1982).md").watched as { date: string }[];
		ok("imdb match logs the day", w.length === 1 && w[0].date === "2026-12-18", JSON.stringify(w));
		ok("the same-titled film is untouched", (v.fm("Movies/Other.md").watched as unknown[]).length === 0);
	}

	// Every day in `watches` is logged once, oldest first; the rating and review go on the latest only.
	{
		const v = makeVault([
			{ path: "Movies/Heat.md", fm: { type: "film", tmdb_id: 949, title: "Heat", year: 1995, status: "watchlist", watched: [] } },
			{
				path: "Obsi/ObsiTube/Heat.md",
				fm: { type: "obsitube-movie", title: "Heat", year: 1995, tmdb_id: 949, watched: "2026-12-18", watches: ["2025-03-02", "2026-01-10", "2026-12-18"], rating: 4.5 },
				body: "## Review\nThe bank scene.\n\n> You're never going to see me again.\n> — 1:10:00\n",
			},
		]);
		await v.link.sweep();
		const w = v.fm("Movies/Heat.md").watched as { date: string; rating?: number; rewatch?: boolean }[];
		ok("every phone day logged", JSON.stringify(w.map((x) => x.date)) === JSON.stringify(["2025-03-02", "2026-01-10", "2026-12-18"]), JSON.stringify(w));
		ok("first viewing is not a rewatch, later ones are", w[0].rewatch === false && w[1].rewatch === true && w[2].rewatch === true, JSON.stringify(w));
		ok("the rating is on the latest day only", w[2].rating === 4.5 && w[0].rating == null && w[1].rating == null, JSON.stringify(w));
		const after = JSON.stringify(v.fm("Movies/Heat.md"));
		await v.link.sweep();
		ok("a second sweep doubles nothing", JSON.stringify(v.fm("Movies/Heat.md")) === after);
		// A viewing deleted here stays deleted.
		(v.fm("Movies/Heat.md").watched as unknown[]).splice(0, 1);
		await v.link.sweep();
		ok("an earlier day deleted here is not logged again", (v.fm("Movies/Heat.md").watched as unknown[]).length === 2);
	}

	// The review goes under the latest day, once.
	{
		const notes = [
			{ path: "Movies/Heat.md", fm: { type: "film", tmdb_id: 949, title: "Heat", year: 1995, watched: [] } as Record<string, unknown>, body: "" },
			{
				path: "Obsi/ObsiTube/Heat.md",
				fm: { type: "obsitube-movie", title: "Heat", tmdb_id: 949, watched: "2026-12-18", watches: ["2025-03-02", "2026-12-18"], rating: 4 },
				body: "## Review\nThe bank scene.\n",
			},
		];
		const v = makeVault(notes);
		await v.link.sweep();
		await v.link.sweep();
		const reviews = await (v.plugin.app as { vault: { cachedRead: (f: TFile) => Promise<string> } }).vault.cachedRead(v.file("Movies/Heat.md"));
		const heads = reviews.match(/^## .*$/gm) ?? [];
		ok("one review, under the latest day", heads.length === 1 && /2026/.test(heads[0]) && !/2025/.test(heads[0]) && reviews.includes("The bank scene."), JSON.stringify(heads));
	}

	// An older note already logged by `watched` alone: a `watches` list added later fills in the rest.
	{
		const v = makeVault([
			{ path: "Movies/Heat.md", fm: { type: "film", tmdb_id: 949, title: "Heat", watched: [{ date: "2026-12-18", rewatch: false }] } },
			{ path: "Obsi/ObsiTube/Heat.md", fm: { type: "obsitube-movie", title: "Heat", tmdb_id: 949, watched: "2026-12-18" } },
		]);
		await v.link.sweep();
		const logged = (v.plugin.settings as { obsitubeLogged: string[] }).obsitubeLogged;
		ok("watched alone still logs its key", logged.includes("949@2026-12-18"), JSON.stringify(logged));
		v.fm("Obsi/ObsiTube/Heat.md").watches = ["2025-03-02", "2026-12-18"];
		await v.link.sweep();
		const w = v.fm("Movies/Heat.md").watched as { date: string; rewatch?: boolean }[];
		ok("the earlier day is added, the latest not doubled", JSON.stringify(w.map((x) => x.date)) === JSON.stringify(["2025-03-02", "2026-12-18"]), JSON.stringify(w));
		ok("the added earlier day is not a rewatch", w[0].rewatch === false, JSON.stringify(w));
	}

	// liked: false clears; missing liked keeps; an older un-like loses to a like made in Reel.
	{
		const film = (liked: unknown, updated?: string) => [
			{ path: "Movies/Dune.md", fm: { type: "film", tmdb_id: 438631, title: "Dune", year: 2021, liked: true, watched: [{ date: "2026-12-18" }] } },
			{ path: "Obsi/ObsiTube/Dune.md", fm: { type: "obsitube-movie", title: "Dune", year: 2021, tmdb_id: 438631, watched: "2026-12-18", ...(liked === undefined ? {} : { liked }), ...(updated ? { updated } : {}) } },
		];
		const a = makeVault(film(false, "2026-12-18"));
		await a.link.sweep();
		ok("explicit liked: false clears", a.fm("Movies/Dune.md").liked === undefined);
		// Liked again here: the same old note must not clear it a second time.
		await a.notes.toggleLiked(a.file("Movies/Dune.md"));
		await a.link.sweep();
		ok("liked again here stays liked", a.fm("Movies/Dune.md").liked === true);

		const b = makeVault(film(undefined));
		await b.link.sweep();
		ok("missing liked keeps the like", b.fm("Movies/Dune.md").liked === true);

		const c = makeVault(film(false, "2026-12-01"));
		(c.plugin.settings as { obsitubeLikedAt: Record<string, string> }).obsitubeLikedAt = { "film:438631": "2026-12-10" };
		await c.link.sweep();
		ok("an un-like older than a like made here loses", c.fm("Movies/Dune.md").liked === true);
	}
}

// ---- The whole note, as ObsiTube's MovieNote.body writes it today (NoteKit.entry + HighlightContext) ----
const FULL = [
	"---",
	"type: obsitube-movie",
	'title: "Blade Runner"',
	"quotes: 4",
	"---",
	"",
	"## Review",
	"",
	"Still the best.",
	"",
	"> [!abstract] How these fit together",
	"> Both lines are about [[#^hl-a1|seeing things]] and losing them.",
	"",
	"> ==🟡I've seen things you people wouldn't believe.==",
	"> [1:51:44](obsitube://movie/m1?t=6704)",
	"",
	"The whole film in one line. #mortality",
	"",
	"> [!context] Roy's last speech",
	"> Roy, dying, tells Deckard what he saw.",
	">",
	"> - Hauer rewrote it the night before.",
	"> - The hunter becomes the witness.",
	">",
	"> Source: Roy Batty",
	">",
	"> **Linked:** [[#^hl-b2|All those moments]]: the same idea",
	"",
	"^hl-a1",
	"",
	"> ==🔵All those moments will be lost in time,==",
	"> ==like tears in rain.==",
	"> [1:52:10](obsitube://movie/m1?t=6730) #mortality #rain",
	"",
	"^hl-b2",
	"",
	"Text after a block id is nobody's note.",
	"",
	"- [1:58:02](obsitube://movie/m1?t=7082) The unicorn. #dream ^hl-c3",
	"",
	"- [1:59:00](obsitube://movie/m1?t=7140) ^hl-d4",
	"",
	"> ![[Obsi/ObsiTube/Scenes/br-roof.jpg]]",
	"> [1:50:00](obsitube://movie/m1?t=6600)",
	"",
	"^hl-e5",
].join("\n");
const full = parseQuoteNote(FULL);
const fq = full.quotes;
ok("overview read, links made plain", full.overview === "Both lines are about seeing things and losing them.", String(full.overview));
ok("quotes, scene and the noted moment; the bare moment left out", fq.length === 4, JSON.stringify(fq.map((x) => x.kind)));
const roy = fq.find((x) => x.block === "hl-a1")!;
ok("colour from the dot", roy?.colour === "yellow" && fq.find((x) => x.block === "hl-b2")?.colour === "blue");
ok("own note under the quote, tags taken off it", roy.note === "The whole film in one line." && roy.tags?.join() === "mortality", JSON.stringify(roy));
ok("context headline", roy.headline === "Roy's last speech", String(roy.headline));
ok("context words and points", roy.context === "Roy, dying, tells Deckard what he saw." && roy.points?.length === 2, JSON.stringify(roy));
ok("source read, linked line skipped", roy.source === "Roy Batty" && !roy.context?.includes("Linked"));
ok("link back into the app", roy.link === "obsitube://movie/m1?t=6704");
const rain = fq.find((x) => x.block === "hl-b2")!;
ok("tags on the time line", rain.tags?.join() === "mortality,rain" && !rain.note, JSON.stringify(rain));
ok("nothing after a block id becomes a note", !fq.some((x) => x.note?.includes("nobody")));
const moment = fq.find((x) => x.kind === "moment")!;
ok("a moment keeps its note, tags and id", moment?.note === "The unicorn." && moment.tags?.join() === "dream" && moment.block === "hl-c3", JSON.stringify(moment));
const scene = fq.find((x) => x.kind === "scene")!;
ok("a scene is its picture", scene?.pictures?.[0] === "Obsi/ObsiTube/Scenes/br-roof.jpg" && scene.text === "" && scene.block === "hl-e5", JSON.stringify(scene));
ok("movie order", fq.map((x) => x.time).join() === "1:50:00,1:51:44,1:52:10,1:58:02", fq.map((x) => x.time).join());
ok("review words are no quote's note", !fq.some((x) => x.note?.includes("best")));
ok("Windows line ends read the same", JSON.stringify(parseQuoteNote(FULL.replace(/\n/g, "\r\n"))) === JSON.stringify(full));
ok("a Source-only callout sets the source, no headline", (() => {
	const q = parseQuotes("> ==Hi.==\n> [0:05](x)\n\n> [!context] Source\n> Someone\n\n^hl-z")[0];
	return q.source === "Someone" && !q.headline && !q.context;
})());

// ---- Search, ranked the way the phone ranks ----
ok("words in the quote rank above the film's name", (quoteMatch("tears", rain, "Blade Runner") ?? 0) > (quoteMatch("blade", rain, "Blade Runner") ?? 0));
ok("a missing word is no match", quoteMatch("tears unicorn", rain, "Blade Runner") === null);
ok("a #tag finds its quotes", quoteMatch("#rain", rain, "Blade Runner") != null && quoteMatch("#rain", roy, "Blade Runner") === null);
ok("context is searched too", quoteMatch("hunter", roy, "Blade Runner") != null);
ok("the whole phrase beats the words apart", (quoteMatch("tears in rain", rain, "") ?? 0) > (quoteMatch("rain tears", rain, "") ?? 0));
ok("copy text", shareQuote(roy, "Blade Runner (1982)") === "\u201CI've seen things you people wouldn't believe.\u201D\nBlade Runner (1982), 1:51:44\n\nThe whole film in one line.");

// ---- obsidian://reel ----
const l1 = readReelLink({ action: "reel", imdb: "TT0083658", tab: "quotes" });
ok("imdb link", l1.kind === "title" && l1.imdb === "tt0083658" && l1.tab === "quotes", JSON.stringify(l1));
const l2 = readReelLink({ tmdb: "1399", type: "tv" });
ok("tmdb series link", l2.kind === "title" && l2.tmdb === 1399 && l2.type === "tv", JSON.stringify(l2));
ok("title and year", (() => {
	const t = readReelLink({ title: "Blade Runner", year: "1982" });
	return t.kind === "title" && t.title === "Blade Runner" && t.year === 1982 && !t.tmdb;
})());
ok("junk ids are ignored", readReelLink({ imdb: "12345", tmdb: "abc" }).kind === "none");
ok("a view link", JSON.stringify(readReelLink({ view: "quotes", q: "rain" })) === JSON.stringify({ kind: "view", view: "quotes", query: "rain" }));
const built = reelLinkFor({ type: "film", tmdbId: 78, imdbId: "tt0083658", title: "Blade Runner", year: 1982 }, "My Vault", "quotes");
ok("built link", built === "obsidian://reel?vault=My%20Vault&tmdb=78&type=movie&imdb=tt0083658&tab=quotes", built);
ok("a built link reads back", (() => {
	const back = readReelLink(Object.fromEntries(new URL(built.replace("obsidian://", "http://x/")).searchParams));
	return back.kind === "title" && back.tmdb === 78 && back.imdb === "tt0083658" && back.type === "film" && back.tab === "quotes";
})());

main()
	.catch((e) => {
		failed++;
		console.log(`  FAIL threw: ${e instanceof Error ? e.stack : e}`);
	})
	.finally(() => {
		console.log(`\nobsitube: ${passed} passed, ${failed} failed`);
		if (failed) process.exit(1);
	});
