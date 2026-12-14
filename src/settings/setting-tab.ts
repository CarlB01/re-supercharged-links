import { App, debounce, PluginSettingTab, SettingDefinitionItem, Setting, SettingGroupItem, setIcon, Notice, WorkspaceLeaf, MarkdownView } from "obsidian";
import { CSSLink } from "../types/css-link";
import { clearColorHistory, createColorCapsule } from "./components/color-row-factory";
import { getRuleDetailItems } from "./components/detail-rows-factory";
import { renderRuleSentence } from "./components/rule-renderer";
import { moveRule } from "./components/rule-order-engine";
import { cleanRuleValue, cleanSearchQuery, isPureAlphanumeric, parseControlValueKey } from "../utils/shared-utils";
import { sanitizeRule } from "../engine/selector-compiler";
import { purgeAndResetAllTabHeaders, updateVisibleLinks } from "../rendering/workspace-renderer";
import ResuperchargedLinks from "../core/main";
import { EDITABLE_PROPERTIES } from "./settings-constants";
import { applyStylesAndAttributesToLink } from "../rendering/dom-writer";

type MyGroupItems = SettingDefinitionItem | { render: (setting: Setting) => void };

export default class SCLSettingTab extends PluginSettingTab {
	public plugin: ResuperchargedLinks;
	private readonly debouncedGenerate: () => void;
	private readonly debouncedSaveSettings: () => void;
	private rulesSearchQuery = "";
	private styleCompileScheduled = false;

	public activeEditIndex: number | null = null;
	public shouldFocusValueField = false;

	constructor(app: App, plugin: ResuperchargedLinks) {
		super(app, plugin);
		this.plugin = plugin;
		this.debouncedGenerate = debounce(() => { void this._generateSnippet(); }, 300, true);
		this.debouncedSaveSettings = debounce(() => { void this.plugin.saveSettings(); }, 180, true);

		void this._generateSnippet();
		this.registerRowClickHandler();
	}

	public hide(): void {
		clearColorHistory();
		void this.plugin.saveSettings();

		super.hide();
	}

	public refreshUI(): void { 
		this.update(); 
		this.schedulePaneStylesCompile();
	}

	private schedulePaneStylesCompile(): void {
		if (this.styleCompileScheduled) return;
		this.styleCompileScheduled = true;

		window.requestAnimationFrame((): void => {
			this.styleCompileScheduled = false;
			this.compilePaneStyles();
		});
	}

	override getControlValue(key: string): unknown {
		if (key === "scl_rules_search") return this.rulesSearchQuery;
		if (key === "enableTagChips") return this.plugin.settings.enableTagChips;
		if (key === "enableFolderNotes") return this.plugin.settings.enableFolderNotes;
		if (key === "getFromInlineField") return this.plugin.settings.getFromInlineField;

		if (key.startsWith("scl_")) {
			const { prop, uid: runtimeUid } = parseControlValueKey(key);
			const targetIdx: number = parseInt(runtimeUid, 10);
			
			if (!isNaN(targetIdx)) {
				const selectors: CSSLink[] = this.plugin.settings.selectors ?? [];
				const selector: CSSLink | null = selectors[targetIdx] ?? null;
				if (selector !== null && prop.length > 0 && EDITABLE_PROPERTIES.has(prop)) {
					const ruleProxy = selector as unknown as Record<string, unknown>;
					return ruleProxy[prop] ?? null;
				}
			}
		}
		return null;
	}

	override async setControlValue(key: string, value: unknown, silent = false): Promise<void> {
		if (key === "scl_rules_search") {
			this.handleSearchQuery(value);
		} else if (key.startsWith("scl_")) {
			this.handleRuleFieldUpdate(key, value);
		} else {
				this.handleGlobalSettingUpdate(key, value);
				if (key === "enableTagChips" || key === "enableFolderNotes" || key === "getFromInlineField") {
						this.plugin.cacheManager.bumpRuleConfigVersion();
						if (key === "enableFolderNotes") {
								document.body.toggleClass("scl-enable-folder-notes", Boolean(this.plugin.settings.enableFolderNotes));
						}
				}
		}

		await this.applyRuleMutationRefresh(silent);
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		const definitions: SettingDefinitionItem[] = [];
		const selectors: CSSLink[] = this.plugin.settings.selectors ?? [];

		// 🔒 FOKUSERT DETALJMODUS: Tydelig "← All rules"-knapp som ikke kolliderer med iOS-toppmenyens "<"
		if (this.activeEditIndex !== null) {
			const activeSelector: CSSLink | null = selectors[this.activeEditIndex] ?? null;

			if (activeSelector !== null) {
				const editIndex: number = this.activeEditIndex;
				const detailGroupItems: MyGroupItems[] = [
					{
						render: (setting: Setting): void => {
							setting.settingEl.className = "setting-item scl-back-row";
							setting.setName("Edit style rule").setDesc("Changes are saved and applied automatically.");
							setting.addButton((btn): void => {
								btn.setIcon("arrow-left")
									.setTooltip("Back to all rules")
									.onClick((): void => {
										clearColorHistory();
										this.activeEditIndex = null;
										this.refreshUI();
									});
							});
						}
					},
					{
						render: (setting: Setting): void => this.renderRuleRow(setting, activeSelector, editIndex, selectors, true)
					},
					...(getRuleDetailItems(this, activeSelector, editIndex, selectors) as MyGroupItems[])
				];

				definitions.push({
					type: "group",
					items: detailGroupItems as unknown as SettingGroupItem<string>[]
				});

				return definitions;
			}

			this.activeEditIndex = null;
		}

		// 📋 OVERSIKTSMODUS: Søk, opprett og liste over alle regler
		const filteredSelectors: CSSLink[] = this.getFilteredSelectors(selectors);
		const existingRuleItems: MyGroupItems[] = [];

		filteredSelectors.forEach((selector: CSSLink): void => {
			const index: number = selectors.indexOf(selector);
			existingRuleItems.push({
				render: (setting: Setting): void => this.renderRuleRow(setting, selector, index, selectors, false)
			});
		});

		let createBtnEl: HTMLButtonElement | null = null;

		const findExactTagMatches = (rawQuery: string): number[] => {
			const trimmed: string = rawQuery.trim().replace(/^#/, "").toLowerCase();
			if (trimmed.length === 0) return [];

			const matchedIndices: number[] = [];
			const total: number = selectors.length;
			for (let i = 0; i < total; i++) {
				const s: CSSLink | null = selectors[i] ?? null;
				if (s !== null && s.type === "tag" && cleanRuleValue(s.value) === trimmed) {
					matchedIndices.push(i);
				}
			}
			return matchedIndices;
		};

		const syncCreateButtonState = (rawQuery: string): void => {
			if (createBtnEl === null) return;
			const trimmed: string = rawQuery.trim().replace(/^#/, "");
			const exactTagMatches: number[] = findExactTagMatches(rawQuery);

			createBtnEl.empty();

			if (exactTagMatches.length === 1) {
				setIcon(createBtnEl, "chevron-right");
				createBtnEl.setAttr("aria-label", `Go to existing rule "#${trimmed}"`);
				createBtnEl.addClass("mod-cta");
				return;
			}

			setIcon(createBtnEl, "plus");
			if (trimmed.length > 0 && exactTagMatches.length === 0) {
				createBtnEl.setAttr("aria-label", `Create new tag rule "#${trimmed}"`);
				createBtnEl.addClass("mod-cta");
			} else {
				createBtnEl.setAttr("aria-label", "Create new style rule");
				createBtnEl.removeClass("mod-cta");
			}
		};

		const executePrimaryAction = (): void => {
			const exactTagMatches: number[] = findExactTagMatches(this.rulesSearchQuery);
			if (exactTagMatches.length === 1) {
				const targetIndex: number | undefined = exactTagMatches[0];
				if (targetIndex !== undefined) {
					clearColorHistory();
					this.activeEditIndex = targetIndex;
					this.refreshUI();
					return;
				}
			}
			this.createNewRule(this.rulesSearchQuery);
		};

		const ruleItems: MyGroupItems[] = [
			{
				render: (setting: Setting): void => {
					setting.setName("Search or create").setDesc("Filter rules, jump to an existing tag, or create a new one.").settingEl.addClass("scl-search-row");
					setting.addSearch((cb): void => { 
						cb.setPlaceholder("Search or type tag...")
							.setValue(this.rulesSearchQuery)
							.onChange((value: string | null): void => { 
								this.rulesSearchQuery = value ?? ""; 
								syncCreateButtonState(this.rulesSearchQuery);
								this.refreshUI(); 
							});

						this.plugin.registerDomEvent(cb.inputEl, "keydown", (e: KeyboardEvent): void => {
							if (e.key === "Enter") {
								const trimmed: string = this.rulesSearchQuery.trim().replace(/^#/, "");
								if (trimmed.length > 0) {
									e.preventDefault();
									executePrimaryAction();
								}
							}
						});
					});

					setting.addButton((btn): void => {
						createBtnEl = btn.buttonEl;
						btn.onClick((): void => {
							executePrimaryAction();
						});
						syncCreateButtonState(this.rulesSearchQuery);
					});
				}
			},
			...(existingRuleItems.length > 0 ? existingRuleItems : [{ name: "No matching rules", desc: "Click + or press Enter to add this as a new tag rule." }])
		];

		definitions.push({ type: "group", heading: "Link Styling Rules", items: ruleItems as unknown as SettingGroupItem<string>[] });

		definitions.push({
			type: "group",
			heading: "Advanced Settings Overview",
			items: [{
				type: "page",
				name: "Advanced Settings",
				desc: "Configure global panels and triggers.",
				items: [
					{
						type: "group",
						heading: "General Configurations",
						items: [
								{ name: "Style tag chips (a.tag)", desc: "Apply Supercharged styles to tag chips in supported views.", control: { type: "toggle", key: "enableTagChips" } },
								{ name: "Folder notes", desc: "Mirror note styles onto matching parent folders (e.g. Folder/Folder.md), hide the duplicate file in the file explorer, and open it when clicking the folder name.", control: { type: "toggle", key: "enableFolderNotes" } },
								{ name: "Read inline fields", desc: "Enable Dataview inline field parsing.", control: { type: "toggle", key: "getFromInlineField" } }
						]
					}
				]
			}]
		});

		return definitions;
	}

	public compilePaneStyles(): void {

		this.plugin.cacheManager.clearAttrCycleCache();

		const selectors: CSSLink[] = this.plugin.settings?.selectors ?? [];
		const filteredSelectors = this.getFilteredSelectors(selectors);
		const filteredCount = filteredSelectors.length;

		for (let i = 0; i < filteredCount; i++) {
			const rule: CSSLink | null = filteredSelectors[i] ?? null;
			if (rule === null) continue;

			const masterIndex = selectors.indexOf(rule);
			if (masterIndex === -1) continue;

			const rowEl: HTMLElement | null = this.containerEl.querySelector<HTMLElement>(`.scl-main-rule-row[data-index="${masterIndex}"]`) ?? null;
			if (rowEl === null) continue;

			const noteEl: HTMLElement | null = rowEl.querySelector<HTMLElement>(`.internal-link`) ?? null;
			if (noteEl === null) continue;

			const rawValue: string = cleanRuleValue(rule.value);

			const mockProps: Record<string, string> = {
				path: `virtual://preview/${masterIndex}`
			};

			applyStylesAndAttributesToLink(noteEl, mockProps, this.plugin);

			if (rule.type === "tag") {
				const tagAnchor = rowEl.querySelector<HTMLElement>(".tag");
				if (tagAnchor !== null) {
					tagAnchor.setText(rawValue.length > 0 ? `#${rawValue}` : "#");
				}
			} else if (rule.type === "attribute") {
				const boldElements = rowEl.querySelectorAll("b");
				const attrName: string = rule.name || "empty";
				const boldCount = boldElements.length;
				
				for (let k = 0; k < boldCount; k++) {
					const bEl = boldElements[k];
					if (bEl instanceof HTMLElement) {
						if (k === 0) bEl.setText(attrName);
						if (k === 1) bEl.setText(rawValue.length > 0 ? rawValue : "empty");
					}
				}
			} else {
				const boldElement = rowEl.querySelector("b");
				if (boldElement instanceof HTMLElement) {
					boldElement.setText(rawValue.length > 0 ? rawValue : "empty");
				}
			}

			// 4. Synkroniser fargekapslene (badges) for raden
			const badgeContainer = rowEl.querySelector(".scl-badge-container");
			if (badgeContainer instanceof HTMLElement) {
				badgeContainer.empty();
				createColorCapsule(badgeContainer, rule.lightBgColor ?? "transparent", rule.lightColor ?? "", "Light mode", "var(--link-color)");
				createColorCapsule(badgeContainer, rule.darkBgColor ?? "transparent", rule.darkColor ?? "", "Dark mode", "var(--link-color)");
			}
		}
	}

	private registerRowClickHandler(): void {
		this.plugin.registerDomEvent(this.containerEl, "click", (e: MouseEvent): void => {
			const target: HTMLElement | null = (e.target as HTMLElement) ?? null;
			if (target === null) return;
			
			const clickedRow: HTMLElement | null = target.closest(".scl-clickable-row") ?? null;
			
			if (clickedRow === null || target.closest(".clickable-icon, button, input, select, .scl-bg-capsule, .scl-color-dot")) return;

			const dataIndexAttr = clickedRow.getAttribute("data-index");
			if (dataIndexAttr === null) return;
			
			const actualIndex: number = parseInt(dataIndexAttr, 10);
			if (isNaN(actualIndex)) return;

			clearColorHistory();

			this.activeEditIndex = this.activeEditIndex === actualIndex ? null : actualIndex;
			this.refreshUI();
		});

		this.plugin.registerDomEvent(window, "keydown", (e: KeyboardEvent): void => {
			if (e.key !== "Escape" || !this.containerEl.isShown()) return;
			if (document.querySelector(".suggestion-container") !== null) return;

			// Trinn 1: Lukk detaljvisning, og flytt fokus tilbake til søkefeltet hvis det har tekst
			if (this.activeEditIndex !== null) {
				e.preventDefault();
				e.stopPropagation();
				e.stopImmediatePropagation();
				clearColorHistory();
				this.activeEditIndex = null;
				this.refreshUI();

				if (this.rulesSearchQuery.length > 0) {
					window.requestAnimationFrame((): void => {
						const searchInput = this.containerEl.querySelector<HTMLInputElement>('.scl-search-row input[type="search"]');
						if (searchInput !== null) {
							searchInput.focus();
							const len: number = searchInput.value.length;
							searchInput.setSelectionRange(len, len);
						}
					});
				}
				return;
			}

			// Trinn 2: Tøm aktivt søkefelt og vis hele regelsamlingen
			if (this.rulesSearchQuery.length > 0) {
				e.preventDefault();
				e.stopPropagation();
				e.stopImmediatePropagation();
				this.rulesSearchQuery = "";
				this.refreshUI();
			}
		}, true);

	}

	public _generateSnippet(): void {

		if (typeof purgeAndResetAllTabHeaders === "function") {
			purgeAndResetAllTabHeaders(this.app, this.plugin);
		}
		
		// Flush the lifecycle attribute caches clean to force a complete text regeneration
		this.plugin.cacheManager.clearAttrCycleCache();

		// Sweep and rebuild all currently visible links via the reconciler engine
		updateVisibleLinks(this.app, this.plugin);
		
		// Iterates through all open workspace leaves and forces a native structural view rebuild.
		// This forces Obsidian's MarkdownPostProcessor to re-run instantly over Reading Mode documents,
		// rendering your fresh icon configurations in real-time without requiring a file close/re-open.
		this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
			if (leaf.view instanceof MarkdownView) {
				if (typeof leaf.rebuildView === "function") {
					void leaf.rebuildView();
				}
			}
		});

		window.requestAnimationFrame((): void => {
			this.compilePaneStyles();
		});
	}

	private getFilteredSelectors(selectors: CSSLink[]): CSSLink[] {
		const q: string = cleanSearchQuery(this.rulesSearchQuery);
		if (q.length === 0) return selectors;
		return selectors.filter((s: CSSLink): boolean => {
			return [s.type ?? "", s.name ?? "", s.value ?? "", s.iconBefore ?? "", s.iconAfter ?? ""]
				.join(" ")
				.toLowerCase()
				.includes(q);
		});
	}

	private renderRuleBadges(setting: Setting, selector: CSSLink): void {
		const badgeContainer: HTMLElement = setting.controlEl.createSpan({ cls: "scl-badge-container" });
		createColorCapsule(badgeContainer, selector.lightBgColor ?? "transparent", selector.lightColor ?? "", "Light mode", "var(--link-color)");
		createColorCapsule(badgeContainer, selector.darkBgColor ?? "transparent", selector.darkColor ?? "", "Dark mode", "var(--link-color)");
	}

	private renderReorderGrip(setting: Setting, index: number, selectors: CSSLink[]): void {
		// ⚡ SØKESIKRING: Sjekk om brukeren filtrerer listen akkurat nå
		const isFiltering = this.rulesSearchQuery.trim().length > 0;

		// Hvis søk er aktivt, legger vi på en 'is-disabled' klasse på containeren
		const wrap: HTMLElement = setting.controlEl.createDiv({ 
			cls: isFiltering ? "scl-reorder-inline is-disabled" : "scl-reorder-inline" 
		});

		const grip: HTMLElement = wrap.createEl("button", {
			cls: "clickable-icon extra-setting-button mod-drag-handle scl-grip-btn",
			attr: { 
				"aria-label": isFiltering ? "Reorder (disabled during search)" : "Reorder (tap: down, long-press/Shift: up)", 
				type: "button" 
			}
		});

		setIcon(grip, "grip-vertical");

		if (isFiltering) {
				grip.setAttribute("disabled", "true");
				return; 
		}

		let longPressTriggered = false;

		const moveBy = (direction: number): void => {
			const targetIndex: number = index + direction;
			if (targetIndex < 0 || targetIndex >= selectors.length) return;

			clearColorHistory();

			void moveRule(this.plugin, selectors, index, direction, {
				activeEditIndex: this.activeEditIndex,
				setActiveEditIndex: (next: number | null): void => {
					this.activeEditIndex = next;
				},
				onAfterMove: (): void => {
					this._generateSnippet();
					this.refreshUI();
				},
				onAnimate: null
			});
		};

		const onLongPress = debounce((): void => {
			longPressTriggered = true;
			moveBy(-1);
		}, 380, true);

		const cancelLongPress = (): void => {
			onLongPress.cancel();
		};

		this.plugin.registerDomEvent(grip, "pointerup", cancelLongPress);
		this.plugin.registerDomEvent(grip, "pointercancel", cancelLongPress);
		this.plugin.registerDomEvent(grip, "pointerleave", cancelLongPress);

		this.plugin.registerDomEvent(grip, "pointerdown", (e: PointerEvent): void => {
			if (e.pointerType === "touch") {
				longPressTriggered = false;
				onLongPress();
			}
		});

		this.plugin.registerDomEvent(grip, "click", (e: MouseEvent): void => {
			e.preventDefault();
			e.stopPropagation();

			if (longPressTriggered) {
				longPressTriggered = false;
				return;
			}

			moveBy(e.shiftKey ? -1 : 1);
		});
	}

	private renderRuleRow(setting: Setting, selector: CSSLink, index: number, selectors: CSSLink[], isEditing: boolean): void {
		setting.settingEl.className = "setting-item scl-clickable-row scl-main-rule-row";
		if (isEditing) setting.settingEl.addClass("is-active");
		
		setting.settingEl.setAttribute("data-index", String(index));
		setting.nameEl.empty();
		setting.nameEl.addClass("markdown-rendered");
		
		renderRuleSentence(setting.nameEl, selector);

		this.renderRuleBadges(setting, selector);
		this.renderReorderGrip(setting, index, selectors);
		this.schedulePaneStylesCompile();
	}

	private generateUniqueColors(): { light: string; dark: string } {
		const hue: number = Math.floor(Math.random() * 360);
		const hslToHex = (h: number, s: number, l: number): string => {
			l /= 100;
			const a = (s * Math.min(l, 1 - l)) / 100;
			const f = (n: number): string => {
				const k: number = (n + h / 30) % 12;
				const color: number = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
				return Math.round(255 * color).toString(16).padStart(2, "0");
			};
			return `#${f(0)}${f(8)}${f(4)}`;
		};
		return { light: hslToHex(hue, 65, 35), dark: hslToHex(hue, 80, 75) };
	}

	private createNewRule(initialValue: string): void {
		const selectors: CSSLink[] = this.plugin.settings.selectors ?? [];
		const cleanVal: string = initialValue.trim().replace(/^#/, "");

		const newSelector: CSSLink = new CSSLink();
		newSelector.type = "tag";
		newSelector.value = cleanVal.length > 0 ? cleanVal : "new-tag";

		const generatedColors = this.generateUniqueColors();
		newSelector.lightColor = generatedColors.light;
		newSelector.darkColor = generatedColors.dark;
		newSelector.lightBgColor = "transparent";
		newSelector.darkBgColor = "transparent";

		this.rulesSearchQuery = "";

		selectors.push(newSelector);
		this.plugin.flyweightEngine.rebuildRuleEngine();
		void this.plugin.saveSettings();
		void this._generateSnippet();

		this.activeEditIndex = selectors.length - 1;
		this.shouldFocusValueField = true;
		this.refreshUI();
	}

	private handleSearchQuery(value: unknown): void { this.rulesSearchQuery = String(value ?? ""); this.refreshUI(); }

	private handleRuleFieldUpdate(key: string, value: unknown): void {
		const { prop, uid: runtimeUid } = parseControlValueKey(key);
		const targetIdx: number = parseInt(runtimeUid, 10);

		if (isNaN(targetIdx)) return;

		const selectors: CSSLink[] = this.plugin.settings.selectors ?? [];
		const selector: CSSLink | null = selectors[targetIdx] ?? null;

		if (selector !== null && prop.length > 0 && EDITABLE_PROPERTIES.has(prop)) {
			const ruleProxy: Record<string, unknown> = selector as unknown as Record<string, unknown>;

			let cleanValue: unknown = value === undefined || value === null ? "" : value;
			
			if (prop === "value" && typeof cleanValue === "string" && selector.type === "tag") {
				cleanValue = cleanValue.trim().replace(/^#/, "");
			}

			if (prop === "value" && selector.match === "contains" && typeof cleanValue === "string") {
				const token = cleanValue.trim();
				if (token.length > 0 && token.length < 2 && isPureAlphanumeric(token)) {
					new Notice("Contains value must be at least 2 characters for letters/numbers (symbols like @ are allowed).");
					return;
				}
				cleanValue = token;
			}

			ruleProxy[prop] = cleanValue;

			const sanitized: CSSLink = sanitizeRule(selector);
			selector.match = sanitized.match;
			selector.value = sanitized.value;
		}
	}

	private handleGlobalSettingUpdate(key: string, value: unknown): void {
		const settingsProxy = this.plugin.settings as unknown as Record<string, unknown>;
		settingsProxy[key] = value;
	}

	/**
	 * Synchronizes the entire post-mutation choreography after a rule field or global option change.
	 * Decouples state compilation, storage I/O lanes, and graphical layout updates safely.
	 */
	private async applyRuleMutationRefresh(silent: boolean): Promise<void> {
		this.plugin.flyweightEngine.rebuildRuleEngine();
	
		if (silent) {
			this.debouncedSaveSettings();
		} else {
			await this.plugin.saveSettings();
		}

		this.compilePaneStyles();

		this.debouncedGenerate();

		if (!silent) this.refreshUI();
	}

}
