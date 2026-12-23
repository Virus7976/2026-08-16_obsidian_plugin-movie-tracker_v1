/**
 * The layout assertions, run by the page itself.
 *
 * The first version was a snippet to paste into a console, one screen at a
 * time. That is exactly the kind of check that quietly stops being run — the
 * same failure mode as the "compact on mobile" rules that were inert for
 * three releases while reading as correct.
 *
 * Now `?audit=1` renders every screen in turn, checks each, and writes the
 * result into the page and the document title. Verifying is one navigation
 * and one glance instead of a dozen.
 *
 * Every check exists because the thing it checks actually broke:
 *
 *   overflow      `flex-wrap: nowrap` without `min-width: 0` made rows wider
 *                 than the pane and dragged the whole screen sideways
 *   gridTracks    a bare `1fr` sizes to min-content, so one long title
 *                 stretched its column and squeezed the rest
 *   chrome        the filter stack grew taller than a phone screen, so a
 *                 library of 32 titles looked empty
 *   phoneClass    the compact rules were keyed on a width query that never
 *                 matched on a real device
 *   targets       the README promises 44px and the chips are 34
 *   legibility    five text styles render below 12px
 */


/* ------------------------------------------------------------------ */
/* Colour                                                              */
/* ------------------------------------------------------------------ */

/** Relative luminance, per WCAG. */
function luminance(colour: string): number | null {
	const parts = colour.match(/[\d.]+/g);
	if (!parts || parts.length < 3) return null;
	// A fully transparent colour is not text anybody reads.
	if (parts.length > 3 && Number(parts[3]) === 0) return null;

	/*
	 * `color(srgb r g b)` states its channels 0–1; `rgb()` states them 0–255.
	 *
	 * Chrome computes `color-mix()` to the former, so the moment any rule in
	 * the stylesheet mixed a colour this function started reading light greys
	 * as near-black. It reported a perfectly legible #a5a5a5 label as 1.31:1
	 * and did it across 29 checks at once — a wall of failures with nothing
	 * wrong behind them.
	 *
	 * Worth being precise about which way that cuts. A checker that invents
	 * failures is more dangerous than one that misses them: it costs a real fix
	 * being reverted as a regression, which is exactly what happened here
	 * before the cause was found. Anything claiming to measure the interface
	 * has to understand what the browser actually computes, and `color()` is
	 * now what browsers compute for a large and growing class of declaration.
	 */
	const scale = colour.startsWith("color(") ? 1 : 255;
	const [r, g, b] = parts.slice(0, 3).map((v) => {
		const c = Number(v) / scale;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The same channels `luminance` reads, before it linearises them.
 *
 * Split out because compositing has to happen in the space the browser
 * composites in, which is plain sRGB — not the linear values luminance works
 * with. Blending the linearised numbers would give a different grey from the
 * one on the screen.
 */
function channels(colour: string): [number, number, number] | null {
	const parts = colour.match(/[\d.]+/g);
	if (!parts || parts.length < 3) return null;
	const scale = colour.startsWith("color(") ? 1 / 255 : 1;
	const [r, g, b] = parts.slice(0, 3).map((v) => Number(v) / scale);
	return [r, g, b];
}

/**
 * The colour the text is actually painted, once the opacity above it applies.
 *
 * This was the audit's blind spot, and it was a structural one rather than a
 * missing case. Contrast was measured from the computed `color`, which is what
 * the rule asked for and not what the screen shows: a completed step in a
 * walkthrough computes to rgb(34, 34, 34) and renders at rgb(133, 133, 133),
 * because its container carries `opacity: 0.55`. The check read the first
 * number, called it 15.9:1, and passed — on text that measures 3.69:1 in front
 * of a person.
 *
 * `opacity` was already in this file, consulted once, as a visibility test for
 * whether an element is drawn at all. Nothing asked what it did to an element
 * that *is* drawn. So every dimmed thing in the app — and dimming is how this
 * interface says "settled", "disabled", "secondary" — has been exempt from the
 * contrast check for as long as the check has existed.
 *
 * Opacity compounds through ancestors, so the whole chain is walked. The
 * result is composited against the same backdrop the ratio is measured
 * against, which is exact whenever the dimmed group sits on a background close
 * to what is behind it — the ordinary case, and the case here, since a
 * dimmed panel over a contrasting one would be a different bug wearing this
 * one's clothes.
 */
function paintedColour(el: HTMLElement, backdrop: string): string {
	let alpha = 1;
	for (let p: HTMLElement | null = el; p; p = p.parentElement) {
		const o = Number(getComputedStyle(p).opacity);
		if (Number.isFinite(o)) alpha *= o;
	}
	const fg = getComputedStyle(el).color;
	if (alpha > 0.995) return fg;

	const a = channels(fg);
	const b = channels(backdrop);
	if (!a || !b) return fg;
	const mix = a.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)));
	return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

export function contrastRatio(fg: string, bg: string): number | null {
	const a = luminance(fg);
	const b = luminance(bg);
	if (a == null || b == null) return null;
	const [hi, lo] = a > b ? [a, b] : [b, a];
	return (hi + 0.05) / (lo + 0.05);
}

/**
 * The nearest ancestor that actually paints a background.
 *
 * Reading `background-color` off the element itself gives `transparent` for
 * almost everything, and comparing text to transparent produces a confident
 * wrong answer rather than no answer.
 */
function backdropOf(el: HTMLElement): string {
	for (let p: HTMLElement | null = el; p; p = p.parentElement) {
		const bg = getComputedStyle(p).backgroundColor;
		const parts = bg.match(/[\d.]+/g);
		if (parts && (parts.length < 4 || Number(parts[3]) > 0.5)) return bg;
	}
	return getComputedStyle(document.body).backgroundColor;
}

export interface Check {
	name: string;
	ok: boolean;
	detail: string;
}

/** Containers that are *meant* to have children past their edge. */
/** Everything a finger is meant to be able to reach. */
const TAPPABLE = 'button, input, select, textarea, a, [role="button"], [contenteditable="true"], .clickable-icon';

/**
 * Is this element actually presented to the user?
 *
 * `visibility: hidden` takes an element out of hit-testing, focus and the
 * accessibility tree — it is not a target, and counting it as one produced two
 * false failures the moment the search row learned to collapse. Size and
 * position are the wrong questions to ask about something nobody can touch.
 */
function shown(el: HTMLElement): boolean {
	const cs = getComputedStyle(el);
	if (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0") return false;
	/*
	 * Inside a collapsed `<details>` counts as not shown.
	 *
	 * Chrome renders closed details with `content-visibility: hidden` rather
	 * than `display: none`, so the children keep reporting rects — stale ones,
	 * all stacked at the container's position. The moment the stats charts
	 * became collapsible that produced a page of phantom overlaps between rows
	 * nobody could see, which is the same mistake as counting a
	 * `visibility: hidden` control as a target: measuring something the user
	 * cannot reach and reporting it as a defect.
	 */
	return !el.closest("details:not([open])");
}

/**
 * Can the user scroll this element out from under whatever is covering it?
 *
 * An ancestor that scrolls vertically and has somewhere left to go means yes.
 * Anything in fixed chrome — a search bar, a tab row — means no, and that is
 * the case worth failing a build over.
 */
function scrollableOut(el: HTMLElement, stopAt: HTMLElement): boolean {
	for (let p: HTMLElement | null = el.parentElement; p; p = p.parentElement) {
		const cs = getComputedStyle(p);
		if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && p.scrollHeight > p.clientHeight + 1) return true;
		if (p === stopAt) break;
	}
	return false;
}

const SCROLLERS = [
	"reel-chips",
	"reel-suggest",
	"reel-sortbar",
	"reel-caststrip",
	"reel-drow-strip",
	"reel-chart-strip",
	"reel-otd-strip",
	"reel-recipe-seeds",
	"reel-skel-strip",
	"reel-related-strip",
	"reel-preview-links",
];

export function auditScreen(view: HTMLElement, opts: { phone: boolean; keyboard?: boolean; scale?: boolean }): Check[] {
	/*
	 * Width is measured from the *pane*, not the window.
	 *
	 * This used to read `window.innerWidth`, which is the same mistake the
	 * stylesheet was making and the reason the audit could not catch it: with
	 * Reel docked in a 375px sidebar of a 1280px window, a three-column grid
	 * spilled 300px out of the pane and every overflow check still passed,
	 * because nothing had escaped the *window*.
	 *
	 * The pane is the space the layout actually has. Nothing may leave it.
	 */
	const paneRight = view.getBoundingClientRect().right;
	const vw = Math.min(window.innerWidth, Math.round(paneRight) || window.innerWidth);
	const vh = window.innerHeight;
	const out: Check[] = [];
	const check = (name: string, ok: boolean, detail = "") => out.push({ name, ok, detail });

	// A screen that threw must fail, not pass quietly.
	//
	// The Discover screen had been throwing in the harness for several rounds
	// and the audit reported it green every time — an error message in a <pre>
	// has no overflow, no small targets and no low contrast, so every check
	// passed on a screen that had rendered nothing at all.
	const crashed = view.querySelector("pre");
	check("rendered", !crashed, crashed ? (crashed.textContent ?? "").slice(0, 90) : "");

	check("phoneClass", view.classList.contains("is-phone") === opts.phone, "compact layout keys off this");

	// Only an element escaping the viewport with no scrolling ancestor is a
	// bug; a scroll container's children are supposed to.
	const escaped = [...view.querySelectorAll("*")].filter((el) => {
		if (el.getBoundingClientRect().right <= vw + 1) return false;
		for (let p: HTMLElement | null = el as HTMLElement; p; p = p.parentElement) {
			if (getComputedStyle(p).overflowX !== "visible") return false;
			if ([...p.classList].some((c) => SCROLLERS.includes(c))) return false;
		}
		return true;
	});
	check(
		"noOverflow",
		escaped.length === 0,
		escaped.slice(0, 3).map((e) => (e as HTMLElement).className.split(" ")[0]).join(", ")
	);

	// The pane's own scroll width, for the same reason: with Reel docked, the
	// document is legitimately as wide as the window and says nothing about
	// whether the view fits the space it was given.
	//
	// A bare "427 vs 375" says something is wrong and nothing about what, so
	// the widest offenders are named. Anything inside a scroller is skipped:
	// a strip is *supposed* to be wider than its frame.
	const wide = [...view.querySelectorAll<HTMLElement>("*")]
		.filter((el) => {
			if (el.getBoundingClientRect().right <= paneRight + 1) return false;
			for (let p = el.parentElement; p && p !== view; p = p.parentElement) {
				if (getComputedStyle(p).overflowX !== "visible") return false;
				if ([...p.classList].some((c) => SCROLLERS.includes(c))) return false;
			}
			return true;
		})
		.map((el) => `${el.className.split(" ")[0] || el.tagName} +${Math.round(el.getBoundingClientRect().right - paneRight)}px`);
	/*
	 * The body must not scroll sideways.
	 *
	 * `paneNotWider` cannot see this on its own: `.reel-view-body` is a scroll
	 * container, so content too wide for it scrolls inside rather than bursting
	 * the pane, and the view's own `scrollWidth` never changes. The screen still
	 * slides under the thumb, which is what "everything is shifted sideways"
	 * looks like from the outside.
	 *
	 * Strips scroll horizontally on purpose. The body never should.
	 */
	/*
	 * The body must scroll, not overflow its frame.
	 *
	 * A flex item defaults to `min-height: auto` — "never shrink below my
	 * content" — so `flex: 1` and `overflow-y: auto` together still let the body
	 * grow to full content height. `.reel-view` clips at `overflow: hidden`, and
	 * everything past the fold becomes unreachable rather than scrollable: the
	 * scroller never engages, because nothing ever constrained it.
	 *
	 * Invisible on a tall screen and total on a short one, which is why it
	 * surfaced only with a keyboard open — and why four screenshots of "a blank
	 * page" were the same bug on different tabs.
	 *
	 * The horizontal twin of this was fixed weeks ago with `min-width: 0` on a
	 * dozen containers. The vertical axis was never checked.
	 */
	const clipped = [...view.querySelectorAll<HTMLElement>(".reel-view-body")]
		.filter((b) => b.getBoundingClientRect().bottom > view.getBoundingClientRect().bottom + 2)
		.map((b) => `${Math.round(b.getBoundingClientRect().height)} in a ${Math.round(view.getBoundingClientRect().height)} view`);
	check("bodyScrollsNotClips", clipped.length === 0, clipped.join(", "));

	const bodies = [...view.querySelectorAll<HTMLElement>(".reel-view-body")];
	const sliding = bodies
		.filter((b) => b.scrollWidth > b.clientWidth + 1)
		.map((b) => `${b.scrollWidth} vs ${b.clientWidth}`);
	check("bodyNoSideScroll", sliding.length === 0, sliding.join(", "));

	check(
		"paneNotWider",
		view.scrollWidth <= view.clientWidth + 1,
		`${view.scrollWidth} vs ${view.clientWidth}${wide.length ? ` — ${[...new Set(wide)].slice(0, 4).join(", ")}` : ""}`
	);

	// Unequal fr tracks mean content is sizing a column that should share.
	const uneven = [...view.querySelectorAll<HTMLElement>(".reel-grid, .reel-recipe-results, .reel-recipe-seeds")].filter((g) => {
		const w = getComputedStyle(g).gridTemplateColumns.split(" ").map(parseFloat).filter(Number.isFinite);
		return w.length > 1 && Math.max(...w) - Math.min(...w) > 2;
	});
	check("gridTracksEqual", uneven.length === 0, uneven.map((g) => getComputedStyle(g).gridTemplateColumns).join(" | "));

	// How much of the screen is chrome before the first piece of content.
	/*
	 * Discover's cards were not in this list, so the one screen with the most
	 * chrome above its content was the one screen this check could not see.
	 * "How much of the screen is spent on controls before the first title" is
	 * exactly the question it exists to ask, and Discover asks the most of it.
	 */
	const first = view.querySelector(
		".reel-cell, .reel-row, .reel-upnext-row, .reel-chart, .reel-tile, .reel-hero, .reel-recipe-seed, .reel-dcard, .reel-drow-card"
	);
	/*
	 * Not while the keyboard is up.
	 *
	 * This is a question about a screen at rest — how much of it is spent on
	 * navigation before the first poster. With 380px of the screen taken by a
	 * keyboard the fraction is arithmetic rather than a judgement, and the
	 * three failures it produced there were all "the screen is short", which
	 * is the premise of that pass and not a finding.
	 */
	/*
	 * Not while the text is turned up either, for the reason above.
	 *
	 * The fraction is a judgement about layout only while the numerator and
	 * the denominator move together. Chrome is made of text and the screen is
	 * not, so enlarging the text raises this ratio for every app ever written,
	 * and holding a viewport fraction constant across text sizes asks for
	 * something no layout can give.
	 *
	 * Worth stating what was actually measured before exempting it, since
	 * widening a check to make it pass is the way checks stop meaning
	 * anything. At 135% the header grew about 15px — a third more text bought
	 * four percent more chrome. It is growing far slower than its contents,
	 * which is the thing this check exists to notice, and it still trips
	 * purely on the denominator standing still.
	 */
	if (first && !opts.keyboard && !opts.scale) {
		const top = first.getBoundingClientRect().top;
		check("chromeUnderHalf", top < vh * 0.45, `${Math.round(top)}px, ${Math.round((top / vh) * 100)}%`);
	}

	// The stylesheet's own promise. Stars are excluded: the widget is one
	// 44px control split into halves, so its parts are legitimately smaller.
	/*
	 * The *tap* area, not the painted box.
	 *
	 * This used to read `getBoundingClientRect().height`, which conflates two
	 * different things: how big a control looks and how big it is to a finger.
	 * Enforcing 44px on the box turned every filter chip into a lozenge and ate
	 * a third of a phone screen — an accessibility minimum had quietly become a
	 * visual style.
	 *
	 * A chip can be 32px tall and still take a 44px hit, via an overlay that
	 * extends past it. `elementFromPoint` at the edges of the band is what a
	 * finger would actually find there, so it measures the thing that matters.
	 */
	/*
	 * A finger's minimum, asked of fingers.
	 *
	 * 44px is the *touch* figure — Apple's HIG, and WCAG 2.5.5 at AAA. The
	 * pointer figure is WCAG 2.5.8's 24px at AA, because a mouse lands where it
	 * is pointed and a thumb does not. This check asked 44 of every run,
	 * including the ones with no thumb anywhere near them, which is the failure
	 * the note above already names: an accessibility minimum quietly becoming a
	 * visual style. On the desktop it was doing exactly that — holding every
	 * chip, tab and button at thumb size in a pane driven by a cursor, which is
	 * the difference between a tool and a phone app stretched wide.
	 *
	 * So: 44 where the run models touch, 28 where it does not. 28 rather than
	 * the bare 24 leaves room to be wrong and still clear AA.
	 *
	 * Keyed on `opts.phone`, the device, never on the width. A phone held in
	 * landscape is over 700px wide and still has no cursor, so a width test
	 * would hand a thumb the cursor's minimum — which is the one direction this
	 * must never fail in.
	 */
	const minTarget = opts.phone ? 44 : 28;

	const reachesMin = (el: HTMLElement): boolean => {
		const r = el.getBoundingClientRect();
		const cx = r.left + r.width / 2;
		const reach = minTarget / 2 - 1;
		const top = r.top + r.height / 2 - reach;
		const bottom = r.top + r.height / 2 + reach;
		const hits = (y: number): boolean => {
			if (y < 0 || y > window.innerHeight || cx < 0 || cx > window.innerWidth) return false;
			const hit = document.elementFromPoint(cx, y);
			return !!hit && (hit === el || el.contains(hit));
		};
		return hits(top) && hits(bottom);
	};

	const small = [...view.querySelectorAll<HTMLElement>('button, [role="button"], select')].filter((el) => {
		const h = el.getBoundingClientRect().height;
		/*
		 * The heatmap is one control with 365 parts, like the star widget above.
		 *
		 * A year at a glance is 53 columns of 7. At 44px that is a 2,300px-wide
		 * chart, which is not a year and not at a glance — the size *is* the
		 * feature, and every implementation of this chart anywhere uses roughly
		 * an 11px cell. Tapping a day is a shortcut to that day's titles, and
		 * the same titles are reachable from the sections below, so nothing is
		 * only available through an 11px target.
		 *
		 * The report was also partly an artefact: the strip scrolls sideways, so
		 * cells scrolled out of view measured at x = -312 and failed on being
		 * off-screen rather than on being small. That is a scrolling question,
		 * which this check explicitly does not ask.
		 */
		if (h <= 0 || !shown(el) || el.closest(".reel-stars") || el.closest(".reel-episode-stars")) return false;
		if (el.closest(".reel-heatmap-grid")) return false;
		if (h >= minTarget) return false;
		return !reachesMin(el);
	});
	/*
	 * The height *and* where the thing is.
	 *
	 * "reel-search-clear 26px" was the entire failure message for three rounds
	 * of fixing, while the element measured 44px everywhere I could reach it by
	 * hand. A height with no position cannot distinguish "this control is too
	 * small" from "you are looking at a different control than I am" — and it
	 * was the second one.
	 */
	const worst = new Map<string, string>();
	for (const el of small) {
		const k = el.className.split(" ")[0] || el.tagName;
		const r = el.getBoundingClientRect();
		if (worst.has(k)) continue;
		/*
		 * The used height alongside the painted one, because they disagree when
		 * something is mid-transform and that disagreement is the answer.
		 *
		 * A rect is a *transformed* rect. This screen reported a 44px button as
		 * 26px because the audit measures synchronously, at frame zero of an
		 * entry animation whose first keyframe is `scaleY(0.6)`. Printing both
		 * numbers turns "this control is too small" into "this control is
		 * animating", which is a different bug with a different fix.
		 */
		const used = getComputedStyle(el).height;
		const drawn = `${Math.round(r.height)}px`;
		worst.set(
			k,
			`${drawn}${used !== drawn ? ` (laid out ${used} — mid-transform?)` : ""}` +
				` at ${Math.round(r.left)},${Math.round(r.top)} in .${el.parentElement?.className.split(" ")[0] ?? "?"}`,
		);
	}
	// Named for what it asks rather than for one of its two answers: the report
	// has to say which minimum applied, or a desktop pass reads like a phone one.
	check(
		`targetSize${minTarget}`,
		small.length === 0,
		[...worst].map(([k, d]) => `${k} ${d}`).join(", ")
	);

	/*
	 * The other end of the same question: is anything still thumb-sized?
	 *
	 * `targetSize` only ever asks whether a control is too small, so for the
	 * whole life of this file a desktop pass could be green with every control
	 * on the screen at 44px. It was. Sizing the chips, the tabs and the row
	 * actions by hand and then measuring all twenty-four screens found 44px
	 * still sitting on twelve of them — the text field, every `.reel-btn`, the
	 * facet tabs, the like button, the carousel arrows, and the entire settings
	 * tab. Each was a rule written for a fingertip and applied unconditionally,
	 * and not one of them could fail a check.
	 *
	 * Two scales are allowed and both are deliberate: 30 for a control, 34 for
	 * a navigation tab. The ceiling is the larger of the two.
	 *
	 * Only where the desktop layout actually applies. Reel docked in a 375px
	 * sidebar does not get `is-w700`, so its controls are correctly still at 44
	 * and asking this of them would report a fault that is a decision.
	 */
	const POINTER_CEILING = 34;
	/*
	 * Things that are taller because of what they contain, not because of a
	 * thumb. A settings section header, a chart's fold header, a crew member's
	 * name, and the model chip that wraps a full slug onto two lines are all
	 * sized by their content; a settings row and a poster card are not controls
	 * at all. Each is listed rather than inferred from height, because "tall
	 * enough to be exempt" is the rule that would have exempted every fault
	 * above.
	 */
	const BY_CONTENT = [
		".reel-section-head",
		".reel-fold-toggle",
		".reel-credit-name",
		".reel-model-field",
		".reel-setup-row",
		".reel-dcard-btn",
		// A film's row on the Quotes screen: as tall as its poster thumbnail.
		".reel-quotes-film-head",
	];
	if (!opts.phone && view.classList.contains("is-w700")) {
		const oversize = [...view.querySelectorAll<HTMLElement>("button, select, input, [role=\"button\"]")].filter(
			(el) => {
				const h = el.getBoundingClientRect().height;
				if (h <= POINTER_CEILING || !shown(el)) return false;
				// A tall box here is a panel or a card, not a control that
				// missed the memo.
				if (h >= 60) return false;
				if (el.closest(".reel-stars") || el.closest(".reel-episode-stars")) return false;
				if (el.closest(".reel-heatmap-grid")) return false;
				return !BY_CONTENT.some((sel) => el.matches(sel) || el.closest(sel));
			},
		);
		const seen = new Map<string, string>();
		for (const el of oversize) {
			const k = el.className.split(" ")[0] || el.tagName;
			if (seen.has(k)) continue;
			seen.set(k, `${Math.round(el.getBoundingClientRect().height)}px`);
		}
		check(
			`pointerScale${POINTER_CEILING}`,
			oversize.length === 0,
			[...seen].map(([k, d]) => `${k} ${d}`).join(", "),
		);
	}

	/*
	 * Can you see the box you are typing into?
	 *
	 * Four bugs of this exact shape have shipped — the passphrase prompt twice,
	 * the review box, the search field — and every one was reported as "it's
	 * not there" rather than as a layout fault, because a field behind the
	 * keyboard is not visibly wrong, it is visibly absent. Being unable to type
	 * a passphrase means being unable to unlock the API keys, which means the
	 * plugin does not work at all.
	 *
	 * Only inside a modal, and only the first field and the primary action. A
	 * long form scrolling below the fold is ordinary; a sheet is pinned to the
	 * bottom of the screen and cannot be scrolled out from under anything, so
	 * whatever it opens with has to be on screen when it opens.
	 */
	if (opts.keyboard) {
		/*
		 * "Whatever it opens with" was implemented as "the first field in the
		 * DOM", and those are the same thing only for a sheet short enough not
		 * to scroll — which every sheet in Reel was, until the setup guides
		 * started carrying the fields their steps had always pointed at.
		 *
		 * A guide is a document: five numbered steps, then the box you paste
		 * into. Its field is 1,400px down by design, because you read the
		 * instructions before you have anything to paste, and no arrangement
		 * puts both on a 432px screen. Demanding it be visible at rest would
		 * force the field above the instructions explaining how to get it.
		 *
		 * So the rule now applies to the sheet's opening screenful, which is
		 * what the paragraph above always said. The four bugs this caught were
		 * all short sheets whose single field was pushed under the keyboard;
		 * those sheets do not scroll, so they are still checked exactly as
		 * before.
		 */
		const opensWith = (el: HTMLElement, modal: HTMLElement): boolean => {
			let box: HTMLElement | null = el.parentElement;
			while (box && box !== modal.parentElement && box.scrollHeight <= box.clientHeight + 1) {
				box = box.parentElement;
			}
			// Nothing scrolls: the sheet shows all it has, so all of it counts.
			if (!box || box.scrollHeight <= box.clientHeight + 1) return true;
			const offset = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
			return offset < box.clientHeight;
		};

		const unreachable: string[] = [];
		const stranded: string[] = [];
		for (const modal of Array.from(view.querySelectorAll<HTMLElement>(".reel-modal"))) {
			const field = modal.querySelector<HTMLElement>("input, textarea");
			const action = modal.querySelector<HTMLElement>(".mod-cta");
			let scrolled = false;
			for (const el of [field, action]) {
				if (!el || !shown(el)) continue;
				const r = el.getBoundingClientRect();
				if (r.height < 2) continue;
				// Fully on screen, not merely overlapping it. Half a button is
				// not a button you can be sure you pressed.
				if (r.top >= 0 && r.bottom <= window.innerHeight) continue;
				if (!opensWith(el, modal)) {
					scrolled = true;
					continue;
				}
				unreachable.push(
					`${el.className.split(" ")[0] || el.tagName} at y ${Math.round(r.top)}..${Math.round(r.bottom)} of ${window.innerHeight}`
				);
			}

			/*
			 * Excusing the document sheet costs a guarantee, so it is replaced
			 * rather than dropped: if the thing you act with is below the fold,
			 * *something* you can act with has to be on screen anyway. That is
			 * what the guides' sticky footer is for, and it is now checked
			 * rather than assumed.
			 */
			if (!scrolled) continue;
			const reachable = Array.from(modal.querySelectorAll<HTMLElement>(".mod-cta")).some((b) => {
				const r = b.getBoundingClientRect();
				return shown(b) && r.height >= 2 && r.top >= 0 && r.bottom <= window.innerHeight;
			});
			if (!reachable) stranded.push(modal.className.split(" ")[1] || modal.className.split(" ")[0] || "modal");
		}
		check("typingVisible", unreachable.length === 0, unreachable.slice(0, 3).join(", "));
		check("scrollingSheetHasAction", stranded.length === 0, stranded.slice(0, 3).join(", "));
	}

	/*
	 * Did the screen actually draw, or is it apologising?
	 *
	 * Two screens have now been audited green for weeks while showing an error
	 * message. The detail screen ended with "this.plugin.tmdb.getFilm is not a
	 * function" where the cast strip, the credit rows and eight tabs should
	 * have been, and every check passed — because one line of caught error text
	 * has no overflow, no contrast fault, no undersized target and no collision.
	 *
	 * The failure mode is the point: every other check in this file asks
	 * whether what is on screen is laid out correctly, and none asks whether
	 * the right thing is on screen at all. A stub that throws does not leave a
	 * gap for a check to notice, it substitutes something small and tidy.
	 *
	 * Cheap to state, and it generalises past the rig — `.reel-error` is what
	 * the app itself renders when a fetch fails, so a screen that starts
	 * erroring in the real code fails here too.
	 */
	const broken: string[] = [];
	/*
	 * Matched by shape, not by a list of names — and the list is why.
	 *
	 * This check was written after two screens audited green for weeks while
	 * showing an error message. It then did the same thing itself: the Ask
	 * result screen rendered nothing but "saveSettings is not a function",
	 * fifteen new checks passed, and this line looked straight through it,
	 * because the class is `reel-ask-error` and the list said `reel-error`.
	 *
	 * There are four such classes in the app today and the list knew two. A
	 * list of names decays every time somebody adds a screen, silently, in the
	 * one check whose entire job is to notice silence.
	 */
	for (const el of Array.from(view.querySelectorAll<HTMLElement>('[class*="error"], pre'))) {
		if (!shown(el)) continue;
		const text = (el.textContent ?? "").trim();
		if (!text) continue;
		broken.push(text.slice(0, 80));
	}
	check("screenRendered", broken.length === 0, broken.slice(0, 2).join(" | "));

	/*
	 * Is anything drawn on top of a control?
	 *
	 * The search field was visible, correctly sized, high-contrast and
	 * completely untappable for several releases, because Obsidian's own header
	 * was painted over it. All 176 checks passed it: every one of them asks
	 * about size, position or colour, and none asked the only question a finger
	 * asks — "what is actually at this point?".
	 *
	 * `elementFromPoint` asks exactly that. A hit that is neither the control
	 * nor inside it means the tap lands somewhere else.
	 */
	const blocked: string[] = [];
	for (const el of Array.from(view.querySelectorAll<HTMLElement>(TAPPABLE))) {
		const r = el.getBoundingClientRect();
		if (r.width < 2 || r.height < 2 || !shown(el)) continue;
		const cx = r.left + r.width / 2;
		const cy = r.top + r.height / 2;
		// Off-screen is a scrolling question, not a stacking one.
		if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue;
		const hit = document.elementFromPoint(cx, cy);
		if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
		/*
		 * Reject an answer that cannot be true.
		 *
		 * `elementFromPoint` occasionally returns an element whose own rect does
		 * not contain the point asked about — animating transforms and
		 * fixed-position sheets both produce it. The log sheet reported a heart
		 * at (334, 449) as covered by a chip spanning x 166–258, y 237–281,
		 * which is nowhere near it.
		 *
		 * A check that reports a collision between two things two hundred pixels
		 * apart is not describing the screen, and this is the second time such a
		 * report has nearly had me change working code. If the geometry
		 * disagrees with the hit test, the geometry wins.
		 */
		const hr = hit.getBoundingClientRect();
		if (cx < hr.left - 1 || cx > hr.right + 1 || cy < hr.top - 1 || cy > hr.bottom + 1) continue;
		/*
		 * Content passing beneath a floating bar is not a bug — it is how a
		 * phone works, and the body carries enough bottom padding to scroll the
		 * last row clear. What is a bug is a control that can never be reached,
		 * because nothing it sits in can move it out from under the chrome.
		 *
		 * Flagging both would mean flagging every list on every screen, and a
		 * check that fires constantly is one that gets ignored — which is how
		 * the search field stayed buried for several releases in the first
		 * place.
		 */
		if (scrollableOut(el, view)) continue;
		blocked.push(`${el.className.split(" ")[0] || el.tagName} under ${hit.className.split(" ")[0] || hit.tagName}`);
	}
	check("controlsNotCovered", blocked.length === 0, [...new Set(blocked)].slice(0, 4).join(", "));

	// Anything that shows a hand cursor must take keyboard focus, or hold something that does.
	const FOCUSABLE = "button, a[href], input, select, textarea, summary, label, [tabindex]:not([tabindex='-1'])";
	const mouseOnly = new Set<string>();
	for (const el of view.querySelectorAll<HTMLElement>("*")) {
		if (getComputedStyle(el).cursor !== "pointer" || !el.getClientRects().length) continue;
		if (el.closest(FOCUSABLE) || el.querySelector(FOCUSABLE)) continue;
		if (el.parentElement && getComputedStyle(el.parentElement).cursor === "pointer") continue;
		mouseOnly.add(el.className.toString().split(" ")[0] || el.tagName);
	}
	check("keyboardReachable", mouseOnly.size === 0, [...mouseOnly].slice(0, 6).join(", "));

	// Text below 12px on a phone.
	const tiny = new Set<string>();
	for (const el of view.querySelectorAll<HTMLElement>("*")) {
		if (el.childElementCount || !el.textContent?.trim()) continue;
		// Star glyphs are icons that happen to be characters. Sizing them to
		// 12px would change the widget's proportions for no reading benefit —
		// nothing is read from them, since the rating is announced by the
		// aria-label on the control itself.
		if (el.closest(".reel-stars") || el.closest(".reel-tab-icon")) continue;
		const fs = parseFloat(getComputedStyle(el).fontSize);
		if (fs < 12) tiny.add(`${el.className.split(" ")[0] || el.tagName} ${fs}px`);
	}
	check("textAtLeast12px", tiny.size === 0, [...tiny].slice(0, 4).join(", "));

	// Contrast, which is how the score denominator shipped at 2.85:1 while
	// passing every other check. WCAG AA is 4.5:1 for normal text and 3:1 for
	// large text, and "large" is 18.66px bold or 24px plain.
	const lowContrast: string[] = [];
	/*
	 * Name it by the nearest thing a person can search for.
	 *
	 * A failure reported as "SPAN 4.26:1" says a span somewhere on a screen of
	 * six hundred elements is too faint, which is barely more use than saying
	 * nothing. Most leaf text in this app is an unclassed span inside a classed
	 * parent — the parent is where the colour is set and where the fix goes, so
	 * the parent is what the message should say.
	 */
	const nameOf = (el: HTMLElement): string => {
		const own = el.className.split(" ")[0];
		if (own) return own;
		const parent = el.parentElement?.closest<HTMLElement>('[class*="reel-"]');
		const owner = parent?.className.split(" ")[0];
		return owner ? `${el.tagName} in ${owner}` : el.tagName;
	};
	// Resolved once: reading a custom property per element is the slowest
	// thing in this function and the answer never changes.
	const probe = document.createElement("div");
	probe.style.background = "var(--interactive-accent)";
	document.body.appendChild(probe);
	const accentColour = getComputedStyle(probe).backgroundColor;
	probe.remove();
	for (const el of view.querySelectorAll<HTMLElement>("*")) {
		if (el.childElementCount || !el.textContent?.trim()) continue;
		if (el.closest(".reel-stars")) continue;
		const cs = getComputedStyle(el);

		// Text on the theme's accent is the theme's contract, not Reel's
		// choice. Obsidian's default accent gives white text about 4.2:1, and
		// the only way for a plugin to "fix" that is to hard-code a colour —
		// which is the one thing this stylesheet never does, because it is
		// what makes it work with every theme. Flagging it would train me to
		// ignore the check.
		const bgHere = backdropOf(el);
		if (bgHere === accentColour) continue;

		// A glyph used as an icon is held to the 3:1 non-text standard, which
		// is what the spec actually asks of it. The heart is a heart whether
		// or not you can read it as a character.
		/*
		 * The magnifier joins the hearts. It is a glyph standing in for an
		 * icon, next to a field that is labelled in words and announced to a
		 * screen reader by that label — nobody reads the character itself, and
		 * 1.4.11 asks 3:1 of a graphic, which it clears on every palette.
		 *
		 * Held to a standard rather than exempted. The alternative on the table
		 * was to un-dim it, and that would have been the tail wagging the dog:
		 * changing how a decoration looks because a checker was applying the
		 * wrong rule to it.
		 */
		if (el.closest(".reel-heart, .reel-cell-heart, .reel-reaction-icon, .reel-search-icon")) {
			const iconRatio = contrastRatio(paintedColour(el, bgHere), bgHere);
			if (iconRatio != null && iconRatio < 3) {
				lowContrast.push(`${nameOf(el)} ${iconRatio.toFixed(2)}:1 (icon)`);
			}
			continue;
		}
		/*
		 * An inactive control is exempt, and the spec says so: 1.4.3 excludes
		 * text that is part of a component in a disabled state.
		 *
		 * This only started to matter once opacity was composited in, because
		 * dimming is how a disabled control is drawn — so the exemption and
		 * the new measurement arrived together, and without it the first thing
		 * the improved check did was report a greyed-out Back button as a
		 * fault. That is the failure mode this file already names about the
		 * accent colour: a checker that flags what is not wrong teaches you to
		 * skim its output.
		 *
		 * `.is-disabled` alongside the real attributes because that is how
		 * this app draws it. A `disabled` property makes a button unfocusable,
		 * which is not always wanted, so several controls carry the state as a
		 * class instead and the DOM property reads false on them.
		 */
		if (el.closest('[disabled], [aria-disabled="true"], .is-disabled')) continue;
		if (cs.visibility === "hidden" || cs.display === "none") continue;
		const size = parseFloat(cs.fontSize);
		const bold = Number(cs.fontWeight) >= 700;
		const large = size >= 24 || (bold && size >= 18.66);
		const ratio = contrastRatio(paintedColour(el, bgHere), bgHere);
		if (ratio != null && ratio < (large ? 3 : 4.5)) {
			lowContrast.push(`${nameOf(el)} ${ratio.toFixed(2)}:1`);
		}
	}
	check("contrastAA", lowContrast.length === 0, [...new Set(lowContrast)].slice(0, 4).join(", "));

	/*
	 * Every control says what it does.
	 *
	 * A settings screen is where a plugin explains itself, and a row that is
	 * only a name and a switch makes you guess — which is the same "hidden
	 * information" problem as a feature with no walkthrough, just smaller and
	 * repeated forty-six times.
	 *
	 * All forty-six currently carry a description. That was true when measured
	 * and nothing held it there, which is exactly the state a property is in
	 * just before it stops being true: the next control anybody adds is one
	 * `.setDesc` away from being the exception, and nothing would have said so.
	 *
	 * Deliberately not a length judgement. "Is this sentence any good" is not
	 * something a checker can answer, and pretending otherwise would produce a
	 * rule people satisfy with filler. The claim here is only that somebody
	 * wrote something.
	 */
	const undescribed: string[] = [];
	for (const item of Array.from(view.querySelectorAll<HTMLElement>(".setting-item"))) {
		// Headings are `.setting-item-heading` and are not controls.
		if (item.classList.contains("setting-item-heading")) continue;
		const desc = item.querySelector<HTMLElement>(".setting-item-description");
		if (desc?.textContent?.trim()) continue;
		const name = item.querySelector<HTMLElement>(".setting-item-name")?.textContent?.trim();
		undescribed.push(name || "(unnamed row)");
	}
	check("settingsExplained", undescribed.length === 0, undescribed.slice(0, 4).join(", "));

	// Overlap. Two controls sharing pixels means one of them cannot be tapped,
	// and it is invisible in a static read of the markup.
	const targets = [...view.querySelectorAll<HTMLElement>('button, [role="button"], a, select, input')].filter((el) => {
		// A hidden control is not a target; it cannot be tapped or overlap one.
		if (!shown(el)) return false;
		const b = el.getBoundingClientRect();
		return b.width > 0 && b.height > 0;
	});
	const overlaps: string[] = [];
	for (let i = 0; i < targets.length && overlaps.length < 3; i++) {
		for (let j = i + 1; j < targets.length; j++) {
			const a = targets[i];
			const b = targets[j];
			// Nesting is not overlapping — a button inside a card is normal.
			if (a.contains(b) || b.contains(a)) continue;
			// A sticky or fixed element is *supposed* to pass over content —
			// that is what makes a filter bar stay put while the list moves
			// under it. Flagging it would be the check misunderstanding the
			// layout, the same way it once reported a 24px overflow that was
			// really a missing box-sizing in the harness itself.
			/** Whether a scrolling ancestor has cut this element off. */
			const clipped = (el: HTMLElement) => {
				const r = el.getBoundingClientRect();
				for (let p = el.parentElement; p; p = p.parentElement) {
					const cs = getComputedStyle(p);
					const scrolls =
						/auto|scroll|hidden/.test(cs.overflowY) || /auto|scroll|hidden/.test(cs.overflowX);
					if (!scrolls) continue;
					const pr = p.getBoundingClientRect();
					// A pixel of tolerance: a row flush with the bottom edge of
					// its container is inside it, not cut off by it.
					if (r.bottom > pr.bottom + 1 || r.top < pr.top - 1) return true;
					if (r.right > pr.right + 1 || r.left < pr.left - 1) return true;
				}
				return false;
			};

			const floats = (el: HTMLElement) => {
				for (let p: HTMLElement | null = el; p; p = p.parentElement) {
					const pos = getComputedStyle(p).position;
					if (pos === "sticky" || pos === "fixed" || pos === "absolute") return true;
				}
				return false;
			};
			if (floats(a) || floats(b)) continue;
			/*
			 * An element scrolled out of its own list is not on the screen.
			 *
			 * `getBoundingClientRect()` reports where a box *would* be, with no
			 * regard for an ancestor that clips it. The episode list is a 468px
			 * scroller holding 1800px of rows, so every row below the fold
			 * reported a position on top of whatever is drawn under the list —
			 * and the check dutifully found an episode tick sitting on the Save
			 * button, 200px past the end of the list it lives in.
			 *
			 * The overlap was real as arithmetic and imaginary as geometry.
			 * Nothing there can be tapped, because nothing there is visible.
			 */
			if (clipped(a) || clipped(b)) continue;
			// A clear button inside a search field, or a tick on a poster:
			// deliberate placement, and the field reserves room for it in
			// padding. Only a partial overlap is the accident worth catching.
			const inside = (x: DOMRect, y: DOMRect) =>
				x.left >= y.left - 1 && x.right <= y.right + 1 && x.top >= y.top - 1 && x.bottom <= y.bottom + 1;
			if (inside(a.getBoundingClientRect(), b.getBoundingClientRect())) continue;
			if (inside(b.getBoundingClientRect(), a.getBoundingClientRect())) continue;
			const ra = a.getBoundingClientRect();
			const rb = b.getBoundingClientRect();
			const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
			const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
			// A couple of pixels is a border sitting on a border.
			if (w > 3 && h > 3) {
				// The amount, not just the pair. The first version of this
				// check reported "reel-fact × reel-fact" and nothing else, and
				// the rows it named measured perfectly adjacent — leaving no
				// way to tell a real overlap from a mispaired comparison. A
				// check that cannot explain itself gets ignored.
				overlaps.push(
					`${a.className.split(" ")[0]} × ${b.className.split(" ")[0]} ` +
						`by ${Math.round(w)}×${Math.round(h)}px at y=${Math.round(ra.top)}/${Math.round(rb.top)}`
				);
				break;
			}
		}
	}
	check("noOverlappingTargets", overlaps.length === 0, overlaps.join(", "));

	// Ceilings, not just floors. Every individual rule passed on the library
	// screen that buried the posters; it failed as a composition.
	const tallChips = [...view.querySelectorAll<HTMLElement>(".reel-chip")].filter(
		(el) => el.getBoundingClientRect().height > 56
	);
	check("chipsNotOversized", tallChips.length === 0, `${tallChips.length} over 56px`);

	// Anything nearly as wide as the viewport and taller than a third of it is
	// a wall, whatever its individual rules say.
	const walls = [...view.querySelectorAll<HTMLElement>(".reel-view-filters, .reel-view-header, .reel-tabs")].filter((el) => {
		const b = el.getBoundingClientRect();
		return b.height > vh * 0.33;
	});
	check("chromeNotAWall", walls.length === 0, walls.map((e) => `${e.className.split(" ")[0]} ${Math.round(e.getBoundingClientRect().height)}px`).join(", "));


	return out;
}
