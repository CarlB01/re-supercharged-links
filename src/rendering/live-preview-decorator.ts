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

interface CodeMirrorNodeRef {
	name: string;
	from: number;
	to: number;
}

interface IterationState {
	builder: RangeSetBuilder<Decoration>;
	activeFileBasename: string;
	from: number;
	to: number;
	collectedDecos: { from: number; to: number; value: Decoration }[];
	processedRanges: Set<string>; 
	decoratedRanges: Set<string>; 
	skipUntilPosition: number;
}

export class LivePreviewDecorator {
	public decorations: DecorationSet;
	public app: App;
	public plugin: ResuperchargedLinks;

	private lastLineNumber: number = -1;
	private lastLineHadLinks: boolean = false;

	// Instantiated exactly once to permanently protect the heap memory from GC spikes
	private readonly processedRangesPool: Set<string> = new Set<string>();
	private readonly decoratedRangesPool: Set<string> = new Set<string>();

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
					// If the active line contains zero link syntax, completely abort evaluation (0% CPU impact)
					if (!this.lastLineHadLinks) return;
					
					// V8 MIKRO-OPTIMALISERING: I stedet for full buildDecorations, patcher vi KUN denne linjen
					this.patchLineDecorations(update.view, currentLine);
					return;
				}

				// PERFORMANCE BARRIER 2: Vertical navigation jumping to a completely new line
				const currentLineHasLinks = this.lineHasTargetSyntax(currentLine.text);

				// Bypass execution entirely if neither the departed line nor the arrived line contains link nodes
				if (!this.lastLineHadLinks && !currentLineHasLinks) {
					this.lastLineNumber = currentLineNumber;
					this.lastLineHadLinks = currentLineHasLinks;
					return;
				}

				// V8 MIKRO-OPTIMALISERING: Markøren har flyttet seg vertikalt. 
				// Vi må patche BÅDE den linjen vi dro fra (for å lukke den) og den nye linjen vi kom til (for å åpne den).
				try {
					// Hent forrige linje-objekt basert på nummeret vi lagret
					const previousLine = state.doc.line(this.lastLineNumber);
					
					// Patch begge linjene i samme syklus
					this.patchMultipleLines(update.view, [previousLine, currentLine]);
				} catch {
					// Hvis forrige linje-nummer er out-of-bounds (f.eks. etter sletting), fall tilbake til singel-patch
					this.patchLineDecorations(update.view, currentLine);
				}

				this.lastLineNumber = currentLineNumber;
				this.lastLineHadLinks = currentLineHasLinks;
			} catch {
				// Fail-safe fallback execution block - kjør full skanning hvis alt feiler
				this.decorations = this.buildDecorationsForRange(update.view);
			}
		}
	}

	private lineHasTargetSyntax(text: string): boolean {
		if (text.includes("[[") || text.includes("](")) return true;
		return this.plugin.settings.enableTagChips && text.includes("#");
	}

	/**
	 * Internal core iterator that harvests raw decoration ranges for a specific boundary.
	 * Keeps object shapes strictly stable for V8 optimization.
	 */
	private buildRawDecos(view: EditorView, updateFrom: number = -1, updateTo: number = -1): { from: number; to: number; value: Decoration }[] {
		const editorInfo = view.state.field(editorInfoField, false);
		const file: TFile | null = editorInfo?.file ?? null;
		if (file === null) return [];
		
		this.processedRangesPool.clear();
		this.decoratedRangesPool.clear();

		const state: IterationState = {
			builder: new RangeSetBuilder<Decoration>(), // Dummy for å tilfredsstille grensesnittet ditt
			activeFileBasename: file.basename,
			from: 0,
			to: 0,
			collectedDecos: [],
			processedRanges: this.processedRangesPool,
			decoratedRanges: this.decoratedRangesPool,
			skipUntilPosition: 0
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

		// Din eksisterende lynraske V8-sortering av arrayet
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
		
		// V8 FAST PATH: Hvis det ikke er noen lenker på linjen, bare rens intervallet
		// CodeMirror krever et array, aldri undefined. Vi passer på stabil form.
		const patchArray = rawDecos.map(d => ({ from: d.from, to: d.to, value: d.value }));

		this.decorations = this.decorations.update({
			filterFrom: line.from,
			filterTo: line.to,
			filter: () => false, 
			add: patchArray // 🌟 Type-sikker og akseptert av CodeMirror Overload!
		});
	}

	/**
	 * Patches multiple lines sequentially in ascending structural order.
	 */
	private patchMultipleLines(view: EditorView, lines: Line[]): void {
		const sortedLines = [...lines].sort((a, b) => a.from - b.from);
		let currentDecorations = this.decorations;

		for (const line of sortedLines) {
			const rawDecos = this.buildRawDecos(view, line.from, line.to);
			const patchArray = rawDecos.map(d => ({ from: d.from, to: d.to, value: d.value }));

			currentDecorations = currentDecorations.update({
				filterFrom: line.from,
				filterTo: line.to,
				filter: () => false,
				add: patchArray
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
		isLast = false  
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
			isLast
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
		isLast = false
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

		const nodeRangeKey: string = `${node.from}-${node.to}`;
		if (state.processedRanges.has(nodeRangeKey)) return;

		const isMarkdownAnchor: boolean = nodeNameLower === "link" || nodeNameLower === "linktext";
		const isMarkdownUrl: boolean = nodeNameLower === "url" && !nodeNameLower.includes("formatting");

		if (isMarkdownAnchor || isMarkdownUrl) {
			const handled = this.processMarkdownLinkPipeline(view, node, state, nodeNameLower, nodeRangeKey);
			if (handled) return;
		}

		const isWikiAnchor = nodeNameLower.includes("hmd-internal-link") || nodeNameLower.includes("link-has-alias") || nodeNameLower.includes("cm-link-has-alias");
		if (isWikiAnchor || isOwnerNode(node.name)) {
			const handled = this.processWikiLinkPipeline(view, node, state, nodeNameLower, nodeRangeKey);
			if (handled) return;
		}

		if (this.plugin.settings.enableTagChips && nodeNameLower.includes("hashtag")) {
			const handled = this.processHashtagPipeline(view, node, state, nodeNameLower, nodeRangeKey);
			if (handled) return;
		}

	}

	private processMarkdownLinkPipeline(
		view: EditorView,
		node: CodeMirrorNodeRef,
		state: IterationState,
		nodeNameLower: string,
		nodeRangeKey: string
	): boolean {
		if (nodeNameLower !== "link") {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const currentLine = view.state.doc.lineAt(node.from);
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
							// Formateringstegn ([, ], (, )): Ingen ikoner overhodet
							const formatDeco: Decoration = this.generateFlyweightDecoration(targetFile, "", true, true, isFirst, isLast);
							this.decorateRangeOnce(state, sibling.from, sibling.to, formatDeco);
						} else if (isAliasText) {
							const specificTokenLabel: string = this.getVisibleLabel(view, sibling.from, sibling.to);
							
							if (!isLinkOpen) {
								// Lukket kapsel: Full pakke (både prepend og append natively)
								const closedDeco: Decoration = this.generateFlyweightDecoration(targetFile, specificTokenLabel, false, false, isFirst, isLast);
								this.decorateRangeOnce(state, sibling.from, sibling.to, closedDeco);
							} else {
								// Åpen modus (Alias-teksten): Vis prepend, slukk append-ikonet i midten!
								const aliasDeco: Decoration = this.generateFlyweightDecoration(targetFile, specificTokenLabel, false, true, isFirst, isLast);
								this.decorateRangeOnce(state, sibling.from, sibling.to, aliasDeco);
							}
						} else if (isUrlText) {
							const specificTokenLabel: string = this.getVisibleLabel(view, sibling.from, sibling.to);
							// Åpen modus (URL-strengen): Slukk prepend-ikonet i midten, vis kun append på terminalgrensen!
							const urlDeco: Decoration = this.generateFlyweightDecoration(targetFile, specificTokenLabel, true, false, isFirst, isLast);
							this.decorateRangeOnce(state, sibling.from, sibling.to, urlDeco);
						}
						
						const siblingKey = sibling.from + "-" + sibling.to;
						state.processedRanges.add(nodeRangeKey);
						state.processedRanges.add(siblingKey);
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
		nodeRangeKey: string
	): boolean {
		const isPrimaryAnchor = nodeNameLower.includes("hmd-internal-link") || nodeNameLower.includes("link-has-alias") || nodeNameLower.includes("cm-link-has-alias");
		if (!isPrimaryAnchor) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const currentLine = view.state.doc.lineAt(node.from);
		const lineText = currentLine.text;
		const pathStart = node.from;


		// 1. Finn slutt på wikilenke (']]') og eventuell pipe ('|') direkte i linjeteksten (0 tree-traversal)
		const relPathStart = pathStart - currentLine.from;
		const closeIdx = lineText.indexOf("]]", relPathStart);
		const wikiEndPosition = closeIdx !== -1 ? currentLine.from + closeIdx + 2 : node.to;
		const contentEnd = closeIdx !== -1 ? currentLine.from + closeIdx : node.to;

		const pipeIdx = lineText.indexOf("|", relPathStart);
		const pipeFrom = (pipeIdx !== -1 && (currentLine.from + pipeIdx) < contentEnd)
			? currentLine.from + pipeIdx
			: -1;
		const hasAliasStructure = pipeFrom !== -1;

		// 2. Løs opp målfilen (ignorerer rene seksjonslenker i samme fil som [[#Heading]])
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

		// 3. dekorere de eksakte tokenene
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
							isLast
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
							isLast
						);
						this.decorateRangeOnce(state, sibling.from, sibling.to, aliasDeco);
					}

					state.processedRanges.add(`${sibling.from}-${sibling.to}`);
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
		nodeRangeKey: string
	): boolean {
		if (!nodeNameLower.includes("hashtag-begin")) {
			state.processedRanges.add(nodeRangeKey);
			return true;
		}

		const currentLine = view.state.doc.lineAt(node.from);
		const lineText = currentLine.text;
		const startOffsetInLine = node.to - currentLine.from;
		const lineLen = lineText.length;

		// Skann direkte frem til første whitespace på linjen (0 tree-traversal overhead!)
		let endOffsetInLine = startOffsetInLine;
		while (endOffsetInLine < lineLen) {
			const ch = lineText.charCodeAt(endOffsetInLine);
			// Stopp ved mellomrom (32), tab (9), eller typiske skilletegn som avslutter en tag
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

		// '#' får prepend-ikon og venstre kant (scl-first)
		const beginDeco = this.buildDecorationFromResolution(resolution, null, false, true, true, false);
		this.decorateRangeOnce(state, node.from, node.to, beginDeco);

		// Tag-navnet får append-ikon og høyre kant (scl-last)
		const endDeco = this.buildDecorationFromResolution(resolution, null, true, false, false, true);
		this.decorateRangeOnce(state, node.to, tagEndPosition, endDeco);

		state.processedRanges.add(nodeRangeKey);
		state.processedRanges.add(`${node.to}-${tagEndPosition}`);
		state.skipUntilPosition = tagEndPosition;
		return true;
	}

	private decorateRangeOnce(
		state: IterationState,
		from: number,
		to: number,
		deco: Decoration
	): void {
		const key: string = `${from}-${to}`;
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

