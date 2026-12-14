// src/rendering/live-preview-decorator.ts

import { syntaxTree } from "@codemirror/language";
import { Extension, Line, RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App, editorInfoField, TFile } from "obsidian";
import ResuperchargedLinks from "../core/main";
import { extractCleanLinkPath, forceStyleUpdateEffect } from "../utils/shared-utils";
import { populatePresentationPool } from "../engine/flyweight-style-pool";
import { resolveLinkFile } from "../metadata/obsidian-framework-bridge";
import { getEngineEditorTheme } from "./editor-theme";
import { FlyweightResponse } from "../core/flyweight-engine";

const RANGE_KEY_STRIDE = 67108864; // 2^26, supports documents up to ~67M characters without string allocation

interface DecoEntry {
	from: number;
	to: number;
	value: Decoration;
}

interface IterationState {
	activeFileBasename: string;
	from: number;
	to: number;
	collectedDecos: DecoEntry[];
	processedRanges: Set<number>;
	decoratedRanges: Set<number>;
	skipUntilPosition: number;
	cachedLine: Line | null;
}

interface CodeMirrorNodeRef {
	name: string;
	from: number;
	to: number;
}

export class LivePreviewDecorator {
	public decorations: DecorationSet;
	public app: App;
	public plugin: ResuperchargedLinks;

	private lastLineNumber: number = -1;
	private lastLineHadLinks: boolean = false;

	// Instantiated once to protect heap memory from GC spikes
	private readonly processedRangesPool: Set<number> = new Set<number>();
	private readonly decoratedRangesPool: Set<number> = new Set<number>();
	private readonly collectedDecosPool: DecoEntry[] = [];

	constructor(view: EditorView, app: App, plugin: ResuperchargedLinks) {
		this.app = app;
		this.plugin = plugin;
		this.decorations = this.buildDecorationsForRange(view);
	}
	
	public destroy(): void {
		this.processedRangesPool.clear();
		this.decoratedRangesPool.clear();
	}

	public update(update: ViewUpdate): void {
		let hasStyleChanged = false;
		const trs = update.transactions;
		const trsLen = trs.length;

		for (let i = 0; i < trsLen; i++) {
			const tr = trs[i];
			if (tr !== undefined) {
				const effects = tr.effects;
				const effectsLen = effects.length;
				
				for (let j = 0; j < effectsLen; j++) {
					const effect = effects[j];
					if (effect !== undefined && effect.is(forceStyleUpdateEffect)) {
						hasStyleChanged = true;
						break;
					}
				}
			}
			if (hasStyleChanged) break;
		}

		// 1. Document Content & Viewport Changes
		if (update.docChanged || update.viewportChanged || hasStyleChanged) {
			if (hasStyleChanged) {
				this.plugin.cacheManager.clearAttrCycleCache();
			}
			this.decorations = this.buildDecorationsForRange(update.view);
			try {
				const currentLine = update.view.state.doc.lineAt(update.view.state.selection.main.head);
				this.lastLineNumber = currentLine.number;
				this.lastLineHadLinks = this.lineHasTargetSyntax(currentLine.text);
			} catch {
				// Safe fallback containment
			}
			return;
		}

		// 2. Pure Selection/Cursor Movements
		if (update.selectionSet) {
			try {
				const state = update.view.state;
				const currentLine = state.doc.lineAt(state.selection.main.head);
				const currentLineNumber = currentLine.number;

				// PERFORMANCE BARRIER 1: Horizontal cursor movement on the exact same line
				if (currentLineNumber === this.lastLineNumber) {
					if (!this.lastLineHadLinks) return;
					this.patchLineDecorations(update.view, currentLine);
					return;
				}

				// PERFORMANCE BARRIER 2: Vertical navigation jumping to a completely new line
				const currentLineHasLinks = this.lineHasTargetSyntax(currentLine.text);

				if (!this.lastLineHadLinks && !currentLineHasLinks) {
					this.lastLineNumber = currentLineNumber;
					this.lastLineHadLinks = currentLineHasLinks;
					return;
				}

				// Patch both the departed line (to close brackets) and arrived line (to open brackets)
				try {
					const previousLine = state.doc.line(this.lastLineNumber);
					this.patchMultipleLines(update.view, [previousLine, currentLine]);
				} catch {
					// Fallback to single-line patch if previous line number is out of bounds
					this.patchLineDecorations(update.view, currentLine);
				}

				this.lastLineNumber = currentLineNumber;
				this.lastLineHadLinks = currentLineHasLinks;
			} catch {
				this.decorations = this.buildDecorationsForRange(update.view);
			}
		}
	}

	private getLineCached(view: EditorView, state: IterationState, pos: number): Line {
		const cached = state.cachedLine;
		if (cached !== null && pos >= cached.from && pos <= cached.to) {
			return cached;
		}
		const line = view.state.doc.lineAt(pos);
		state.cachedLine = line;
		return line;
	}

	private lineHasTargetSyntax(text: string): boolean {
		if (text.includes("[[") || text.includes("](")) return true;
		return this.plugin.settings.enableTagChips && text.includes("#");
	}

	/**
	 * Internal core iterator that harvests raw decoration ranges for a specific boundary.
	 */
	private buildRawDecos(view: EditorView, updateFrom = -1, updateTo = -1): DecoEntry[] {
		const editorInfo = view.state.field(editorInfoField, false);
		const file: TFile | null = editorInfo?.file ?? null;
		if (file === null) return [];

		this.processedRangesPool.clear();
		this.decoratedRangesPool.clear();
		this.collectedDecosPool.length = 0;

		const state: IterationState = {
			activeFileBasename: file.basename,
			from: 0,
			to: 0,
			collectedDecos: this.collectedDecosPool,
			processedRanges: this.processedRangesPool,
			decoratedRanges: this.decoratedRangesPool,
			skipUntilPosition: 0,
			cachedLine: null
		};

		const visibleRangesCount: number = view.visibleRanges.length;
		for (let i = 0; i < visibleRangesCount; i++) {
			const range = view.visibleRanges[i] ?? null;
			if (range === null) continue;

			let from = range.from;
			let to = range.to;

			if (updateFrom !== -1) {
				if (to < updateFrom || from > updateTo) continue;
				from = Math.max(from, updateFrom);
				to = Math.min(to, updateTo);
			}

			state.from = from;
			state.to = to;

			syntaxTree(view.state).iterate({
				from,
				to,
				enter: (node: CodeMirrorNodeRef): void => {
					this.processNodeToken(view, node, state, updateFrom, updateTo);
				}
			});
		}

		const collectedCount: number = state.collectedDecos.length;
		let requiresSorting = false;

		for (let i = 1; i < collectedCount; i++) {
			const current = state.collectedDecos[i] ?? null;
			const previous = state.collectedDecos[i - 1] ?? null;
			if (current !== null && previous !== null && current.from < previous.from) {
				requiresSorting = true;
				break;
			}
		}

		if (requiresSorting) {
			state.collectedDecos.sort((a, b) => {
				if (a.from !== b.from) return a.from - b.from;
				return a.to - b.to;
			});
		}

		return state.collectedDecos;
	}

	/**
	 * Patches decorations for a single line in O(log N) time by isolating the syntax tree traversal.
	 */
	private patchLineDecorations(view: EditorView, line: Line): void {
		const rawDecos = this.buildRawDecos(view, line.from, line.to);
		
		this.decorations = this.decorations.update({
			filterFrom: line.from,
			filterTo: line.to,
			filter: () => false, 
			add: rawDecos
		});
	}

	/**
	 * Patches multiple lines sequentially in ascending structural order.
	 */
	private patchMultipleLines(view: EditorView, lines: Line[]): void {
		lines.sort((a, b) => a.from - b.from);
		let currentDecorations = this.decorations;

		const count = lines.length;
		for (let i = 0; i < count; i++) {
			const line = lines[i];
			if (line === undefined) continue;

			const rawDecos = this.buildRawDecos(view, line.from, line.to);
			currentDecorations = currentDecorations.update({
				filterFrom: line.from,
				filterTo: line.to,
				filter: () => false,
				add: rawDecos
			});
		}

		this.decorations = currentDecorations;
	}

	public generateFlyweightDecoration(
		file: TFile, 
		visibleLabel: string, 
		skipIconBefore = false, 
		skipIconAfter = false,
		isFirst = false,
		isLast = false,
		isClosed = false  
	): Decoration {
		if (!this.plugin.flyweightEngine) {
			return Decoration.mark({});
		}

		const resolution = this.plugin.flyweightEngine.getResolution(file, visibleLabel);
		if (!resolution.hasMatch) {
			return Decoration.mark({});
		}

		const attributes: Record<string, string> = Object.create(null) as Record<string, string>;
		attributes["data-link-path"] = file.path;

		return this.buildDecorationFromResolution(
			resolution,
			attributes,
			skipIconBefore,
			skipIconAfter,
			isFirst,
			isLast,
			isClosed
		);
	}

	public buildDecorationsForRange(view: EditorView, updateFrom: number = -1, updateTo: number = -1): DecorationSet {
		const builder = new RangeSetBuilder<Decoration>();
		const rawDecos = this.buildRawDecos(view, updateFrom, updateTo);
		const count = rawDecos.length;

		for (let i = 0; i < count; i++) {
			const item = rawDecos[i];
			if (item !== undefined) {
				builder.add(item.from, item.to, item.value);
			}
		}
		return builder.finish();
	}

	private buildDecorationFromResolution(
		resolution: FlyweightResponse,
		extraAttributes: Record<string, string> | null,
		skipIconBefore = false,
		skipIconAfter = false,
		isFirst = false,
		isLast = false,
		isClosed = false
	): Decoration {
		if (!resolution.hasMatch) {
			return Decoration.mark({});
		}

		const presentation = populatePresentationPool(resolution, skipIconBefore, skipIconAfter);
		const attributes: Record<string, string> = extraAttributes ?? (Object.create(null) as Record<string, string>);

		let inlineStyleString = "";
		const stylesCount = presentation.stylesCount;
		for (let i = 0; i < stylesCount; i++) {
			const key = presentation.styleKeys[i];
			const val = presentation.styleValues[i];
			if (key && val) {
				inlineStyleString += `${key}: ${val}; `;
			}
		}

		if (inlineStyleString.length > 0) {
			attributes["style"] = inlineStyleString;
		}

		const classesCount = presentation.classesCount;
		const activeClasses: string[] = [];
		for (let i = 0; i < classesCount; i++) {
			const cls = presentation.classes[i];
			if (cls) activeClasses.push(cls);
		}

		if (isFirst) activeClasses.push("scl-first");
		if (isLast) activeClasses.push("scl-last");
		if (isClosed) activeClasses.push("scl-link-closed");

		return Decoration.mark({
			attributes,
			class: activeClasses.join(" ")
		});
	}

	/**
	 * Main orchestration handler for individual CodeMirror syntax tree tokens.
	 * Evaluates node characteristics and coordinates active production pipelines.
	 * Includes parallel context-aware real-time diagnostic simulation matrices.
	 */
	private processNodeToken(
		view: EditorView,
		node: CodeMirrorNodeRef,
		state: IterationState,
		updateFrom: number,
		updateTo: number
	): void {
		if (updateFrom !== -1 && (node.to < updateFrom || node.from > updateTo)) return;

		if (node.from < state.skipUntilPosition) return;

		const nodeNameLower: string = node.name.toLowerCase();
		const isMarkdownFormatting = nodeNameLower.includes("formatting-link") || nodeNameLower.includes("formatting-link-string");

		if (isMarkdownFormatting && nodeNameLower !== "linktext" && nodeNameLower !== "link" && !nodeNameLower.includes("string_url")) return;

		const nodeRangeKey: number = node.from * RANGE_KEY_STRIDE + node.to;
		if (state.processedRanges.has(nodeRangeKey)) return;

		const isMarkdownAnchor: boolean = nodeNameLower === "link" || nodeNameLower === "linktext";
		const isMarkdownUrl: boolean = nodeNameLower === "url" && !nodeNameLower.includes("formatting");

		if (isMarkdownAnchor || isMarkdownUrl) {
			if (this.processMarkdownLinkPipeline(view, node, state, nodeNameLower, nodeRangeKey)) return;
		}

		const isWikiAnchor = nodeNameLower.includes("hmd-internal-link") || nodeNameLower.includes("link-has-alias") || nodeNameLower.includes("cm-link-has-alias");
		if (isWikiAnchor || isOwnerNode(node.name)) {
			if (this.processWikiLinkPipeline(view, node, state, nodeNameLower, nodeRangeKey)) return;
		}

		if (this.plugin.settings.enableTagChips && nodeNameLower.includes("hashtag")) {
			if (this.processHashtagPipeline(view, node, state, nodeNameLower, nodeRangeKey)) return;
		}

	}

	private processMarkdownLinkPipeline(
		view: EditorView,
		node: CodeMirrorNodeRef,
		state: IterationState,
		nodeNameLower: string,
		nodeRangeKey: number
	): boolean {
		if (nodeNameLower !== "link") {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const currentLine = this.getLineCached(view, state, node.from);
		const lineText = currentLine.text;
		
		const relativeFrom = node.from - currentLine.from;
		const forwardText = lineText.slice(relativeFrom);

		let openParenIdx = forwardText.indexOf("](");
		if (openParenIdx === -1) openParenIdx = forwardText.indexOf("](<");
		
		let closeParenIdx = -1;
		if (openParenIdx !== -1) {
			closeParenIdx = forwardText.indexOf(")", openParenIdx);
		}

		let testCleanPath = "";
		let linkEndPosition = node.to;

		if (openParenIdx !== -1 && closeParenIdx !== -1) {
			let rawPath = forwardText.slice(openParenIdx + 2, closeParenIdx).trim();
			if (rawPath.startsWith("<") && rawPath.endsWith(">")) {
				rawPath = rawPath.slice(1, -1);
			}
			testCleanPath = rawPath;
			linkEndPosition = node.from + closeParenIdx + 1;
		} else {
			testCleanPath = view.state.doc.sliceString(node.from, node.to);
		}

		try {
			testCleanPath = decodeURIComponent(testCleanPath).trim();
		} catch {
			// Fallback containment
		}
		
		if (testCleanPath.toLowerCase().endsWith(".md")) {
			testCleanPath = testCleanPath.substring(0, testCleanPath.length - 3);
		}
		testCleanPath = extractCleanLinkPath(testCleanPath); 

		const targetFile = resolveLinkFile(this.app, testCleanPath, state.activeFileBasename, false);

		if (targetFile !== null) {
			
			const cursorHead = view.state.selection.main.head;
			const isLinkOpen = cursorHead >= (node.from - 1) && cursorHead <= linkEndPosition;
			const scanFrom = isLinkOpen ? node.from - 1 : node.from;

			syntaxTree(view.state).iterate({
				from: scanFrom,
				to: linkEndPosition,
				enter: (sibling: CodeMirrorNodeRef): boolean | void => {
					const sName = sibling.name.toLowerCase();
					
					const isTargetFormatting = sName.includes("formatting-link");
					const isAliasText = sName === "link";
					const isUrlText = sName.includes("string_url");

					if (isTargetFormatting || isAliasText || isUrlText) {

						const isFirst = !isLinkOpen ? isAliasText : (isTargetFormatting && sibling.from === scanFrom);
						const isLast = !isLinkOpen ? isAliasText : (isTargetFormatting && sibling.to === linkEndPosition);

						if (isTargetFormatting) {
							// Formatting tokens ([, ], (, )): suppress all icons
							const formatDeco: Decoration = this.generateFlyweightDecoration(targetFile, "", true, true, isFirst, isLast);
							this.decorateRangeOnce(state, sibling.from, sibling.to, formatDeco);
						} else if (isAliasText) {
							const specificTokenLabel: string = this.getVisibleLabel(view, sibling.from, sibling.to);
							
							if (!isLinkOpen) {
							// Closed capsule: render both prepend and append icons natively
								const closedDeco: Decoration = this.generateFlyweightDecoration(targetFile, specificTokenLabel, false, false, isFirst, isLast, true);
								this.decorateRangeOnce(state, sibling.from, sibling.to, closedDeco);
							} else {
							// Open mode (alias text): show prepend icon, suppress append icon in the middle
								const aliasDeco: Decoration = this.generateFlyweightDecoration(targetFile, specificTokenLabel, false, true, isFirst, isLast);
								this.decorateRangeOnce(state, sibling.from, sibling.to, aliasDeco);
							}
						} else if (isUrlText) {
							const specificTokenLabel: string = this.getVisibleLabel(view, sibling.from, sibling.to);
						// Open mode (URL string): suppress prepend icon in the middle, show append icon at boundary
							const urlDeco: Decoration = this.generateFlyweightDecoration(targetFile, specificTokenLabel, true, false, isFirst, isLast);
							this.decorateRangeOnce(state, sibling.from, sibling.to, urlDeco);
						}
						
						state.processedRanges.add(nodeRangeKey);
						state.processedRanges.add(sibling.from * RANGE_KEY_STRIDE + sibling.to);
					}
					return true;
				}
			});
			state.skipUntilPosition = linkEndPosition;
			return true;
		}
		state.processedRanges.add(nodeRangeKey);
		return true;
	}

	private processWikiLinkPipeline(
		view: EditorView,
		node: CodeMirrorNodeRef,
		state: IterationState,
		nodeNameLower: string,
		nodeRangeKey: number
	): boolean {
		const isPrimaryAnchor = nodeNameLower.includes("hmd-internal-link") || nodeNameLower.includes("link-has-alias") || nodeNameLower.includes("cm-link-has-alias");
		if (!isPrimaryAnchor) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const currentLine = this.getLineCached(view, state, node.from);
		const lineText = currentLine.text;
		const pathStart = node.from;


		// 1. Locate wikilink closing brackets (']]') and optional pipe ('|') directly in line text
		const relPathStart = pathStart - currentLine.from;
		const closeIdx = lineText.indexOf("]]", relPathStart);
		const wikiEndPosition = closeIdx !== -1 ? currentLine.from + closeIdx + 2 : node.to;
		const contentEnd = closeIdx !== -1 ? currentLine.from + closeIdx : node.to;

		const pipeIdx = lineText.indexOf("|", relPathStart);
		const pipeFrom = (pipeIdx !== -1 && (currentLine.from + pipeIdx) < contentEnd)
			? currentLine.from + pipeIdx
			: -1;
		const hasAliasStructure = pipeFrom !== -1;

		// 2. Resolve target file (ignores same-file heading links such as [[#Heading]])
		const pathEnd = hasAliasStructure ? pipeFrom : contentEnd;
		const rawFullPath = view.state.doc.sliceString(pathStart, pathEnd);
		const cleanTarget = extractCleanLinkPath(rawFullPath);

		if (cleanTarget.length === 0) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const file: TFile | null = resolveLinkFile(this.app, cleanTarget, state.activeFileBasename, false);

		if (file === null) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

	// 3. Decorate exact syntax tokens
		const cursorHead = view.state.selection.main.head;
		const isLinkOpenUnderCursor = cursorHead >= pathStart - 2 && cursorHead <= wikiEndPosition;
		const scanFrom = isLinkOpenUnderCursor ? pathStart - 2 : pathStart;

		const aliasStart = hasAliasStructure ? pipeFrom + 1 : -1;
		const aliasEnd = contentEnd;
		const fullVisibleLabel = !isLinkOpenUnderCursor && hasAliasStructure
			? this.getVisibleLabel(view, aliasStart, aliasEnd)
			: rawFullPath;

		syntaxTree(view.state).iterate({
			from: scanFrom,
			to: wikiEndPosition,
			enter: (sibling: CodeMirrorNodeRef): boolean | void => {
				const sName = sibling.name.toLowerCase();

				const isBracketNode = sName.includes("formatting-link") && (sibling.from < pathStart || sibling.to > contentEnd);
				const isPipeNode = hasAliasStructure && sibling.from === pipeFrom && sibling.to === pipeFrom + 1;
				const isAliasNode = !isBracketNode && !isPipeNode && hasAliasStructure && sibling.from >= aliasStart && sibling.to <= aliasEnd;
				const isPathNode = !isBracketNode && !isPipeNode && !isAliasNode && sibling.from >= pathStart && sibling.to <= pathEnd;

				if (isBracketNode || isPipeNode || isPathNode || isAliasNode) {
					if (isBracketNode || isPipeNode) {
						const isFirst = isLinkOpenUnderCursor && isBracketNode && sibling.from === scanFrom;
						const isLast = isLinkOpenUnderCursor && isBracketNode && sibling.to === wikiEndPosition;

						const deco: Decoration = this.generateFlyweightDecoration(file, "", true, true, isFirst, isLast);
						this.decorateRangeOnce(state, sibling.from, sibling.to, deco);
					}
					else if (isPathNode) {
						const isAtPathStart = sibling.from === pathStart;
						const isAtPathEnd = sibling.to === pathEnd;

						const isFirst = !isLinkOpenUnderCursor ? isAtPathStart : false;
						const isLast = !isLinkOpenUnderCursor ? isAtPathEnd : false;

						const shouldSkipBefore = !isAtPathStart;
						const shouldSkipAfter = !isAtPathEnd || (isLinkOpenUnderCursor && hasAliasStructure);

						const pathDeco: Decoration = this.generateFlyweightDecoration(
							file,
							fullVisibleLabel,
							shouldSkipBefore,
							shouldSkipAfter,
							isFirst,
							isLast,
							!isLinkOpenUnderCursor
						);
						this.decorateRangeOnce(state, sibling.from, sibling.to, pathDeco);
					}
					else if (isAliasNode) {
						const isAtAliasStart = sibling.from === aliasStart;
						const isAtAliasEnd = sibling.to === aliasEnd;

						const isFirst = !isLinkOpenUnderCursor ? isAtAliasStart : false;
						const isLast = !isLinkOpenUnderCursor ? isAtAliasEnd : false;

						const shouldSkipBefore = isLinkOpenUnderCursor || !isAtAliasStart;
						const shouldSkipAfter = !isAtAliasEnd;

						const aliasDeco: Decoration = this.generateFlyweightDecoration(
							file,
							fullVisibleLabel,
							shouldSkipBefore,
							shouldSkipAfter,
							isFirst,
							isLast,
							!isLinkOpenUnderCursor
						);
						this.decorateRangeOnce(state, sibling.from, sibling.to, aliasDeco);
					}
					state.processedRanges.add(sibling.from * RANGE_KEY_STRIDE + sibling.to);
				}
				return true;
			}
		});

		state.skipUntilPosition = wikiEndPosition;
		return true;
	}

	private processHashtagPipeline(
		view: EditorView,
		node: CodeMirrorNodeRef,
		state: IterationState,
		nodeNameLower: string,
		nodeRangeKey: number
	): boolean {
		if (!nodeNameLower.includes("hashtag-begin")) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const currentLine = this.getLineCached(view, state, node.from);
		const lineText = currentLine.text;
		const startOffsetInLine = node.to - currentLine.from;
		const lineLen = lineText.length;

		// Scan forward until whitespace or tag-terminating punctuation
		let endOffsetInLine = startOffsetInLine;
		while (endOffsetInLine < lineLen) {
			const ch = lineText.charCodeAt(endOffsetInLine);
			if (ch === 32 || ch === 9 || ch === 44 || ch === 46 || ch === 59 || ch === 33 || ch === 63 || ch === 41 || ch === 93) {
				break;
			}
			endOffsetInLine++;
		}

		const tagEndPosition = currentLine.from + endOffsetInLine;
		if (tagEndPosition <= node.to) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const fullTagText = view.state.doc.sliceString(node.from, tagEndPosition); // f.eks. "#fri"
		const resolution = this.plugin.flyweightEngine.getTagResolution(fullTagText, fullTagText);

		if (!resolution.hasMatch) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

	// '#' receives prepend icon and left cap (scl-first)
		const beginDeco = this.buildDecorationFromResolution(resolution, null, false, true, true, false);
		this.decorateRangeOnce(state, node.from, node.to, beginDeco);

	// Tag name receives append icon and right cap (scl-last)
		const endDeco = this.buildDecorationFromResolution(resolution, null, true, false, false, true);
		this.decorateRangeOnce(state, node.to, tagEndPosition, endDeco);

		state.processedRanges.add(nodeRangeKey);
		state.processedRanges.add(node.to * RANGE_KEY_STRIDE + tagEndPosition);
		state.skipUntilPosition = tagEndPosition;
		return true;
	}

	private decorateRangeOnce(
		state: IterationState,
		from: number,
		to: number,
		deco: Decoration
	): void {
		const key: number = from * RANGE_KEY_STRIDE + to;
		if (state.decoratedRanges.has(key)) return;

		state.collectedDecos.push({ from, to, value: deco });
		state.decoratedRanges.add(key);
	}

	private getVisibleLabel(view: EditorView, from: number, to: number): string {
		const raw: string = view.state.doc.sliceString(from, to);
		const clean: string = extractCleanLinkPath(raw);
		return clean.length > 0 ? clean : raw;
	}
}

export function buildLivePreviewDecorator(app: App, plugin: ResuperchargedLinks): Extension[] {
    const livePreviewPlugin = ViewPlugin.fromClass(
        class extends LivePreviewDecorator {
            constructor(view: EditorView) {
                super(view, app, plugin);
            }
        },
        { decorations: (v) => v.decorations }
    );

    return [
        getEngineEditorTheme(),
        livePreviewPlugin
    ];
}

function isOwnerNode(nodeName: string): boolean {
	const n: string = nodeName.toLowerCase();

	if (n.includes("cm-link-alias-pipe")) return false;
	if (n.includes("cm-link-has-alias")) return true;
	if (n.includes("cm-link-alias")) return true;
	if (n.includes("hmd-internal-link")) return true;

	return false;
}

