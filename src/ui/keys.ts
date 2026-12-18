/**
 * The whole plugin from the keyboard.
 *
 * One listener covers the view and every Reel pop-up: arrows move to the
 * nearest control in that direction, Enter or Space uses it, Home and End jump
 * to the first and last, and "/" goes to the search box. Anything that already
 * handled the key (a star, a suggestion list, another plugin's Vim keys) wins,
 * because those call preventDefault first.
 */

const STOPS =
	"button, a[href], input:not([type='hidden']), select, textarea, summary, [tabindex]:not([tabindex='-1'])";
/** Controls the browser already presses on Enter and Space. */
const NATIVE = "button, a[href], input, select, textarea, summary";

type Dir = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

function stops(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(STOPS)).filter(
		(el) => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0 && !el.closest("[aria-hidden='true']") &&
			// Same rule as Sidebar Jump: marked parts are for the mouse, not for moving.
			!el.closest("[data-sidebar-jump-ignore]:not([data-sidebar-jump-ignore='reel'])")
	);
}

export function isTyping(el: HTMLElement): boolean {
	if (el.tagName === "TEXTAREA" || el.isContentEditable) return true;
	return el.tagName === "INPUT" && !["checkbox", "radio", "button", "range"].includes((el as HTMLInputElement).type);
}

/**
 * Whether the middle of a control is inside every sideways-scrolling box around
 * it. A row of posters that scrolls sideways keeps most posters out of sight;
 * up and down must never pick one of those, or the row jumps to its far end.
 */
function inSight(el: HTMLElement, b: DOMRect): boolean {
	const mid = b.left + b.width / 2;
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (p.scrollWidth <= p.clientWidth + 1) continue;
		const ox = getComputedStyle(p).overflowX;
		if (ox === "visible") continue;
		const r = p.getBoundingClientRect();
		if (mid < r.left || mid > r.right) return false;
	}
	return true;
}

/** The closest control in the direction pressed, favouring ones in line with this one. */
function nearest(from: HTMLElement, all: HTMLElement[], dir: Dir): HTMLElement | null {
	const a = from.getBoundingClientRect();
	const vertical = dir === "ArrowUp" || dir === "ArrowDown";
	const sign = dir === "ArrowDown" || dir === "ArrowRight" ? 1 : -1;
	const mid = (r: DOMRect) => (vertical ? r.left + r.width / 2 : r.top + r.height / 2);
	const found: { el: HTMLElement; b: DOMRect; along: number }[] = [];
	for (const el of all) {
		if (el === from || el.contains(from) || from.contains(el)) continue;
		const b = el.getBoundingClientRect();
		const along = sign * (vertical ? b.top + b.height / 2 - (a.top + a.height / 2) : b.left + b.width / 2 - (a.left + a.width / 2));
		if (along <= 2) continue;
		if (vertical && !inSight(el, b)) continue;
		// Left and right stay on the row.
		if (!vertical && (b.bottom <= a.top + 2 || b.top >= a.bottom - 2)) continue;
		found.push({ el, b, along });
	}
	if (!found.length) return null;
	// Up and down never cross between the page and the side list: h and l do that.
	if (vertical) {
		const inSide = !!from.closest(".reel-side");
		const same = found.filter((f) => !!f.el.closest(".reel-side") === inSide);
		if (!same.length) return null;
		found.length = 0;
		found.push(...same);
	}
	// In the page, the next row wins over the top bar, even when that row is
	// scrolled out of sight (the top bar then looks closer on screen). The top
	// bar is only reached from the first row.
	const body = from.closest(".reel-view-body");
	if (vertical && body) {
		const inBody = found.filter((f) => body.contains(f.el));
		if (inBody.length) {
			found.length = 0;
			found.push(...inBody);
		}
	}
	if (!vertical) {
		found.sort((x, y) => x.along - y.along);
		return found[0].el;
	}
	// Up and down: the next line first, then the item on it closest to this one.
	found.sort((x, y) => x.along - y.along);
	const line = found[0].b;
	const onLine = found.filter(({ b }) => b.top < line.bottom - 2 && b.bottom > line.top + 2);
	const here = mid(a);
	onLine.sort((x, y) => Math.abs(mid(x.b) - here) - Math.abs(mid(y.b) - here));
	return onLine[0].el;
}

function go(el: HTMLElement | null | undefined): void {
	if (!el) return;
	el.focus({ preventScroll: true });
	el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * Handle one key. `fallback` is the Reel screen the key is meant for when focus
 * is on the bare page, as it is just after a pop-up opens or a screen redraws.
 */
export function handleKey(e: KeyboardEvent, fallback: () => HTMLElement | null, asKey?: string, force = false): void {
	if ((e.defaultPrevented && !force) || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
	const target = e.target as HTMLElement;
	if (typeof target?.closest !== "function") return;
	const inside = target.closest<HTMLElement>(".reel-modal, .reel-view");
	// The bare page, or the pane around the screen (where a "focus this pane" command lands).
	const screen = inside ? null : fallback();
	const bare = !!screen && target.contains(screen);
	const root = inside ?? (bare ? screen : null);
	if (!root) return;

	const key = asKey ?? e.key;
	// On a title page they belong to that page's own tabs.
	if ((key === "H" || key === "L") && root.classList.contains("reel-view") && !root.querySelector(".reel-view-body.reel-detail") && (bare || !isTyping(target))) {
		e.preventDefault();
		root.dispatchEvent(new CustomEvent("reel-tab", { detail: key === "L" ? 1 : -1 }));
		return;
	}
	if ((key === "Enter" || key === " ") && !bare) {
		if (target.matches(NATIVE) || !target.matches("[tabindex], [role='button']")) return;
		e.preventDefault();
		target.click();
		return;
	}

	const arrow = key.startsWith("Arrow");
	if (!arrow && key !== "Home" && key !== "End" && key !== "/") return;
	if (!bare && isTyping(target)) {
		// Down from a one-line box goes to the results under it; everything else types.
		if (key !== "ArrowDown" || target.tagName !== "INPUT") return;
	}
	if (!bare && (target.tagName === "SELECT" || (target as HTMLInputElement).type === "range")) return;

	const all = stops(root);
	if (!all.length) return;
	if (key === "/") {
		const box = all.find((el) => el.tagName === "INPUT" && isTyping(el));
		// The box is put away until asked for: its toolbar button opens it.
		const button = box ? null : root.querySelector<HTMLElement>(".reel-tool-search .text-icon-button, .text-icon-button[aria-label='Search']");
		if (!box && !button) return;
		e.preventDefault();
		if (box) go(box);
		else button?.click();
		return;
	}
	e.preventDefault();
	if (key === "Home") return go(all[0]);
	if (key === "End") return go(all[all.length - 1]);
	if (bare || !root.contains(target) || target === root) {
		// Start with the content, not the toolbar above it.
		return go(all.find((el) => el.closest(".reel-view-body, .modal-content")) ?? all[0]);
	}
	const next = nearest(target, all, key as Dir);
	// At the end of a row, right and left carry on to the next and previous one.
	if (next) return go(next);
	if (key === "ArrowRight") go(all[all.indexOf(target) + 1]);
	if (key === "ArrowLeft") go(all[all.indexOf(target) - 1]);
}

/**
 * A redraw throws the focused element away, which drops a keyboard user back at
 * the top. Call before redrawing; call what it returns afterwards.
 */
export function keepFocus(root: HTMLElement): () => void {
	const active = root.ownerDocument.activeElement as HTMLElement | null;
	if (!active || active === root || !root.contains(active)) return () => {};
	const name = (el: HTMLElement): string => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "";
	const label = name(active);
	const cls = active.className;
	const index = stops(root).indexOf(active);
	return () => {
		if (active.isConnected) return;
		const all = stops(root);
		const same = all.filter((el) => name(el) === label && el.className === cls);
		const el = same[0] ?? all[Math.min(Math.max(index, 0), all.length - 1)];
		el?.focus({ preventScroll: true });
	};
}
