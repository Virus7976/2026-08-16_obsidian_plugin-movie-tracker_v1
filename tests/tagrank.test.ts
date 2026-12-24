/**
 * The "Tags and lists" picker: one box that finds loosely and creates.
 */

import { exactTag, rankTags, tagScore } from "../src/util/tagRank";

let pass = 0;
let fail = 0;

function eq(actual: unknown, expected: unknown, label: string) {
	const a = JSON.stringify(actual);
	const b = JSON.stringify(expected);
	if (a === b) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}\n  expected ${b}\n  actual   ${a}`);
	}
}

const TAGS = [
	{ name: "Halloween 2026", count: 4 },
	{ name: "Date night", count: 9 },
	{ name: "With the kids", count: 2 },
	{ name: "Hall of fame", count: 1 },
	{ name: "Rewatch", count: 9 },
];
const names = (q: string) => rankTags(TAGS, q).map((t) => t.name);

/* ---- nothing typed: most used first ---- */

eq(names(""), ["Date night", "Rewatch", "Halloween 2026", "With the kids", "Hall of fame"], "empty query is most used first, ties by name");
eq(names("   "), names(""), "whitespace is no query");

/* ---- loose matching, like the quick switcher ---- */

eq(names("hwn"), ["Halloween 2026"], "letters in order find a tag without typing it out");
eq(names("HALL")[0], "Halloween 2026", "case does not matter, and the more used prefix match wins the tie");
eq(names("hall"), ["Halloween 2026", "Hall of fame"], "both prefix matches show");
eq(names("kids"), ["With the kids"], "a word inside the name matches");
eq(names("zzz"), [], "no match is an empty list, not everything");

/* ---- better matches first ---- */

eq((tagScore("rewatch", "rewatch") ?? 0) > (tagScore("rewatch", "rew") ?? 0), true, "exact beats prefix");
eq((tagScore("date night", "night") ?? 0) > (tagScore("knighted", "night") ?? 0), true, "a word start beats a substring");
eq((tagScore("knighted", "night") ?? 0) > (tagScore("n i g h t", "night") ?? 0), true, "a substring beats a scattered match");
eq((tagScore("nights", "nts") ?? 0) < (tagScore("ants", "nts") ?? 0), true, "a tight match beats a spread one");
eq(tagScore("abc", "abd"), null, "a missing letter is no match");
eq(names("night")[0], "Date night", "word starts rank");

/* ---- Enter names an existing tag or makes a new one ---- */

eq(exactTag(TAGS, "rewatch")?.name, "Rewatch", "typing a tag in other case picks the existing one, no duplicate");
eq(exactTag(TAGS, "  Date night "), TAGS[1], "surrounding spaces are ignored");
eq(exactTag(TAGS, "Date"), undefined, "a prefix is not an exact name");
eq(exactTag(TAGS, ""), undefined, "nothing typed names nothing");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
