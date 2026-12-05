// src/observers/observer-engine.ts

import { App, WorkspaceLeaf } from "obsidian";
import { clearExtraDOMAttributes } from "../rendering/dom-writer";
import { buildObserverKey, isHtmlElement } from "../utils/shared-utils";
import { updateContainer } from "../rendering/workspace-renderer";
import ResuperchargedLinks from "../core/main";

interface ObsidianAppInternalRegistry {
	plugins: {
		plugins: Record<string, unknown>;
	};
}

const scheduledContainerUpdates: WeakMap<HTMLElement, number> = new WeakMap<HTMLElement, number>();
const observerRegistry: WeakMap<HTMLElement, Map<string, MutationObserver>> = new WeakMap<HTMLElement, Map<string, MutationObserver>>();
const modalObserverRegistry: WeakMap<Document, MutationObserver> = new WeakMap<Document, MutationObserver>();

const EXCLUDED_FALLBACK_VIEW_TYPES = new Set([
	"markdown",
	"canvas",
	"pdf",
	"image",
	"empty",
	"graph",
	"localgraph",
	"file-explorer",
	"backlink",
	"outgoing-link",
	"search",
	"starred",
	"recent-files",
	"bookmarks",
	"bases"
]);

/**
 * Automatisk fallback for tredjeparts sidepanel-plugins (f.eks. Checklist, Tasks, Calendar)
 * som bruker standard <a class="internal-link" data-href="..."> uten å gå gjennom MarkdownPostProcessor.
 */
export function registerFallbackViewObservers(plugin: ResuperchargedLinks): void {
	const selector = "a.internal-link[data-href], span.internal-link[data-href]";

	plugin.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		const viewType = leaf.view?.getViewType() ?? "";
		if (viewType.length === 0 || EXCLUDED_FALLBACK_VIEW_TYPES.has(viewType)) return;

		registerViewType(viewType, plugin, selector, true);

		if (leaf.view?.containerEl) {
			updateContainer(leaf.view.containerEl, plugin, selector);
		}
	});
}

/**
 * Oppdaterer alle registrerte sidepaneler (Backlinks, Search, Checklist osv.)
 * når brukeren endrer stilregler i Settings eller bytter mellom lys og mørk modus.
 */
export function refreshAllRegisteredViews(plugin: ResuperchargedLinks): number {
	let count = 0;
	const activeObservers = plugin.observers || [];
	const seenContainers = new Set<string>();

	for (let i = 0; i < activeObservers.length; i++) {
		const entry = activeObservers[i];
		if (!entry) continue;

		const viewType = entry[1];
		const selector = entry[2];
		if (!viewType || !selector) continue;

		const dedupeKey = `${viewType}|${selector}`;
		if (seenContainers.has(dedupeKey)) continue;
		seenContainers.add(dedupeKey);

		const leaves = plugin.app.workspace.getLeavesOfType(viewType) ?? [];
		for (let j = 0; j < leaves.length; j++) {
			const container = leaves[j]?.view?.containerEl ?? null;
			if (container !== null && container.isConnected) {
				count += updateContainer(container, plugin, selector);
			}
		}
	}

	return count;
}

function scheduleContainerUpdate(container: HTMLElement, fn: () => void): void {
	const win: Window = container.ownerDocument.defaultView ?? window;
	const prev: number | null = scheduledContainerUpdates.get(container) ?? null;
	if (prev !== null) {
		win.cancelAnimationFrame(prev);
	}

	const id: number = win.requestAnimationFrame((): void => {
		scheduledContainerUpdates.delete(container);
		fn();
	});
	scheduledContainerUpdates.set(container, id);
}

/**
 * Activates lightweight idempotent DOM observation controllers across workspace chunks.
 */
export function initViewObservers(plugin: ResuperchargedLinks): void {
	registerViewType("backlink", plugin, ".tree-item-inner", true);
	registerViewType("outgoing-link", plugin, ".tree-item-inner", true);
	registerViewType("search", plugin, ".tree-item-inner");
	registerViewType("starred", plugin, ".nav-file-title-content");
	registerViewType("file-explorer", plugin, ".nav-file-title-content, .nav-folder-title-content");
	registerViewType("recent-files", plugin, ".nav-file-title-content");
	registerViewType("bookmarks", plugin, ".tree-item-inner", false, true);
	registerViewType("bases", plugin, "span.internal-link, .internal-link[data-href], [data-href].internal-link", true);
	registerViewType("markdown", plugin, ".base-view span.internal-link, .bases-view span.internal-link, .base-view .internal-link[data-href], .bases-view .internal-link[data-href]");
		
	const internalApp = plugin.app as App & ObsidianAppInternalRegistry;
	const plugins = internalApp.plugins?.plugins;
	
	if (plugins["breadcrumbs"]) {
		registerViewType("bc-matrix-view", plugin, "span.internal-link");
		registerViewType("BC-ducks", plugin, ".internal-link");
		registerViewType("bc-tree-view", plugin, "span.internal-link");
	}
	if (plugins["folder-notes"]) {
		registerViewType("file-explorer", plugin, ".has-folder-note .tree-item-inner");
	}
	if (plugins["notebook-navigator"]) {
		registerViewType("notebook-navigator", plugin, "span.nn-shortcut-label");
		registerViewType("notebook-navigator", plugin, "div.nn-file-name");
	}
	// 3. Automatisk fallback for alle andre tredjeparts sidepaneler med standard lenker (Checklist osv.)
	registerFallbackViewObservers(plugin);
}

export function registerViewType(
	viewTypeName: string,
	plugin: ResuperchargedLinks,
	selector: string,
	updateDynamic = false,
	filterCollapsible = false
): void {
	const leaves: WorkspaceLeaf[] = plugin.app.workspace.getLeavesOfType(viewTypeName) ?? [];
	const leavesCount = leaves.length;

	for (let i = 0; i < leavesCount; i++) {
		const leaf: WorkspaceLeaf | null = leaves[i] ?? null;
		const container: HTMLElement | null = leaf?.view?.containerEl ?? null;
		if (container === null) continue;

		const uniqueViewKey: string = buildObserverKey(viewTypeName, i);
		const observerKey = `${uniqueViewKey}|${selector}|${filterCollapsible ? "1" : "0"}|${updateDynamic ? "dynamic" : "static"}`;

		const reg: Map<string, MutationObserver> | null = observerRegistry.get(container) ?? null;
		if (reg !== null && reg.has(observerKey)) {
			// Sørg for at plugin.observers likevel kjenner til denne visningen etter hot-reload
			const alreadyTracked = plugin.observers.some(
				(entry) => entry[1] === viewTypeName && entry[2] === selector
			);
			if (!alreadyTracked) {
				const existingObs = reg.get(observerKey);
				if (existingObs) {
					plugin.observers.push([existingObs, viewTypeName, selector]);
				}
			}
			continue;
		}

		if (updateDynamic) {
			watchContainerDynamic(uniqueViewKey, observerKey, container, plugin, selector);
		} else {
			watchContainer(uniqueViewKey, observerKey, container, plugin, selector, filterCollapsible);
		}
	}
}

/**
 * Handles popup switchers, suggestion layers, and native property panel layout injections.
 */
export function initModalObservers(plugin: ResuperchargedLinks, doc: Document): void {
	const rootTarget: HTMLElement | null = doc.documentElement ?? doc.body;
	if (rootTarget === null) return;

	const existing: MutationObserver | null = modalObserverRegistry.get(doc) ?? null;
	if (existing !== null) {
		existing.disconnect();
		modalObserverRegistry.delete(doc);

		const idx: number = plugin.modalObservers.indexOf(existing);
		if (idx >= 0) {
			plugin.modalObservers.splice(idx, 1);
		}
	}

	// Catch frontmatter pill alterations instantly
	const config: MutationObserverInit = { subtree: true, childList: true, attributes: true, attributeFilter: ["data-href", "class"] };

	const ObserverCtor = doc.defaultView?.MutationObserver ?? window.MutationObserver;
	const observer: MutationObserver = new ObserverCtor((records: MutationRecord[]): void => {

		const recordsCount = records.length;
		let shouldTriggerSweep = false;

		for (let i = 0; i < recordsCount; i++) {
			const mutation: MutationRecord | null = records[i] ?? null;
			if (mutation === null) continue;

			// Trigger sweep if elements are added, or if a frontmatter metadata link modifies its reference attributes
			if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
				shouldTriggerSweep = true;
				break;
			} else if (mutation.type === "attributes" && isHtmlElement(mutation.target)) {
				if (
					mutation.target.classList.contains("multi-select-pill-content") || 
					mutation.target.classList.contains("metadata-link-inner")
				) {
					shouldTriggerSweep = true;
					break;
				}
			}
		}

		if (shouldTriggerSweep) {
			const propertySelector = "div.multi-select-pill-content.internal-link, div.multi-select-pill-content[data-href], div.metadata-link-inner, .suggestion-title, .suggestion-note";
			
			const activeRoot = doc.body ?? rootTarget;
			updateContainer(activeRoot, plugin, propertySelector);
		}
	});

	observer.observe(rootTarget, config);
	modalObserverRegistry.set(doc, observer);
	plugin.modalObservers.push(observer);
}

export function ensureModalObserverForDocument(plugin: ResuperchargedLinks, doc: Document): void {
	if (!modalObserverRegistry.has(doc)) {
		initModalObservers(plugin, doc);
	}
}

function watchContainer(
	viewType: string | null,
	observerKey: string,
	container: HTMLElement,
	plugin: ResuperchargedLinks,
	selector: string,
	filterCollapsible = false
): void {
	disconnectExistingObserver(container, observerKey);

	const ObserverCtor = container.ownerDocument.defaultView?.MutationObserver ?? window.MutationObserver;
	const observer: MutationObserver = new ObserverCtor((records: MutationRecord[]): void => {
		const recordsCount = records.length;
		let relevantChangeDetected = false;

		for (let i = 0; i < recordsCount; i++) {
			const m: MutationRecord | null = records[i] ?? null;
			if (m === null) continue;

			if (m.type === "attributes" && m.attributeName?.startsWith("data-link-")) {
				continue;
			}

			if (m.type === "childList") {
				let hasSelfMutations = false;

				const addedLen = m.addedNodes.length;
				for (let j = 0; j < addedLen; j++) {
					const node = m.addedNodes[j] ?? null;
					if (node?.instanceOf(HTMLElement) && node.classList.contains("scl-processed")) {
						hasSelfMutations = true;
						break;
					}
				}

				if (!hasSelfMutations) {
					const removedLen = m.removedNodes.length;
					for (let j = 0; j < removedLen; j++) {
						const node = m.removedNodes[j] ?? null;
						if (node?.instanceOf(HTMLElement) && node.classList.contains("scl-processed")) {
							hasSelfMutations = true;
							break;
						}
					}
				}

				if (hasSelfMutations) continue;

				if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
					relevantChangeDetected = true;
					break;
				}
			}
		}
		if (!relevantChangeDetected) return;

		scheduleContainerUpdate(container, (): void => {
			updateContainer(container, plugin, selector, filterCollapsible);
		});
	});

	observer.observe(container, { subtree: true, childList: true, attributes: false });
	registerObserver(container, observerKey, observer);

	if (viewType !== null) {
		plugin.observers.push([observer, viewType, selector]);
	}
}

/**
 * High-performance progressive element observer for intense layout surfaces like Databaser/Bases.
 * Extracts specific mutated DOM nodes directly and schedules updates smoothly via requestAnimationFrame.
 */
function watchContainerDynamic(
	viewType: string,
	observerKey: string,
	container: HTMLElement,
	plugin: ResuperchargedLinks,
	selector: string
): void {
	disconnectExistingObserver(container, observerKey);

	const ObserverCtor = container.ownerDocument.defaultView?.MutationObserver ?? window.MutationObserver;
	const observer: MutationObserver = new ObserverCtor((records: MutationRecord[]): void => {
		const recordsCount = records.length;
		const deltaElements: HTMLElement[] = [];

		for (let i = 0; i < recordsCount; i++) {
			const m: MutationRecord | null = records[i] ?? null;
			if (m !== null && m.type === "childList") {
				const addedLen: number = m.addedNodes.length;
				for (let j = 0; j < addedLen; j++) {
					const node: Node | null = m.addedNodes.item(j);
					if (node !== null && node.nodeType === 1) {
						const el = node as HTMLElement;
						if (el.matches(selector)) {
							deltaElements.push(el);
						} else {
							const matches: NodeListOf<Element> | HTMLElement[] = typeof el.findAll === "function" 
								? (el.findAll(selector) ?? []) 
								: el.querySelectorAll(selector);
								
							const matchesCount: number = matches.length;
							for (let k = 0; k < matchesCount; k++) {
								const matchedChild: HTMLElement | null = (matches[k] as HTMLElement) ?? null;
								if (matchedChild !== null && matchedChild.nodeType === 1) {
									deltaElements.push(matchedChild);
								}
							}
						}
					}
				}
			}
		}
		
		if (deltaElements.length === 0) return;

		scheduleContainerUpdate(container, (): void => {
			updateContainer(container, plugin, selector, false, deltaElements);
		});
	});

	observer.observe(container, { subtree: true, childList: true, attributes: false });
	registerObserver(container, observerKey, observer);
	plugin.observers.push([observer, viewType, selector]);
}

export function disconnectAllObservers(plugin: ResuperchargedLinks): void {
	const activeObservers: [MutationObserver, string, string][] = plugin.observers || [];
	const activeObserversCount = activeObservers.length;

	for (let i = 0; i < activeObserversCount; i++) {
		const entry: [MutationObserver, string, string] | null = activeObservers[i] ?? null;
		if (entry !== null) {
			const observer: MutationObserver | null = entry[0] ?? null;
			if (observer !== null) {
				observer.disconnect();
			}
		}
	}

	const modalObservers: MutationObserver[] = plugin.modalObservers || [];
	const modalObserversCount = modalObservers.length;

	for (let i = 0; i < modalObserversCount; i++) {
		const observer: MutationObserver | null = modalObservers[i] ?? null;
		if (observer !== null) {
			observer.disconnect();
		}
	}

	const rootDoc: Document = document;
	modalObserverRegistry.delete(rootDoc);

	plugin.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		const ownerDoc: Document | null = leaf.view?.containerEl?.ownerDocument ?? null;
		if (ownerDoc !== null) {
			modalObserverRegistry.delete(ownerDoc);
		}
	});
	
	plugin.observers = [];
	plugin.modalObservers = [];
}

export function removeStylingFromViews(plugin: ResuperchargedLinks): void {
	const activeObservers: [MutationObserver, string, string][] = plugin.observers || [];
	const activeObserversCount = activeObservers.length;

	for (let i = 0; i < activeObserversCount; i++) {
		const entry: [MutationObserver, string, string] | null = activeObservers[i] ?? null;
		if (entry === null) continue;

		const type: string = entry[1] ?? "";
		const ownClass: string = entry[2] ?? "";

		if (type.length === 0 || ownClass.length === 0) continue;

		const leaves: WorkspaceLeaf[] = plugin.app.workspace.getLeavesOfType(type) ?? [];
		const leavesCount = leaves.length;

		for (let j = 0; j < leavesCount; j++) {
			const leaf: WorkspaceLeaf | null = leaves[j] ?? null;
			if (leaf !== null && leaf.view?.containerEl) {
				const nodes: HTMLElement[] = leaf.view.containerEl.findAll(ownClass) ?? [];
				const nodesCount = nodes.length;

				for (let k = 0; k < nodesCount; k++) {
					const node: HTMLElement | null = nodes[k] ?? null;
					if (node !== null && node.nodeType === 1) {
						clearExtraDOMAttributes(node,plugin);
					}
				}
			}
		}
	}
}

function getContainerRegistry(container: HTMLElement): Map<string, MutationObserver> {
	const existing: Map<string, MutationObserver> | null = observerRegistry.get(container) ?? null;
	if (existing !== null) return existing;

	const created: Map<string, MutationObserver> = new Map<string, MutationObserver>();
	observerRegistry.set(container, created);
	return created;
}

function disconnectExistingObserver(container: HTMLElement, observerKey: string): void {
	const reg: Map<string, MutationObserver> = getContainerRegistry(container);
	const existing: MutationObserver | null = reg.get(observerKey) ?? null;
	if (existing !== null) {
		existing.disconnect();
		reg.delete(observerKey);
	}
}

function registerObserver(container: HTMLElement, observerKey: string, observer: MutationObserver): void {
	const reg: Map<string, MutationObserver> = getContainerRegistry(container);
	reg.set(observerKey, observer);
}
