// src/core/event-registry.ts

import { App, debounce, TFile, TAbstractFile, MarkdownPostProcessorContext, WorkspaceWindow, WorkspaceLeaf, FileView, Keymap } from "obsidian";
import { ensureModalObserverForDocument, initModalObservers, initViewObservers } from "../observers/observer-engine";
import { forceLivePreviewRefresh, updateElLinks, updateLeafTabHeader, updateVisibleLinks } from "../rendering/workspace-renderer";
import ResuperchargedLinks from "./main";

/**
 * Registers all upstream Obsidian core event hooks under a strict single-channel architecture.
 */
export function registerPluginEvents(app: App, plugin: ResuperchargedLinks): void {
	
	const updateLinksDebounced = debounce((_file: TFile | null) => {
		if (!app.workspace.layoutReady || document.visibilityState !== "visible") return;
		
		const trackingActive: boolean = plugin.telemetry.getTrackingState();
		const startMark: number = trackingActive ? performance.now() : 0;

		const nodesProcessed: number = updateVisibleLinks(app, plugin);

		if (trackingActive) {
			const elapsed: number = performance.now() - startMark;
			plugin.telemetry.recordUpdateCycle(elapsed, nodesProcessed);
		}
	}, 200, false);

	plugin.registerMarkdownPostProcessor((el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
		updateElLinks(app, plugin, el, ctx);
	});

	plugin.registerEvent(app.workspace.on("window-open", (win: WorkspaceWindow, windowObj: Window) => {
		const targetDoc: Document | null = win.doc ?? windowObj.document ?? null;
		if (targetDoc !== null) {
			plugin.cacheManager.syncLucideVarsToDocument(targetDoc);
			initModalObservers(plugin, targetDoc);
		}
	}));

	// Update tab header immediately when a file opens in an existing leaf
	plugin.registerEvent(app.workspace.on("file-open", (file: TFile | null): void => {
		if (!app.workspace.layoutReady || file === null) return;
		app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
			if (leaf.view instanceof FileView && leaf.view.file?.path === file.path) {
				updateLeafTabHeader(app, plugin, file, leaf);
			}
		});
	}));

	plugin.registerEvent(app.workspace.on("layout-change", (): void => {
		if (!app.workspace.layoutReady) return;
		initViewObservers(plugin);
		updateLinksDebounced(null);
	}));

	plugin.registerEvent(app.workspace.on("active-leaf-change", (leaf: WorkspaceLeaf | null): void => {
		if (!app.workspace.layoutReady || leaf === null) return;
		updateLeafTabHeader(app, plugin, null, leaf);

		// Sweep newly activated tab in case its body was skipped while hidden in the background
		const viewFile: unknown = "file" in leaf.view ? (leaf.view as { file?: unknown }).file : null;
		if (viewFile instanceof TFile) {
			updateVisibleLinks(app, plugin, { paths: new Set([viewFile.path]), prefixes: new Set() });
		}

		const leafDoc: Document | null = leaf.view?.containerEl?.ownerDocument ?? null;
		if (leafDoc !== null && leafDoc !== document) {
			ensureModalObserverForDocument(plugin, leafDoc);
		}
	}));

	plugin.registerEvent(app.vault.on("rename", (file: TAbstractFile, oldPath: string): void => {
		plugin.cacheManager.processPathMutation(oldPath);
		plugin.cacheManager.processPathMutation(file.path);
		plugin.cacheManager.triggerScheduleRefresh();
	}));

	// Vault Operations - All filesystem alterations route into the single queue channel safely
	plugin.registerEvent(app.vault.on("modify", (file: TAbstractFile): void => {
		if (!(file instanceof TFile)) return;
		plugin.cacheManager.handlePathMutation(file.path);
	}));

	plugin.registerEvent(app.vault.on("delete", (file: TAbstractFile): void => {
		const path: string = file.path;
		if (path.length === 0) return;
		plugin.cacheManager.handlePathMutation(file.path);
	}));

	// Core Metadata Changed Hook
	plugin.registerEvent(app.metadataCache.on("changed", (file: TFile): void => {
		plugin.cacheManager.invalidatePath(file.path);
		plugin.cacheManager.enqueuePath(file.path);
		plugin.cacheManager.triggerScheduleRefresh();
	}));

	// Handle light/dark mode changes
	const handleThemeChangeDebounced = debounce((): void => {
		if (!app.workspace.layoutReady) return;
		plugin.flyweightEngine.syncThemeMode();
		plugin.cacheManager.clearAttrCycleCache();
		app.workspace.trigger("resupercharged-links:rules-changed");
		updateVisibleLinks(app, plugin);
		forceLivePreviewRefresh(app);
		if (plugin.settingTab?.containerEl?.isShown()) {
			plugin.settingTab.compilePaneStyles();
		}
	}, 60, true);

	plugin.registerEvent(app.workspace.on("css-change", (): void => {
		handleThemeChangeDebounced();
	}));

	plugin.registerDomEvent(document, "visibilitychange", (): void => {
		if (document.visibilityState !== "visible") return;
		if (!app.workspace.layoutReady) return;

		window.requestAnimationFrame((): void => {
			plugin.flyweightEngine.syncThemeMode();
			updateVisibleLinks(app, plugin);
			forceLivePreviewRefresh(app);
		});
	});

	// Open (or create on Cmd/Ctrl/Option+click) folder note (Folder/Folder.md) in the file explorer
	plugin.registerDomEvent(document, "click", (e: MouseEvent): void => {
		if (!plugin.settings.enableFolderNotes) return;

		const rawTarget: EventTarget | null = e.target;
		if (rawTarget === null || (rawTarget as Node).nodeType !== 1) return;
		const targetEl = rawTarget as HTMLElement;

		// Do not override clicks on the folder collapse arrow
		if (targetEl.closest(".nav-folder-collapse-indicator") !== null) return;

		const folderTitleEl: HTMLElement | null = targetEl.closest<HTMLElement>(".nav-folder-title");
		if (folderTitleEl === null) return;

		const folderPath: string = folderTitleEl.getAttribute("data-path") ?? "";
		if (folderPath.length === 0) return;

		const slashIdx: number = folderPath.lastIndexOf("/");
		const folderName: string = slashIdx !== -1 ? folderPath.slice(slashIdx + 1) : folderPath;
		if (folderName.length === 0) return;

		const notePath = `${folderPath}/${folderName}.md`;
		const folderNoteFile: TFile | null = app.vault.getFileByPath(notePath);
		const isMod: boolean = Boolean(Keymap.isModEvent(e));
		const isAlt: boolean = e.altKey;

		if (folderNoteFile !== null) {
			void app.workspace.getLeaf(isMod).openFile(folderNoteFile);
			return;
		}

		// Create a new folder note if holding Cmd/Ctrl or Option/Alt on a folder without one
		if (isMod || isAlt) {
			e.preventDefault();
			e.stopPropagation();
			void app.vault.create(notePath, "").then((createdFile: TFile): void => {
				void app.workspace.getLeaf(isMod).openFile(createdFile);
			});
		}
	}, true);
}
