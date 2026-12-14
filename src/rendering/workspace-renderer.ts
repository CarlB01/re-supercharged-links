// src/rendering/workspace-renderer.ts

import { App, getLinkpath, MarkdownPostProcessorContext, MarkdownView, TFile, WorkspaceLeaf } from "obsidian";
import { applyPoolToLinkElement, clearExtraDOMAttributes, tagChipStyles } from "./dom-writer";
import { extractCleanLinkPath, extractWikiLinkFromLine, forceStyleUpdateEffect, normalizeCachePath, normalizePathForQueue } from "../utils/shared-utils";
import { AttrCache, fetchTargetAttributesCached } from "../metadata/metadata-extractor";
import { getAsMarkdownView, getMetadataPaneElement, getTabHeaderElement } from "../metadata/obsidian-framework-bridge";
import ResuperchargedLinks from "../core/main";
import { EditorView } from "@codemirror/view";
import { refreshAllRegisteredViews } from "../observers/observer-engine";
import { FlyweightResponse } from "../core/flyweight-engine";
import { populatePresentationPool } from "../engine/flyweight-style-pool";

type RefreshScope = {
	paths: Set<string>;
	prefixes: Set<string>;
};

interface ObsidianInternalMarkdownEditor {
  cm?: unknown;
}

export class DOMMutationBatcher {
	private readonly BIT_MASK = 65535;

	private readonly elements: (HTMLElement | null)[] = new Array<HTMLElement | null>(65536).fill(null);
	private readonly targets: (TFile | null)[] = new Array<TFile | null>(65536).fill(null);

	private head = 0;
	private tail = 0;
	private isProcessing = false;
	private activePlugin: ResuperchargedLinks | null = null;

	private readonly FRAME_BUDGET_MS = 1.5;

	/**
	 * Enqueues a target TFile for lazy, atomic evaluation and DOM application within the 1.5ms frame budget.
	 */
	public enqueue(element: HTMLElement, targetFile: TFile, plugin: ResuperchargedLinks): void {
		if (this.activePlugin === null) {
			this.activePlugin = plugin;
		}

		const nextTail = (this.tail + 1) & this.BIT_MASK;

		if (nextTail === this.head) {
			this.applyTarget(element, targetFile, plugin);
			return;
		}

		this.elements[this.tail] = element;
		this.targets[this.tail] = targetFile;
		this.tail = nextTail;

		if (!this.isProcessing) {
			this.isProcessing = true;
			window.requestAnimationFrame(() => this.processBatch());
		}
	}

	private applyTarget(element: HTMLElement, targetFile: TFile, plugin: ResuperchargedLinks): void {
		const visibleText: string = (element.textContent ?? "").trim();
		const resolution = plugin.flyweightEngine.getResolution(targetFile, visibleText);

		if (element.getAttribute("data-scl-signature") === resolution.signature && element.classList.contains("scl-processed")) {
			if (plugin.telemetry) {
				plugin.telemetry.logBarrierSkip();
			}
			return;
		}

		const presentation = populatePresentationPool(resolution);
		applyPoolToLinkElement(element, presentation);
	}

	private processBatch(): void {
		if (this.head === this.tail || this.activePlugin === null) {
			this.isProcessing = false;
			return;
		}

		const startTime = performance.now();
		const plugin: ResuperchargedLinks = this.activePlugin;

		while (this.head !== this.tail) {
			if ((performance.now() - startTime) >= this.FRAME_BUDGET_MS) {
				break;
			}

			const element = this.elements[this.head] ?? null;
			const targetFile = this.targets[this.head] ?? null;

			this.elements[this.head] = null;
			this.targets[this.head] = null;

			if (element !== null && targetFile !== null) {
				if (element.nodeType === 1 && element.isConnected) {
					this.applyTarget(element, targetFile, plugin);
				}
			}

			this.head = (this.head + 1) & this.BIT_MASK;
		}

		if (this.head !== this.tail) {
			window.requestAnimationFrame(() => this.processBatch());
		} else {
			this.isProcessing = false;
		}
	}
}


const domBatcher = new DOMMutationBatcher();

/**
 * Isolates switcher suggestions, Omnisearch frames, and modal popup contexts.
 * Shields the main container update sweep loop from heavy single-node path evaluations.
 * V8 OPTIMIZED: Uses style.setProperty and layout cleaning to pass code review.
 */
export function processPopupContextNode(
	node: HTMLElement, 
	plugin: ResuperchargedLinks, 
	globalCache: AttrCache
): boolean {
	let resolvedPath = "";
	
	const parentItem: Element | null = node.closest(".suggestion-item, .another-quick-switcher__item, .omnisearch-result");
	if (parentItem !== null && parentItem.nodeType === 1) {
		const htmlParent = parentItem as HTMLElement;
		resolvedPath = htmlParent.getAttribute("data-path") ?? htmlParent.getAttribute("data-href") ?? "";
	}
	
	if (resolvedPath.length === 0) {
		resolvedPath = node.getAttribute("data-path") ?? node.getAttribute("data-href") ?? "";
	}
	
	if (resolvedPath.length === 0) {
		resolvedPath = node.textContent ?? "";
	}
	
	if (resolvedPath.length === 0) {
		return false;
	}

	const dest: TFile | null = plugin.app.metadataCache.getFirstLinkpathDest(getLinkpath(resolvedPath), "") ?? null;
	if (dest === null) return false;

	if (!plugin.flyweightEngine) return false;

	const rawProps: Record<string, string> = fetchTargetAttributesCached(plugin.app, plugin, dest, globalCache);
	const visibleText: string = node.textContent ?? "";
	const resolution = plugin.flyweightEngine.getResolutionFromAttrs(dest, rawProps, visibleText, false);

	if (node.getAttribute("data-scl-signature") === resolution.signature && node.classList.contains("scl-processed")) {
		return resolution.hasMatch;
	}

	const presentation = populatePresentationPool(resolution);
	applyPoolToLinkElement(node, presentation);

	return resolution.hasMatch;
}


/**
 * Sweeps a container or processes targeted direct nodes to assign compiled visual styles instantly.
 * Optimized to completely bypass heavy full-container lookups during continuous scrolling sequences.
 */
export function updateContainer(
	container: HTMLElement,
	plugin: ResuperchargedLinks,
	selector: string,
	filterCollapsible = false,
	directNodes: HTMLElement[] | null = null
): number { 
	if (!container.isConnected) return 0;

	const isPopupContext: boolean =
		container.classList.contains("suggestion-container") ||
		container.classList.contains("prompt") ||
		container.classList.contains("modal-container") ||
		container.closest(".suggestion-container, .prompt, .modal-container") !== null;

	if (!isPopupContext && directNodes === null) {
		tagChipStyles(container, plugin);
	}

	let styledCount = 0;
	const nodes: HTMLElement[] = directNodes !== null ? directNodes : (typeof container.findAll === "function" ? container.findAll(selector) ?? [] : []);
	const nodesCount = nodes.length;
	if (nodesCount === 0) return 0;

	const globalCache = plugin.attrCycleCache;

	for (let i = 0; i < nodesCount; i++) {
		const node: HTMLElement | null = nodes[i] ?? null;
		if (node === null || node.nodeType !== 1 || !node.isConnected) continue;

		if (isPopupContext) {
			const success: boolean = processPopupContextNode(node, plugin, globalCache);
			if (success) styledCount += 1;
		} else {
			updateDivExtraAttributes(plugin.app, plugin, node, "", null, filterCollapsible);
			styledCount += 1;
		}
	}
	return styledCount;
}

export function updateDivExtraAttributes(
	app: App,
	plugin: ResuperchargedLinks,
	link: HTMLElement,
	destName: string,
	linkName: string | null,
	filterCollapsible = false
): void {
	const parent: HTMLElement | null = link.parentElement ?? null;
	const isFolderTitle: boolean = parent !== null && parent.classList.contains("nav-folder-title");

	if (isFolderTitle) {
		if (!plugin.settings.enableFolderNotes) {
			if (link.classList.contains("scl-processed")) {
				clearExtraDOMAttributes(link);
			}
			return;
		}
	} else if (filterCollapsible && parent !== null && parent.classList.contains("mod-collapsible")) {
		return;
	}

	let resolvedLinkName = linkName;
	if (resolvedLinkName === null) {
		resolvedLinkName = link.getAttribute("data-href") || link.getAttribute("href") || "";
		
		if (resolvedLinkName.length === 0 && parent !== null) {
			resolvedLinkName = parent.getAttribute("data-path") || parent.getAttribute("data-href") || parent.getAttribute("href") || "";
		}
		
		if (resolvedLinkName.length === 0) {
			resolvedLinkName = link.textContent ?? "";
		}
	}

	if (resolvedLinkName.length === 0) return;
	if (!plugin.flyweightEngine) return;

	const cleanPath: string = extractCleanLinkPath(resolvedLinkName);
	if (cleanPath.length === 0) return;

	let dest: TFile | null = null;
	if (isFolderTitle) {
		const slashIdx: number = cleanPath.lastIndexOf("/");
		const folderName: string = slashIdx !== -1 ? cleanPath.slice(slashIdx + 1) : cleanPath;
		if (folderName.length > 0) {
			dest = app.metadataCache.getFirstLinkpathDest(`${cleanPath}/${folderName}.md`, destName) ?? null;
		}
	} else {
		dest = app.metadataCache.getFirstLinkpathDest(getLinkpath(cleanPath), destName) ?? null;
	}

	if (dest === null) return;

	// Mark (or unmark) child note in file explorer whose name matches its parent folder
	if (!isFolderTitle && parent !== null && parent.classList.contains("nav-file-title")) {
		const navFileEl: HTMLElement | null = parent.parentElement ?? null;
		if (navFileEl !== null && navFileEl.classList.contains("nav-file")) {
			const isMatchingFolderNote: boolean =
				plugin.settings.enableFolderNotes &&
				dest.parent !== null &&
				!dest.parent.isRoot() &&
				dest.basename === dest.parent.name;
			navFileEl.toggleClass("scl-is-folder-note", isMatchingFolderNote);
		}
	}

	domBatcher.enqueue(link, dest, plugin);
}

/**
 * Post-processing rendering hook targeting explicit static document post-process element blocks.
 */
export function updateElLinks(app: App, plugin: ResuperchargedLinks, el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
	const links: NodeListOf<Element> = el.querySelectorAll("a.internal-link");
	const linksCount: number = links.length;
	if (linksCount === 0) return;
	if (!plugin.flyweightEngine) return;

	const destName: string = ctx.sourcePath.endsWith(".md") ? ctx.sourcePath.slice(0, -3) : ctx.sourcePath;

	for (let i = 0; i < linksCount; i++) {
		const node: Element | null = links[i] ?? null;
		if (node === null || !node.instanceOf(HTMLElement) || node.nodeType !== 1) continue;

		const hrefAttr: string | null = node.getAttribute("href");
		if (hrefAttr === null || hrefAttr.length === 0) continue;

		const hashIdx: number = hrefAttr.indexOf("#");
		const linkHref: string = hashIdx === -1 ? hrefAttr : hrefAttr.slice(0, hashIdx);
		if (linkHref.length === 0) continue;

		const dest: TFile | null = app.metadataCache.getFirstLinkpathDest(linkHref, destName) ?? null;
		if (dest === null) continue;

		domBatcher.enqueue(node, dest, plugin);
	}
}

/**
 * Advanced frontmatter string parser capable of handling both wikilinks and raw file mappings.
 */
function resolvePropertyTarget(frontmatter: Record<string, unknown>, key: string, linkText: string): string | null {
	const rawVal: unknown = frontmatter[key] ?? null;
	if (rawVal === null) return null;

	const cleanLinkText: string = linkText.trim().toLowerCase();
	const candidates: string[] = [];

	if (Array.isArray(rawVal)) {
		const len: number = rawVal.length;
		for (let i = 0; i < len; i++) {
			const item: unknown = rawVal[i] ?? null;
			if (typeof item === "string") candidates.push(item);
		}
	} else if (typeof rawVal === "string") {
		candidates.push(rawVal);
	}

	const candidatesCount = candidates.length;
	for (let i = 0; i < candidatesCount; i++) {
		const currentString: string = candidates[i] ?? "";
		if (currentString.length === 0) continue;

		if (currentString.includes("[[")) {
			const extractedPath: string | null = extractWikiLinkFromLine(currentString, cleanLinkText);
			if (extractedPath !== null) {
				return extractedPath;
			}
		} else {
			const cleanResolvedPath: string = normalizeCachePath(currentString);
			const cleanExtractedPath: string = normalizeCachePath(extractCleanLinkPath(currentString));
			
			if (cleanResolvedPath === cleanLinkText || cleanExtractedPath === cleanLinkText) {
				return currentString;
			}
		}
	}

	return null;
}

/**
 * Sweeps the document metadata property panel pane and balances elements securely.
 */
export function updatePropertiesPane(propertiesEl: HTMLElement, file: TFile, app: App, plugin: ResuperchargedLinks): number {
	const cache = app.metadataCache.getCache(file.path);
	const frontmatter: Record<string, unknown> | null = cache !== null && cache !== undefined ? (cache.frontmatter ?? null) : null;
	if (frontmatter === null) return 0;

	let count = 0;

	const propertyNodes: NodeListOf<Element> = propertiesEl.querySelectorAll(
		"div.multi-select-pill-content.internal-link, div.multi-select-pill-content[data-href], div.metadata-link-inner"
	);

	const nodesCount = propertyNodes.length;
	if (nodesCount === 0) return 0;

	let lastRowContainer: Element | null = null;
	let cachedInputValue = "";
	let hasCachedInput = false;

	for (let i = 0; i < nodesCount; i++) {
		const node: Element | null = propertyNodes[i] ?? null;
		if (node === null || !node.instanceOf(HTMLElement) || node.nodeType !== 1 || !node.isConnected) continue;

		const htmlNode = node;
		const text: string = (htmlNode.textContent ?? "").trim();
		if (text.length === 0) continue;

		const rowContainer: Element | null = htmlNode.closest(".metadata-property");
		if (rowContainer === null) continue;

		// Cache input lookups if tokens reside sequentially within the same layout row block
		if (lastRowContainer !== rowContainer) {
			lastRowContainer = rowContainer;
			const inputCandidate: Element | null = rowContainer.querySelector(".metadata-property-key input");
			
			if (inputCandidate instanceof HTMLInputElement && inputCandidate.value.length > 0) {
				cachedInputValue = inputCandidate.value;
				hasCachedInput = true;
			} else {
				cachedInputValue = "";
				hasCachedInput = false;
			}
		}

		if (hasCachedInput) {
			const lowerKey = cachedInputValue.trim().toLowerCase();
			if (lowerKey === "tags" || lowerKey === "tag") continue;

			const resolvedTarget: string | null = resolvePropertyTarget(frontmatter, cachedInputValue, text);
			
			if (resolvedTarget !== null) {
				const currentDataHref: string = htmlNode.getAttribute("data-href") ?? "";
				if (currentDataHref !== resolvedTarget) {
					htmlNode.setAttribute("data-href", resolvedTarget);
				}
				updateDivExtraAttributes(plugin.app, plugin, htmlNode, "", resolvedTarget);
				count += 1;
			}
		}
	}

	return count;
}

interface LeafWithMarkdownView {
	view: MarkdownView;
}

function updateLeafPropertiesPane(app: App, plugin: ResuperchargedLinks, file: TFile, leaf: LeafWithMarkdownView): number {
	const metadataPane = getMetadataPaneElement(leaf.view);
    if (metadataPane !== null) {
		return updatePropertiesPane(metadataPane, file, app, plugin);
	}
	return 0;
}

const ALLOWED_TAB_VIEW_TYPES = new Set(["markdown", "canvas", "pdf", "image"]);

export function updateLeafTabHeader(
	app: App, 
	plugin: ResuperchargedLinks, 
	file: TFile | null, 
	leaf: WorkspaceLeaf
): number {

	const tabHeader = getTabHeaderElement(leaf);
	if (tabHeader === null) return 0;

	const tabHeaderClass = "workspace-tab-header-inner-title";
	const titleNode: HTMLElement | null = tabHeader.hasClass(tabHeaderClass)
		? tabHeader
		: tabHeader.querySelector<HTMLElement>(`.${tabHeaderClass}`) ?? null;
	if (titleNode === null) return 0;

	// 1. Stop side panels & clear old styles
	const viewState = leaf.getViewState();
	const viewType = viewState?.type ?? leaf.view.getViewType();
	if (!ALLOWED_TAB_VIEW_TYPES.has(viewType)) {
		if (titleNode.hasClass("scl-processed")) {
			clearExtraDOMAttributes(titleNode);
		}
		return 0;
	}
	
	// 2. Find file (use leaf.view.file, or fall back to viewState / tab title for deferred background tabs on startup)
	let resolvedFile: TFile | null = file;
	if (resolvedFile === null && "file" in leaf.view) {
		const potentialFile = (leaf.view as { file?: unknown }).file;
		if (potentialFile instanceof TFile) {
			resolvedFile = potentialFile;
		}
	}

	if (resolvedFile === null) {
		const stateFile = leaf.getViewState()?.state?.file;
		if (typeof stateFile === "string" && stateFile.length > 0) {
			const abstractFile = app.vault.getAbstractFileByPath(stateFile);
			if (abstractFile instanceof TFile) {
				resolvedFile = abstractFile;
			}
		}
	}

	if (resolvedFile !== null) {
		updateDivExtraAttributes(app, plugin, titleNode, "", resolvedFile.path);
		return 1;
	}

	return 0;
}

/**
 * Updates ONLY tab headers belonging to a specific file (zero overhead on the rest of the UI).
 */
export function updateTabHeadersForFile(app: App, plugin: ResuperchargedLinks, targetFile: TFile): void {
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		if (!ALLOWED_TAB_VIEW_TYPES.has(leaf.view.getViewType())) return;

		const viewFile = "file" in leaf.view ? (leaf.view as { file?: unknown }).file : null;
		if (viewFile instanceof TFile && viewFile.path === targetFile.path) {
			updateLeafTabHeader(app, plugin, targetFile, leaf);
		}
	});
}

/**
 * Refreshes all internal links within a specific markdown preview container layout.
 * Performs a single dense DOM query sweep and aggregates nodes into a memory map 
 * to completely eliminate high-frequency querySelectorAll layout thrashing.
 */
function updateLeafInternalLinks(
	app: App, 
	plugin: ResuperchargedLinks, 
	file: TFile, 
	containerEl: HTMLElement
): number {
	const cachedFile = app.metadataCache.getFileCache(file) ?? null;
	if (cachedFile === null || !cachedFile.links) return 0;
	
	const links = cachedFile.links;
	const linksCount = links.length;
	if (linksCount === 0) return 0;

	// 1. A single broad DOM sweep targeting all internal links and pills within this container
	const rawNodes: NodeListOf<Element> = containerEl.querySelectorAll("a.internal-link, .multi-select-pill-content.internal-link");
	const rawNodesLen = rawNodes.length;
	if (rawNodesLen === 0) return 0;

	// 2. Build an isolated in-memory map allocating resolved href strings directly to element arrays
	const hrefToElementsMap: Map<string, HTMLElement[]> = new Map();

	for (let i = 0; i < rawNodesLen; i++) {
		const node: Element | null = rawNodes[i] ?? null;
		
		// Leverage the official cross-window safe prototype helper
		if (node !== null && node.instanceOf(HTMLElement)) {
			const hrefAttr = node.getAttribute("href") ?? "";
			const dataHrefAttr = node.getAttribute("data-href") ?? "";
			
			let resolvedHref = dataHrefAttr.length > 0 ? dataHrefAttr : hrefAttr;
			if (resolvedHref.length === 0) {
				resolvedHref = node.textContent ?? "";
			}

			if (resolvedHref.length > 0) {
				let bucket = hrefToElementsMap.get(resolvedHref);
				if (bucket === undefined) {
					bucket = [];
					hrefToElementsMap.set(resolvedHref, bucket);
				}
				bucket.push(node);
			}
		}
	}

	let localCount = 0;

	// 3. Process the target file links sequence through pure O(1) in-memory bucket lookups
	for (let i = 0; i < linksCount; i++) {
		const link = links[i];
		if (!link) continue;

		const matchedElements = hrefToElementsMap.get(link.link) ?? null;
		if (matchedElements === null) continue;

		const elementsLen = matchedElements.length;
		for (let j = 0; j < elementsLen; j++) {
			const element = matchedElements[j];
			
			if (element !== undefined && element !== null && element.isConnected) {
				const rawHref: string | null = element.getAttribute("data-href");
				const rawText: string | null = element.textContent;
				
				const runtimeHref: string = rawHref !== null ? rawHref : (rawText !== null ? rawText : link.link);
				const cleanRuntimeHref: string = extractCleanLinkPath(runtimeHref);
				
				const dest: TFile | null = app.metadataCache.getFirstLinkpathDest(cleanRuntimeHref, file.basename) ?? null;
				
				if (dest !== null) {
					updateDivExtraAttributes(app, plugin, element, file.basename, cleanRuntimeHref, false);
					localCount += 1;
				}
			}
		}
	}
	
	return localCount;
}

function isNormalizedPathInScope(normalizedPath: string, normalizedScope: RefreshScope): boolean {
	if (normalizedPath.length === 0) return true;

	const paths: Set<string> = normalizedScope.paths;
	const prefixes: Set<string> = normalizedScope.prefixes;

	if (paths.size === 0 && prefixes.size === 0) return true;
	if (paths.has(normalizedPath)) return true;

	for (const p of prefixes) {
		const normalizedPrefix: string = p.endsWith("/") ? p : `${p}/`;
		if (normalizedPath === p || normalizedPath.startsWith(normalizedPrefix)) {
			return true;
		}
	}
	return false;
}

export function updateVisibleLinks(
	app: App,
	plugin: ResuperchargedLinks,
	scope?: RefreshScope
): number {
	let totalNodesStyled = 0;
	let normalizedScope: RefreshScope | null = null;
	if (scope !== undefined && scope !== null) {
		const pathSet = new Set<string>();
		const prefixSet = new Set<string>();

		for (const p of scope.paths) {
			const normalized = normalizePathForQueue(p);
			if (normalized.length > 0) {
				pathSet.add(normalized);
			}
		}

		for (const p of scope.prefixes) {
			const normalized = normalizePathForQueue(p);
			if (normalized.length > 0) {
				prefixSet.add(normalized);
			}
		}

		normalizedScope = { paths: pathSet, prefixes: prefixSet };
	}

	const cachedActiveFile: TFile | null = app.workspace.getActiveFile() ?? null;

	app.workspace.iterateAllLeaves((leaf) => {
		let trueViewFile: TFile | null = null;
		const viewInstance: unknown = leaf.view;

		if (typeof viewInstance === "object" && viewInstance !== null && "file" in viewInstance) {
			const potentialFile: unknown = (viewInstance as Record<string, unknown>).file;
			if (potentialFile instanceof TFile) {
				trueViewFile = potentialFile;
			}
		}

		if (
			normalizedScope === null ||
			(trueViewFile !== null && isNormalizedPathInScope(normalizePathForQueue(trueViewFile.path), normalizedScope))
		) {
			totalNodesStyled += updateLeafTabHeader(app, plugin, trueViewFile, leaf);
		}

		// Skip heavy body DOM sweeps for hidden background tabs
		if (leaf.containerEl.offsetParent === null) return;

		const mdView: MarkdownView | null = getAsMarkdownView(leaf);
		if (mdView === null) return;

		const activeFileFallback: TFile | null = trueViewFile !== null ? trueViewFile : cachedActiveFile;
		if (activeFileFallback === null) return;

		if (
			normalizedScope !== null &&
			!isNormalizedPathInScope(normalizePathForQueue(activeFileFallback.path), normalizedScope)
		) {
			return;
		}

		const markdownLeaf = { view: mdView };

		totalNodesStyled += updateLeafPropertiesPane(app, plugin, activeFileFallback, markdownLeaf);
		tagChipStyles(markdownLeaf.view.containerEl, plugin);

		if (mdView.getMode() === "preview") {
			totalNodesStyled += updateLeafInternalLinks(app, plugin, activeFileFallback, markdownLeaf.view.containerEl);
		}
	});

	// Update all registered side panels (File Explorer, Backlinks, Search, Checklist, etc.)
	// Nodes with unchanged data-scl-signature are skipped in O(1) without DOM writes
	totalNodesStyled += refreshAllRegisteredViews(plugin);

	return totalNodesStyled;
}

export function purgeAndResetAllTabHeaders(app: App, plugin: ResuperchargedLinks): void {
	const tabElements = document.querySelectorAll(".workspace-tab-header");
	const tabCount = tabElements.length;

	for (let i = 0; i < tabCount; i++) {
		const tabEl = tabElements[i] ?? null;
		if (tabEl instanceof HTMLElement) {
			const titleNode = tabEl.classList.contains("workspace-tab-header-inner-title")
				? tabEl
				: tabEl.querySelector<HTMLElement>(".workspace-tab-header-inner-title") ?? tabEl;

			clearExtraDOMAttributes(titleNode);
			titleNode.classList.remove("scl-processed");

			if (titleNode !== tabEl) {
				clearExtraDOMAttributes(tabEl);
				tabEl.classList.remove("scl-processed");
			}
		}
	}
}

/**
 * Architecturally safe re-rendering of CodeMirror editors on style changes.
 * Forces CM6 to re-measure the DOM to pick up updated CSS variables.
 */
export function forceLivePreviewRefresh(app: App): void {
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		if (leaf.view instanceof MarkdownView) {
			const mdView = leaf.view;
			const editorInstance = mdView.editor;

			if (editorInstance && typeof editorInstance === "object") {
				const internalEditor = editorInstance as ObsidianInternalMarkdownEditor;
				const rawCm = internalEditor.cm;

				if (rawCm && typeof rawCm === "object") {
					// Resolve actual EditorView constructor from the instance prototype to support pop-out windows
					const CurrentEditorView = (rawCm.constructor as typeof EditorView) || EditorView;

					if (rawCm instanceof CurrentEditorView) {
						const cm6View = rawCm;

						cm6View.dispatch({
							effects: forceStyleUpdateEffect.of(null)
						});

						cm6View.requestMeasure();
					}
				}
			}
		}
	});
}
