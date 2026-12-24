/**
 * Sidebar Jump's markup, in one place.
 *
 * Sidebar Jump (the owner's Vim-keys plugin) drives any view that carries a
 * few data attributes: a row is one stop for j and k, Enter clicks the row's
 * open target, { and } stop on group headings. Attributes only: no listeners,
 * nothing runs, nothing costs anything when Sidebar Jump is not installed.
 *
 * Every list in Reel used to write these by hand, and the hand-written ones had
 * already drifted (some rows had a label, most had no open target). The words
 * are built here, and the DOM part is two lines.
 *
 * The picker footer lives here too: every picker says its keys with the same
 * words as Obsidian's quick switcher.
 */

export interface JumpRow {
	/** The row's name for f and t, when its text starts with something else (a date, a badge). */
	label?: string;
	/** A click on the row opens it, so Enter clicks the row and not its first button. */
	open?: boolean;
	/** A heading row: { and } stop on it. */
	group?: boolean;
	/** The row the view itself marks as current. Sidebar Jump starts there. */
	current?: boolean;
}

export const JUMP_CURRENT = "data-sidebar-jump-current";

/** The attributes a row carries. Pure, so it is tested. */
export function jumpRowAttrs(o: JumpRow = {}): Record<string, string> {
	const a: Record<string, string> = { "data-sidebar-jump-row": "" };
	const label = o.label?.replace(/\s+/g, " ").trim();
	if (label) a["data-sidebar-jump-label"] = label;
	if (o.open) a["data-sidebar-jump-open"] = "";
	if (o.group) a["data-sidebar-jump-group"] = "";
	if (o.current) a[JUMP_CURRENT] = "";
	return a;
}

/** Mark an element as one Sidebar Jump row. */
export function markJumpRow<T extends HTMLElement>(el: T, o: JumpRow = {}): T {
	for (const [k, v] of Object.entries(jumpRowAttrs(o))) el.setAttr(k, v);
	return el;
}

/** Move the current mark inside `box` to `to` (or clear it). */
export function moveJumpCurrent(box: HTMLElement, to: HTMLElement | null): void {
	box.querySelectorAll(`[${JUMP_CURRENT}]`).forEach((el) => {
		if (el !== to) el.removeAttribute(JUMP_CURRENT);
	});
	to?.setAttr(JUMP_CURRENT, "");
}

export interface KeyHint {
	command: string;
	purpose: string;
}

/** A footer purpose in the quick switcher's shape: lowercase, starting with "to ". */
export function hintPurpose(words: string): string {
	let s = words.replace(/\s+/g, " ").trim();
	if (!s) return "";
	s = s.charAt(0).toLowerCase() + s.slice(1);
	return /^to /.test(s) ? s : `to ${s}`;
}

export interface PickerHintOptions {
	/** The key word for the platform's modifier: "ctrl" or "cmd". Only needed with newTab. */
	mod?: string;
	/** Ctrl+Enter opens the pick in a new tab. Only say so where it does. */
	newTab?: boolean;
	/** Other keys this picker answers, shown after Enter. */
	extra?: KeyHint[];
}

/**
 * One footer for every picker, the same words as Obsidian's quick switcher:
 * ↑↓ to navigate, ↵ to <verb>, any extras, ctrl ↵ to open in a new tab, esc to dismiss.
 */
export function pickerHints(verb: string, opts: PickerHintOptions = {}): KeyHint[] {
	const out: KeyHint[] = [
		{ command: "↑↓", purpose: "to navigate" },
		{ command: "↵", purpose: hintPurpose(verb) },
	];
	for (const h of opts.extra ?? []) out.push({ command: h.command, purpose: hintPurpose(h.purpose) });
	if (opts.newTab) out.push({ command: `${opts.mod ?? "ctrl"} ↵`, purpose: "to open in a new tab" });
	out.push({ command: "esc", purpose: "to dismiss" });
	return out;
}
