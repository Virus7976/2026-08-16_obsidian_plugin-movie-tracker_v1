/**
 * ObsiTube notes, read by Reel.
 *
 * The phone app writes the note; Reel only reads it. These pin the two things
 * that can go quietly wrong: a quote that loses its words or its time, and a
 * note matched to the wrong film (two films called "Dune").
 */

import { isObsiMovie, needsViewing, parseQuotes, parseReview, readObsiMovie, readWatchlist, sameFilm, verdictKey, viewingKey } from "../src/obsitube";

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

const fm = { type: "obsitube-movie", title: "Blade Runner", year: 1982, tmdb_id: 78, watched: "2026-12-18" };
const m = readObsiMovie(fm)!;
ok("reads the frontmatter", m.tmdbId === 78 && m.year === 1982 && m.watched === "2026-12-18");
ok("other notes are not ObsiTube", !isObsiMovie({ type: "film" }) && !isObsiMovie(null));
ok("bad day is dropped", readObsiMovie({ ...fm, watched: "yesterday" })!.watched === undefined);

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

console.log(`\nobsitube: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
