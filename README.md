# Re-Supercharged Links

[![Obsidian Community Plugin](https://img.shields.io/badge/Obsidian-Community%20Plugin-7C3AED?logo=obsidian&logoColor=white)](https://obsidian.md/plugins)
[![Release](https://img.shields.io/github/v/release/CarlB01/re-supercharged-links)](https://github.com/CarlB01/re-supercharged-links/releases)
[![Downloads](https://img.shields.io/github/downloads/CarlB01/re-supercharged-links/total)](https://github.com/CarlB01/re-supercharged-links/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/CarlB01/re-supercharged-links/blob/master/LICENSE)
[![Stars](https://img.shields.io/github/stars/CarlB01/re-supercharged-links)](https://github.com/CarlB01/re-supercharged-links/stargazers)


**Re-Supercharged Links** is a modern, high-performance Obsidian plugin that dynamically styles internal links across your entire vault based on target note metadata—including **tags**, **folder paths**, **YAML frontmatter properties**, **base views**, and **Dataview inline fields**.

Whether you want to color-code project notes, prepend **built-in Lucide icons** or emojis to people and [[tasks]], frame important links with custom borders, or turn matching notes into full **Folder Notes**, Re-Supercharged Links brings visual clarity everywhere your links appear—without slowing down large vaults.

---

## ✨ What It Styles

Links are styled consistently across almost every surface in Obsidian, including **pop-out windows** and **mobile (iOS/Android)**:

<p align="center">
  <img src="media/light.png" alt="Light mode styling" style="max-width: 100%; width: 280px; height: auto; border-radius: 8px;">
  <img src="media/dark.png" alt="Dark mode styling" style="max-width: 100%; width: 280px; height: auto; border-radius: 8px;">
</p>

* **Editors & Views:** Live Preview styling of wiki- or markdown-style links (via CodeMirror 6 ViewPlugins) and Reading View, with synchronized baselines and underline behavior across open, closed, and hover states.
* **Built-in Lucide Icons & Emojis:** Prepend or append any native Obsidian Lucide icon (e.g., `star`, `folder-open`, `calendar-clock`) or emoji/character. Lucide icons automatically inherit link colors, hover states, and Light/Dark themes—with zero external dependencies.

<img src="media/lucide-icons.png" alt="Lucide icons and link borders" style="max-width: 100%; width: 280px; height: auto; border-radius: 8px;">

* **Custom Borders & Typography:** Separate color and background definitions for **Light Mode** and **Dark Mode**, font weight, text decorations (italic, underline, strikethrough), and optional **link borders** matching your text color (including split-line border continuity in Live Preview).
* **Built-in Folder Notes Workflow:** Enable **Folder notes** in *Advanced Settings* to give matching notes (`Folder/Folder.md`) a complete, lightweight folder-note experience without needing an extra plugin:
  * **Style Mirroring:** Parent folders automatically inherit the icon, colors, and styling of their matching note.
  * **Clean File Explorer:** Duplicate folder-note files are hidden in the file tree while remaining fully searchable everywhere else.
  * **Click to Open & Create:** Click a folder name to open `Folder/Folder.md` directly (`Cmd/Ctrl + Click` for a new tab), while the collapse arrow folds/unfolds as usual. Hold `Cmd/Ctrl` or `Option/Alt` while clicking a folder without a folder note to create and open it immediately.

<img src="media/folder-notes.png" alt="Built-in Folder Notes in File Explorer" style="max-width: 100%; width: 260px; height: auto; border-radius: 8px;">

* **Enhanced Tab Headers & Navigation:** Instant styling on workspace tab headers (including background and deferred tabs on startup), File Explorer, Bookmarks, Starred, Search results, Backlinks, Outgoing Links, and Recent Files.
* **Popups & Switchers:** Instant styling in Quick Switcher (`Cmd/Ctrl + O`), `[[` link suggestion modals, and frontmatter property pills.
* **Future-Proof Third-Party Integrations:** Automatic fallback view discovery dynamically styles links inside third-party community plugins alongside out-of-the-box support for Obsidian Bases, Breadcrumbs, Notebook Navigator, Checklist, and [related-view](https://github.com).

<img src="media/tabs.png" alt="Styled workspace tab headers and navigation" style="max-width: 100%; width: 200px; height: auto; border-radius: 8px;">

---

## 📦 Installation

### Community Plugins (Recommended)
1. Open **Settings → Community plugins**
2. Turn off **Safe mode**
3. Select **Browse** and search for `Re-Supercharged Links`
4. Click **Install** and **Enable**

### Manual Installation
1. Download the latest asset bundle (`main.js`, `manifest.json`, `styles.css`) from the [Releases](https://github.com) page.
2. Extract the files into your vault's plugin directory: `.obsidian/plugins/re-supercharged-links/`
3. Reload Obsidian and enable the plugin via the settings panel.

---

## 🛠️ Usage & Commands

1. Open **Settings → Re-Supercharged Links** to define rules matching **Tag**, **Attribute (Frontmatter / Dataview)**, or **Folder Path**.
2. Customize Light/Dark text colors, background colors, borders, font weights, decorations, and Lucide/emoji icons.
3. Open **Advanced Settings** to toggle **Tag chips (`a.tag`)**, **Folder notes**, or **Dataview inline fields**.
4. Use the Command Palette (`Cmd/Ctrl + P`) at any time to inspect performance:
   * `Re-Supercharged Links: Print styling performance telemetry report`
   * `Re-Supercharged Links: Reset styling performance telemetry metrics`

---

## 🎛️ Streamlined Settings & Rule Editor

<img src="media/settings-search.png" alt="Unified search and quick-create toolbar" style="max-width: 100%; width: 280px; height: auto; border-radius: 8px;">

* **Unified Search & Quick-Create Toolbar:** Filter rules or type a new tag name and press `Enter` (or click **`+`**) to immediately create and open the rule. If an exact tag rule already exists, the button switches to **`>`** to jump straight to it and prevent duplicates.
* **Live Lucide Icon Autocomplete:** Interactive icon suggestions with live SVG previews, a real-time validation preview box, and a quick link to browse the Lucide library.
* **Distraction-Free Master–Detail View:** Clicking a rule opens a focused editor (with step-by-step `Escape` key reversal back to your filtered search or full list), keeping large rulesets clutter-free on both desktop and mobile.

<img src="media/details2.png" alt="Dark theme rule list and filter" style="max-width: 100%; width: 200px; height: auto; border-radius: 8px;">
<img src="media/details.png" alt="Focused rule detail editor" style="max-width: 100%; width: 200px; height: auto; border-radius: 8px;">

---

## ⚡ Under the Hood: Built for Speed & Large Vaults

Legacy link-styling plugins often struggle in vaults with tens of thousands of notes due to repeated DOM queries, unthrottled `MutationObserver` loops, and heavy CSS snippet regeneration. **Re-Supercharged Links** was engineered from the ground up with mechanical sympathy for the V8 JavaScript engine and Chromium's rendering pipeline:

### 1. Zero-Allocation Flyweight Engine & Object Pools
Rules are atomized into lightweight runtime integer IDs and pre-compiled into composite classes (`scl-composite-...`) and shared CSS variables (`--scl-li-*` on `body`). During rule resolution and rendering, payloads reuse **static pre-allocated memory buffers**, eliminating Garbage Collection (GC) spikes while scrolling or switching themes.

### 2. Two-Tier O(1) Caching & Inverted Path Index
* **DOM Signature Barriers & Differential Updates:** Every processed DOM node receives a compact versioned signature (`ruleVersion|matchedIds|targetPath`). Unchanged nodes exit in **O(1)** time without touching the DOM, while updated nodes mutate CSS variables in-place to eliminate layout flicker.
* **LRU Metadata Cache with Inverted Path Indexing:** Extracted frontmatter, tags, and Dataview properties are flattened into prototype-less (`Object.create(null)`) lookup maps with a 32,768-entry LRU cache. When a file or folder is modified, renamed, or deleted, an inverted path index invalidates *only* the affected entries.

### 3. 1.5ms Time-Slicing & CodeMirror 6 Fast Paths
* **Ring-Buffer Frame Budgeting:** Reading Mode post-processing and DOM updates are routed through a circular `DOMMutationBatcher` with atomic `TFile` evaluation capped at a **1.5 ms frame budget**, keeping typing and scrolling smooth at 60/120 Hz.
* **Packed Integer Range Keys & Scoped Observers:** CodeMirror 6 Live Preview tracks syntax tree ranges using 53-bit packed integers (`Set<number>`) with line boundary caching to prevent transient string allocations, while popup observers target only active modal/suggestion containers.

### 📊 Large Vault Telemetry Benchmarks
Built-in diagnostic commands (`Print styling performance telemetry report`) measure actual node evaluations and main-thread `performance.now()` execution times across active workspace cycles:

| Workload Scenario | Total Nodes Evaluated | O(1) Barrier Skip Rate | Metadata Cache Hit Rate | Frame Time (Avg / Max) |
| :--- | :--- | :--- | :--- | :--- |
| **Normal Navigation & Scrolling** | 47,036 | 44.9% (21,120 exits) | 93.4% | **1.19 ms** / **2.40 ms** |
| **Full Light/Dark Theme Switch** | 68,335 | 42.9% (29,305 exits) | 93.7% | **2.01 ms** / **4.30 ms** |

---

## 🔌 External Plugin Integration API

Re-Supercharged Links exposes a zero-allocation batch API (`prepareBatchForExternal`) designed for external plugins (such as graph views, canvas tools, or custom dashboards) that need to pre-warm metadata caches and resolve link styles across large sets of files without blocking the main thread.

### What It Does
* **Pre-warms Metadata Cache:** Populates the internal `attrCycleCache` for every target `TFile` in a single pass.
* **Zero-Allocation Evaluation:** Evaluates active style rules and icon deduplication against visible link text, writing results into a static, pre-allocated memory buffer (`PreAllocatedPresentation`) with zero heap allocations.
* **Frame-Budgeted Execution:** Automatically yields to `requestAnimationFrame` whenever processing exceeds the frame budget (`budgetMs`, default `5ms`), keeping Obsidian responsive even when processing thousands of items.

### Usage Example (Strict TypeScript, No `any`)

```typescript
import { App, TFile } from "obsidian";

interface SCLPresentationPool {
	readonly hasMatch: boolean;
	readonly signature: string;
	readonly color: string;
	readonly backgroundColor: string;
	readonly classesCount: number;
	readonly stylesCount: number;
	readonly classes: readonly string[];
	readonly styleKeys: readonly string[];
	readonly styleValues: readonly string[];
}

interface ResuperchargedLinksAPI {
	applyPoolToLink(link: HTMLElement, pool: SCLPresentationPool): void;
	flyweightEngine?: {
		prepareBatchForExternal<T>(
			items: Iterable<T>,
			getFile: (item: T) => TFile,
			getVisibleText: (item: T) => string,
			onItemPrepared: (item: T, pool: SCLPresentationPool) => void,
			budgetMs?: number
		): Promise<void>;
	};
}

interface AppWithPlugins extends App {
	plugins?: {
		plugins?: Record<string, unknown>;
	};
}

// Access the active Re-Supercharged Links instance safely without `any`
const rawPlugin = (this.app as AppWithPlugins).plugins?.plugins?.["re-supercharged-links"] ?? null;
const sclPlugin = rawPlugin as ResuperchargedLinksAPI | null;

if (sclPlugin?.flyweightEngine) {
	await sclPlugin.flyweightEngine.prepareBatchForExternal(
		myLinkItems,                           // Any Iterable<T>
		(item) => item.targetFile,             // Extractor returning TFile
		(item) => item.displayText,            // Extractor returning visible label string
		(item, pool) => {
			// IMPORTANT: `pool` is a shared static buffer mutated on each iteration.
			// Consume or apply it synchronously inside this callback!
			if (pool.hasMatch) {
				// Option A: Apply directly to a DOM element
				// sclPlugin.applyPoolToLink(item.domEl, pool);

				// Option B: Read resolved properties for custom rendering (e.g., Canvas/WebGL)
				const textColor = pool.color;
				const bgColor = pool.backgroundColor;
			}
		},
		5 // Optional frame budget in ms (defaults to 5ms)
	);
}
```

---

## 🤝 Acknowledgments & Development Note

* **Conceptual Foundation:** Inspired by the original [Supercharged Links](https://github.com) community plugin.
* **License:** Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.

This plugin started as a mission to bring the beloved Supercharged Links workflow up to modern Obsidian standards—and quickly turned into a deep rabbit hole of V8 optimization, CodeMirror 6 internals, and multi-window DOM archaeology.

While AI sparring partners helped bounce ideas along the way, every single line of logic, edge case, cache invalidation path, and pop-out window quirk was thoroughly audited, benchmarked, and sweat-tested by hand until the frame times stayed well inside single-millisecond budgets.

If this plugin keeps your vault fast and looking sharp, please consider leaving a star ⭐!
