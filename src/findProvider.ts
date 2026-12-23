/**
 * Your film quotes in the Clips plugin's Find and cite.
 *
 * Clips asks every plugin that can be searched with the workspace event "obsi:providers" when its picker
 * opens. Reel answers with a provider; Clips calls items() once, then searches and ranks the quotes next to
 * your clips and cites with Reel's own style. Nothing runs until then, and the quotes come from the same
 * cache as Insert a quote. Without Clips, nothing asks and nothing changes.
 *
 * The shapes are the ones in Clips' src/find.ts. Keep them in step.
 */

import type { Editor, EventRef, Events } from "obsidian";
import type ReelPlugin from "./main";
import { type CiteStyle, citingNotes } from "./cite";
import { citationFor, insertCitation, quoteRows } from "./ui/quotePicker";
import { openQuote } from "./ui/quotes";

export const FIND_EVENT = "obsi:providers";

export type FindMode = "enter" | "shift" | "alt" | "mod";

export interface FindContext {
	path: string;
	links: string[];
	tags: string[];
}

export interface FindItem {
	id: string;
	icon: string;
	kind: string;
	title: string;
	text?: string;
	source: string;
	date?: number;
	tags?: string[];
	paths?: string[];
	color?: string;
	key?: string;
	here?: boolean;
	group?: string;
	cite(editor: Editor, mode: FindMode): void;
	block?(fromPath: string, level: number): string;
}

export interface FindProvider {
	v: 1;
	id: string;
	name: string;
	keys: Partial<Record<FindMode, string>>;
	items(ctx: FindContext): Promise<FindItem[]>;
}

/** A date the phone wrote ("2026-12-20") in ms, or undefined. */
function dateOf(s: string | undefined): number | undefined {
	const t = s ? Date.parse(s) : NaN;
	return Number.isNaN(t) ? undefined : t;
}

export function reelProvider(plugin: ReelPlugin): FindProvider {
	return {
		v: 1,
		id: "reel",
		name: "Reel",
		// The same keys as Insert a quote.
		keys: { enter: "cite", shift: "cite inline", alt: "with your note", mod: "open" },
		async items(ctx) {
			if (!plugin.obsitube.hasQuotes()) return [];
			const rows = quoteRows(plugin, await plugin.obsitube.allQuotes());
			const file = ctx.path ? plugin.app.vault.getFileByPath(ctx.path) : null;
			return rows.map((r, i): FindItem => {
				const { q, src } = r;
				const words = q.text || q.note || "A scene";
				const block = q.block ?? "";
				return {
					id: `reel:${src.file.path}#${block || i}`,
					icon: src.type === "tv" ? "tv" : "clapperboard",
					kind: src.type === "tv" ? "Episode quote" : "Film quote",
					title: q.text ? `\u201C${words}\u201D` : words,
					text: [q.text ? q.note : "", q.headline, q.context, ...(q.points ?? []), q.source, q.time].filter(Boolean).join("\n"),
					source: r.film + (q.time ? ` \u00B7 ${q.time}` : ""),
					group: r.film,
					date: dateOf(src.watched),
					tags: q.tags,
					paths: [src.file.path, src.entry?.path ?? ""].filter(Boolean),
					color: q.colour,
					key: block ? `${src.file.path}#${block}` : undefined,
					here: !!ctx.path && citingNotes(plugin.obsitube.citedAt(src.file, q.block)).some((c) => c.path === ctx.path),
					cite(editor, mode) {
						if (mode === "mod") return openQuote(plugin, src.file, q, false);
						const style: CiteStyle = mode === "shift" ? "inline" : plugin.settings.citeStyle;
						insertCitation(plugin, editor, file, q, src, style, mode === "alt");
					},
					// Gather puts each quote on lines of its own, so an inline style becomes a quote block.
					block(fromPath) {
						const style = plugin.settings.citeStyle === "inline" ? "quote" : plugin.settings.citeStyle;
						return citationFor(plugin, q, src, fromPath, style);
					},
				};
			});
		},
	};
}

/** Answers Clips when its Find and cite opens. Registered on the plugin, so it stops when Reel is turned off. */
export function listenForFind(plugin: ReelPlugin): EventRef {
	const provider = reelProvider(plugin);
	return (plugin.app.workspace as Events).on(FIND_EVENT, (register: unknown) => {
		if (typeof register === "function") (register as (p: FindProvider) => void)(provider);
	});
}
