/**
 * Sidebar Jump's row attributes and the shared picker footer.
 */

import { hintPurpose, jumpRowAttrs, pickerHints } from "../src/util/jump";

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

/* ---- rows ---- */

eq(jumpRowAttrs(), { "data-sidebar-jump-row": "" }, "a bare row is only a row");
eq(
	jumpRowAttrs({ label: "  Heat\n 1995 ", open: true }),
	{ "data-sidebar-jump-row": "", "data-sidebar-jump-label": "Heat 1995", "data-sidebar-jump-open": "" },
	"label is tidied, open is marked"
);
eq(jumpRowAttrs({ label: "   " }), { "data-sidebar-jump-row": "" }, "a blank label is left off");
eq(
	jumpRowAttrs({ group: true, current: true }),
	{ "data-sidebar-jump-row": "", "data-sidebar-jump-group": "", "data-sidebar-jump-current": "" },
	"group and current"
);
eq(Object.keys(jumpRowAttrs({ open: false, group: false, current: false })), ["data-sidebar-jump-row"], "false flags add nothing");

/* ---- purposes ---- */

eq(hintPurpose("open"), "to open", "adds to");
eq(hintPurpose("Cite inline"), "to cite inline", "lowercases the first letter");
eq(hintPurpose("to dismiss"), "to dismiss", "keeps an existing to");
eq(hintPurpose("To add"), "to add", "lowercases an existing To");
eq(hintPurpose("  "), "", "blank stays blank");
eq(hintPurpose("today's picks"), "to today's picks", "a word starting with to is not the word to");

/* ---- footers ---- */

eq(
	pickerHints("open"),
	[
		{ command: "↑↓", purpose: "to navigate" },
		{ command: "↵", purpose: "to open" },
		{ command: "esc", purpose: "to dismiss" },
	],
	"the quick switcher's three"
);
eq(
	pickerHints("cite", { mod: "cmd", newTab: true, extra: [{ command: "shift ↵", purpose: "Cite inline" }] }).map((h) => `${h.command}|${h.purpose}`),
	["↑↓|to navigate", "↵|to cite", "shift ↵|to cite inline", "cmd ↵|to open in a new tab", "esc|to dismiss"],
	"extras after Enter, new tab before esc"
);
eq(pickerHints("pick", { newTab: true })[2], { command: "ctrl ↵", purpose: "to open in a new tab" }, "ctrl by default");
eq(pickerHints("pick", { mod: "cmd" }).length, 3, "mod alone adds no new-tab line");
for (const h of pickerHints("Log", { newTab: true, extra: [{ command: "x", purpose: "Add now" }] })) {
	eq(/^to [a-z]/.test(h.purpose), true, `purpose "${h.purpose}" is lowercase and starts with to`);
}

console.log(`jump: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
