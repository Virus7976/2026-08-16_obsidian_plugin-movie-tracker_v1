/**
 * Citing quotes from ObsiTube, and reading every layout the phone can write.
 *
 * Pins three things that can go quietly wrong while you write:
 *   a citation that loses the film, the year or the link back to the quote;
 *   a search that misses a line you half remember, or lets a filter leak;
 *   a quote whose AI context or pictures are read as your own note.
 */

import { type ObsiQuote, parseQuoteNote } from "../src/obsitube";
import { citation, citations, citingNotes, filmCredit, findQuotes, looseMatch, placeAtCursor, readQuery, splitBlockLink } from "../src/cite";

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

// ---- citations ----
const rain: ObsiQuote = {
	text: "All those moments will be lost in time, like tears in rain.",
	time: "1:52:10",
	seconds: 6730,
	kind: "quote",
	block: "hl-2",
	note: "The whole film in one line.",
	headline: "Dying words",
	context: "Roy chooses mercy.",
	points: ["Improvised on set"],
	tags: ["mortality"],
};
const film = { title: "Blade Runner", year: 1982, reelLink: "obsidian://reel?tmdb=78&type=movie" };
const link = (shown: string): string => `[[Blade Runner#^hl-2|${shown}]]`;

ok(
	"quote block",
	citation(rain, film, link, { style: "quote" }) ===
		"> All those moments will be lost in time, like tears in rain.\n>\n> [Blade Runner](obsidian://reel?tmdb=78&type=movie) (1982), [[Blade Runner#^hl-2|1:52:10]]",
	citation(rain, film, link, { style: "quote" })
);
ok(
	"callout",
	citation(rain, film, link, { style: "callout" }) ===
		"> [!quote] [Blade Runner](obsidian://reel?tmdb=78&type=movie) (1982) \u00B7 [[Blade Runner#^hl-2|1:52:10]]\n> All those moments will be lost in time, like tears in rain.",
	citation(rain, film, link, { style: "callout" })
);
ok(
	"inline",
	citation(rain, film, link, { style: "inline" }) ===
		"\u201CAll those moments will be lost in time, like tears in rain.\u201D ([Blade Runner](obsidian://reel?tmdb=78&type=movie) (1982), [[Blade Runner#^hl-2|1:52:10]])",
	citation(rain, film, link, { style: "inline" })
);
const full = citation(rain, film, link, { style: "quote", withNotes: true });
ok("with your note and context", full.includes("> The whole film in one line.") && full.includes("> **Dying words.** Roy chooses mercy.") && full.includes("> - Improvised on set") && full.endsWith("1:52:10]]"), full);
ok("no time shows note", citation({ text: "Hi", seconds: -1 }, film, link, { style: "inline" }).endsWith("[[Blade Runner#^hl-2|note]])"));
ok("a moment cites your note", citation({ text: "", note: "The rain starts here", seconds: 12, time: "0:12", kind: "moment" }, film, link, { style: "inline" }).startsWith("\u201CThe rain starts here\u201D"));
ok("episode credit", filmCredit({ title: "Severance", label: "S2 E4" }) === "Severance S2 E4");
ok("brackets in a name are escaped", filmCredit({ title: "[REC]", reelLink: "obsidian://reel" }) === "[\\[REC\\]](obsidian://reel)");

const placed = (text: string, style: "quote" | "inline", before: string, after: string, prev = ""): string => {
	const p = placeAtCursor(text, style, before, after, prev);
	return p.text.slice(0, p.cursor) + "|" + p.text.slice(p.cursor);
};
ok("block starts on its own line", placed("> x", "quote", "I wrote", "") === "\n\n> x\n\n|");
ok("block at an empty line", placed("> x", "quote", "", "") === "> x\n\n|", placed("> x", "quote", "", ""));
ok("block under a paragraph gets a blank line", placed("> x", "quote", "", "", "My paragraph.") === "\n> x\n\n|");
ok("block before more text", placed("> x", "quote", "", "more") === "> x\n\n|");
ok("inline gets a space", placed("\u201Cx\u201D", "inline", "as Roy says", "") === " \u201Cx\u201D|");
ok("inline after a space", placed("\u201Cx\u201D", "inline", "as Roy says ", "") === "\u201Cx\u201D|");
ok("inline before a word gets a space", placed("\u201Cx\u201D", "inline", "says ", "and then") === "\u201Cx\u201D |");
ok("inline before a full stop gets none", placed("\u201Cx\u201D", "inline", "says ", ".") === "\u201Cx\u201D|");

// ---- search ----
const rows = [
	{ q: rain, film: "Blade Runner (1982)", year: 1982, cited: 2 },
	{ q: { text: "Wake up. Time to die.", time: "1:51:00", seconds: 6660, kind: "quote", tags: ["death"] } as ObsiQuote, film: "Blade Runner (1982)", year: 1982 },
	{ q: { text: "I'll be back.", time: "0:40:00", seconds: 2400, kind: "quote", tags: ["iconic"] } as ObsiQuote, film: "The Terminator (1984)", year: 1984 },
	{ q: { text: "", note: "The fight in the rain", time: "1:10:00", seconds: 4200, kind: "moment" } as ObsiQuote, film: "The Matrix (1999)", year: 1999 },
];
const texts = (r: typeof rows): string[] => r.map((x) => x.q.text || x.q.note || "");
ok("words find the line", findQuotes("tears rain", rows)[0]?.q === rain);
ok("one slip still finds it", findQuotes("tears in rian", rows)[0]?.q === rain, JSON.stringify(texts(findQuotes("tears in rian", rows))));
ok("swapped letters too", looseMatch("moemnts", rain.text) != null);
ok("short words must be right", looseMatch("tiem xy", rain.text) == null);
ok("film filter", findQuotes("film:terminator", rows).length === 1);
ok("quoted film filter", findQuotes('film:"blade runner" wake', rows).length === 1);
ok("year filter", findQuotes("year:1984", rows).length === 1 && findQuotes("year:1980..1989", rows).length === 3 && findQuotes("year:90s", rows).length === 1);
ok("tag filter", findQuotes("#death", rows).length === 1 && findQuotes("tag:mort", rows)[0]?.q === rain);
ok("leave a tag out", findQuotes("-#death film:blade", rows).length === 1);
ok("leave a word out", !texts(findQuotes("-rain", rows)).some((t) => t.toLowerCase().includes("rain")));
ok("is:moment", findQuotes("is:moment", rows).length === 1);
ok("has:cited", findQuotes("has:cited", rows).length === 1 && findQuotes("-has:cited", rows).length === 3);
ok("has:context", findQuotes("has:context", rows)[0]?.q === rain);
ok("filters alone keep the order", JSON.stringify(texts(findQuotes("year:1980..1989", rows))) === JSON.stringify(texts(rows.slice(0, 3))));
ok("exact beats loose", findQuotes("rain", rows)[0]?.q === rain);
ok("note words of a moment", findQuotes("fight", rows)[0]?.q.kind === "moment");
ok("nothing typed keeps all", findQuotes("", rows).length === rows.length);
ok("query parts", JSON.stringify(readQuery('film:"blade runner" year:1982 #x -y tears')) === JSON.stringify({ words: "tears", film: ["blade runner"], tags: ["x"], not: ["y"], years: [[1982, 1982]], is: [], has: [], no: [] }), JSON.stringify(readQuery('film:"blade runner" year:1982 #x -y tears')));

// ---- where a quote is cited ----
ok("block link split", JSON.stringify(splitBlockLink("Blade Runner#^hl-2")) === JSON.stringify({ note: "Blade Runner", block: "hl-2" }));
ok("heading link is not a block", splitBlockLink("Blade Runner#Review") === null);
const notes = new Set(["Obsi/ObsiTube/Blade Runner.md"]);
const resolve = (note: string): string | null => (note === "Blade Runner" ? "Obsi/ObsiTube/Blade Runner.md" : note === "Essay" ? "Essay.md" : null);
const map = citations(
	[
		{ path: "Essay.md", links: [{ link: "Blade Runner#^hl-2", line: 4 }, { link: "Blade Runner#^hl-2", line: 4 }, { link: "Blade Runner#^hl-2", line: 9 }] },
		{ path: "Daily/2026-12-23.md", links: [{ link: "Blade Runner#^hl-2", line: 1 }, { link: "Essay#^p1", line: 2 }] },
		{ path: "Obsi/ObsiTube/Blade Runner.md", links: [{ link: "Blade Runner#^hl-2", line: 30 }] },
	],
	resolve,
	notes
);
const at = map.get("Obsi/ObsiTube/Blade Runner.md#hl-2") ?? [];
ok("each place once", at.length === 3, JSON.stringify(at));
ok("the quote note citing itself does not count", !at.some((x) => x.path.startsWith("Obsi/")));
ok("links to other notes are not citations", ![...map.keys()].some((k) => k.startsWith("Essay")));
ok("notes counted once", citingNotes(at).length === 2);

// ---- every layout the phone writes ----
const LAYOUTS = `---
type: obsitube-movie
title: Blade Runner
---

> ==⭐Wake up. Time to die.== [1:51:44](obsitube://movie/x?t=6704) #death

^hl-a

> ==🔵All those moments will be lost in time.==
> [1:52:10](obsitube://movie/x?t=6730)

![](Obsi/ObsiTube/Pictures/rain%20shot.jpg)

My favourite line.

**Context:** **Dying words.** Roy chooses mercy. · Improvised on set · Cut from the script Source: Rutger Hauer ^hl-b

**Linked:** [[#^hl-a|Wake up. Time to die.]]: the same scene

> A line with no time [↗](obsitube://movie/x)

**Context:** Source: The novel ^hl-c

> ==🟢Seen with a dash.==
> — [2:00:01](obsitube://movie/x?t=7201)

^hl-d
`;
const lq = parseQuoteNote(LAYOUTS).quotes;
const byBlock = (b: string): ObsiQuote | undefined => lq.find((x) => x.block === b);
ok("every quote read", lq.length === 4, JSON.stringify(lq));
const a = byBlock("hl-a");
ok("one-line layout: words, time, link and tags", a?.text === "Wake up. Time to die." && a.time === "1:51:44" && a.link === "obsitube://movie/x?t=6704" && a.tags?.[0] === "death" && a.colour === "star", JSON.stringify(a));
const b = byBlock("hl-b");
ok("one-line context is context", b?.headline === "Dying words" && b.context === "Roy chooses mercy." && JSON.stringify(b.points) === JSON.stringify(["Improvised on set", "Cut from the script"]) && b.source === "Rutger Hauer", JSON.stringify(b));
ok("your note stays yours", b?.note === "My favourite line.", JSON.stringify(b?.note));
ok("a picture under the quote is a picture", JSON.stringify(b?.pictures) === JSON.stringify(["Obsi/ObsiTube/Pictures/rain shot.jpg"]), JSON.stringify(b?.pictures));
const c = byBlock("hl-c");
ok("untimed layout: words and link", c?.text === "A line with no time" && !c.time && c.link === "obsitube://movie/x" && c.source === "The novel" && !c.note, JSON.stringify(c));
ok("a dash before the time", byBlock("hl-d")?.text === "Seen with a dash." && byBlock("hl-d")?.time === "2:00:01", JSON.stringify(byBlock("hl-d")));
ok("Windows line ends read the same", JSON.stringify(parseQuoteNote(LAYOUTS.replace(/\n/g, "\r\n")).quotes) === JSON.stringify(lq));

console.log(`\ncite: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
