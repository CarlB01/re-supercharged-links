import { Setting, SettingDefinitionItem, App, AbstractInputSuggest, TextComponent, getIconIds, setIcon, getIcon } from "obsidian";
import { CSSLink } from "../../types/css-link";
import { buildUnifiedColorRow, clearColorHistory } from "./color-row-factory";
import ResuperchargedLinks from "../../core/main";
import { DROPDOWN_OPTIONS, COLOR_ROW_CONFIGS } from "../settings-constants";
import { classifyIconToken } from "../../utils/shared-utils";

type MyGroupItems = SettingDefinitionItem | { render: (setting: Setting) => void };


export interface ISCLSettingTab {
	plugin: ResuperchargedLinks;
	app: App;
	activeEditIndex: number | null;
	shouldFocusValueField: boolean;
	setControlValue(key: string, value: unknown, silent?: boolean): void | Promise<void>;
	update(): void;
	containerEl: HTMLElement;
	compilePaneStyles(): void; 
	_generateSnippet(): void; 
}

/**
 * Autocomplete-forslag for Lucide-ikoner med live SVG-forhåndsvisning i nedtrekkslisten.
 */
class LucideIconSuggest extends AbstractInputSuggest<string> {
	private readonly inputEl: HTMLInputElement;
	private readonly onSelectCallback: (value: string) => void;

	constructor(app: App, textComponent: TextComponent, onSelectCallback: (value: string) => void) {
		super(app, textComponent.inputEl);
		this.inputEl = textComponent.inputEl;
		this.onSelectCallback = onSelectCallback;
	}

	public getSuggestions(query: string): string[] {
		const cleanQuery: string = query.trim().toLowerCase();
		if (cleanQuery.length === 0) return [];

		const allIcons: string[] = getIconIds();
		const matches: string[] = [];
		const total: number = allIcons.length;

		for (let i = 0; i < total; i++) {
			const iconId: string = allIcons[i] ?? "";
			if (iconId.length > 0 && iconId.toLowerCase().includes(cleanQuery)) {
				matches.push(iconId);
				if (matches.length >= 25) break; // Begrens til 25 for høy ytelse
			}
		}
		return matches;
	}

	public renderSuggestion(iconId: string, el: HTMLElement): void {
		el.addClass("scl-icon-suggestion-item");
		const previewSpan: HTMLSpanElement = el.createSpan({ cls: "scl-icon-suggestion-preview" });
		setIcon(previewSpan, iconId);
		el.createSpan({ text: iconId, cls: "scl-icon-suggestion-label" });
	}

	public selectSuggestion(iconId: string): void {
		this.inputEl.value = iconId;
		this.onSelectCallback(iconId);
		this.close();
	}
}

/**
 * Oppdaterer live forhåndsvisningsboksen ved siden av ikon-tekstfeltet.
 */
function updateIconPreviewBox(previewEl: HTMLElement, rawValue: string): void {
	previewEl.empty();
	previewEl.removeClass("is-valid-lucide", "is-emoji-or-text", "is-invalid-icon");

	const trimmed: string = rawValue.trim();
	const kind = classifyIconToken(trimmed);

	if (kind === "none") {
		previewEl.setAttr("aria-label", "No icon");
		return;
	}

	if (kind === "lucide") {
		setIcon(previewEl, trimmed);
		previewEl.addClass("is-valid-lucide");
		previewEl.setAttr("aria-label", `Lucide icon: ${trimmed}`);
		return;
	}

	if (kind === "emoji-or-text") {
		previewEl.setText(trimmed);
		previewEl.addClass("is-emoji-or-text");
		previewEl.setAttr("aria-label", "Custom character / emoji");
		return;
	}

	// Ugyldig Lucide-navn
	setIcon(previewEl, "help-circle");
	previewEl.addClass("is-invalid-icon");
	previewEl.setAttr("aria-label", "Unknown Lucide icon name");
}

/**
 * Bygger beskrivelse med klikkbar hurtiglenke til Lucide-biblioteket.
 */
function buildIconRowDescription(prefixText: string): DocumentFragment {
	const frag: DocumentFragment = document.createDocumentFragment();
	frag.appendText(`${prefixText} `);
	const link: HTMLAnchorElement = document.createElement("a");
	link.href = "https://lucide.dev";
	link.textContent = "Browse Lucide icons";
	link.target = "_blank";
	link.rel = "noopener noreferrer";
	frag.appendChild(link);
	return frag;
}

function createDetailRow(
	cls: string,
	name: string,
	desc: string,
	buildControl: (setting: Setting) => void
): MyGroupItems {
	return {
		render: (setting: Setting) => {
			setting.settingEl.className = `setting-item ${cls}`;
			setting.setName(name).setDesc(desc);
			buildControl(setting);
		}
	};
}

/**
 * Generates expanded sub-form control rows for a selected style rule.
 * 🔑 KEYBOARD IMMUNITY UPGRADE: Text inputs now save silently without triggering full UI redraws.
 * This completely banishes input freezing and cursor focus loss bugs.
 */
export function getRuleDetailItems(
	tab: ISCLSettingTab, 
	selector: CSSLink,
	index: number,
	selectors: CSSLink[]
): MyGroupItems[] {
	const rows: MyGroupItems[] = [];
	const triggerStylesUpdate = () => tab.compilePaneStyles();

	const applySilent = async (propName: string, value: string): Promise<void> => {
		await tab.setControlValue(`scl_${propName}_${index}`, value, true);
	};
	
	const applyLoud = async (propName: string, value: string): Promise<void> => {
		await tab.setControlValue(`scl_${propName}_${index}`, value, false);
	};


	// 1. Target Type Dropdown:
	rows.push(createDetailRow("scl-detail-row scl-row-type", "Match Target Type", "Select target metadata type.", (setting) => {
		setting.addDropdown((d) => {
			for (const [optKey, optVal] of Object.entries(DROPDOWN_OPTIONS.type)) {
				d.addOption(optKey, optVal);
			}
			d.setValue(selector.type || "tag");
			d.onChange(async (v) => { 
				if (v === "tag" || v === "attribute" || v === "path") { 
					const isDefaultValue = !selector.value || selector.value === "new-tag" || selector.value === "new-attribute" || selector.value === "new-path";
            
					if (isDefaultValue) {
						let defaultValue = "new-tag";
						if (v === "attribute") defaultValue = "new-attribute";
						if (v === "path") defaultValue = "new-path";
						
						selector.value = defaultValue;
						await tab.setControlValue(`scl_value_${index}`, defaultValue, true);
					}
					await applyLoud("type", v);
				} 
			});
		});
	}));

	// 2. Attribute Key Name Row (Only visible if type is attribute)
	if (selector.type === "attribute") {
		rows.push(createDetailRow("scl-detail-row scl-row-attrname", "Key name (attributes only)", "Frontmatter key to read.", (setting) => {
			setting.addText((t) => t.setPlaceholder("status").setValue(selector.name || "").onChange(async (v) => { 
				await applySilent("name", v);
			}));
		}));
	}

	// 3. Keyword Value Row
	const currentType: string = selector.type ?? "tag";
	const placeholderValue: string = (() => {
		if (currentType === "tag") return "todo";
		if (currentType === "attribute") return "active-value";
		if (currentType === "path") return "folder/note-name";
		return "keyword";
	})();

	rows.push(createDetailRow("scl-detail-row scl-row-value", "Value to match", "Trigger keyword.", (setting) => {
		setting.addText((t) => {
			t.setPlaceholder(placeholderValue)
				.setValue(selector.value || "")
				.onChange(async (v: string) => { 
					await applySilent("value", v);
				});

			if (tab.shouldFocusValueField) {
				tab.shouldFocusValueField = false;
				window.requestAnimationFrame((): void => {
					t.inputEl.focus();
					// Plasser markøren helt på slutten av teksten du nettopp skrev inn (eller marker hvis default)
					const len: number = t.inputEl.value.length;
					if (t.inputEl.value === "new-tag") {
						t.inputEl.select();
					} else {
						t.inputEl.setSelectionRange(len, len);
					}
				});
			}
		});
	}));


	// 4. Prepend Icon Row
	rows.push({
		render: (setting: Setting): void => {
			setting.settingEl.className = "setting-item scl-detail-row scl-row-iconbefore";
			setting.setName("Prepend Icon").setDesc(buildIconRowDescription("Lucide name or emoji before link."));

			const previewBox: HTMLSpanElement = setting.controlEl.createSpan({ cls: "scl-icon-live-preview" });
			const initialBefore: string = selector.iconBefore ?? "";
			updateIconPreviewBox(previewBox, initialBefore);

			setting.addText((t: TextComponent): void => {
				t.setPlaceholder("star / ⭐")
					.setValue(initialBefore)
					.onChange(async (v: string): Promise<void> => {
						updateIconPreviewBox(previewBox, v);
						await applySilent("iconBefore", v);
					});

				new LucideIconSuggest(tab.app, t, (selectedIcon: string): void => {
					updateIconPreviewBox(previewBox, selectedIcon);
					void applySilent("iconBefore", selectedIcon);
				});
			});
		}
	});

	// 5. Append Icon Row
	rows.push({
		render: (setting: Setting): void => {
			setting.settingEl.className = "setting-item scl-detail-row scl-row-iconafter";
			setting.setName("Append Icon").setDesc(buildIconRowDescription("Lucide name or emoji after link."));

			const previewBox: HTMLSpanElement = setting.controlEl.createSpan({ cls: "scl-icon-live-preview" });
			const initialAfter: string = selector.iconAfter ?? "";
			updateIconPreviewBox(previewBox, initialAfter);

			setting.addText((t: TextComponent): void => {
				t.setPlaceholder("arrow-up-right / 🔗")
					.setValue(initialAfter)
					.onChange(async (v: string): Promise<void> => {
						updateIconPreviewBox(previewBox, v);
						await applySilent("iconAfter", v);
					});

				new LucideIconSuggest(tab.app, t, (selectedIcon: string): void => {
					updateIconPreviewBox(previewBox, selectedIcon);
					void applySilent("iconAfter", selectedIcon);
				});
			});
		}
	});

	// 6. Font Weight Row (Dropdowns are safe to refresh silently)
	rows.push(createDetailRow("scl-detail-row scl-row-weight", "Font Weight", "Choose font weight.", (setting) => {
		setting.addDropdown((d) => { 
			for (const [optKey, optVal] of Object.entries(DROPDOWN_OPTIONS.fontWeight)) {
				d.addOption(optKey, optVal);
			}
			d.setValue(selector.fontWeight || "normal"); 
			d.onChange(async (v) => { 
				if (v === "normal" || v === "lighter" || v === "bold") {
					await applySilent("fontWeight", v);
				}
			}); 
		});
	}));

	// 7. Font Style / Text Decoration Row
	rows.push(createDetailRow("scl-detail-row scl-row-style", "Font Style", "Choose text decoration.", (setting) => {
		setting.addDropdown((d) => { 
			for (const [optKey, optVal] of Object.entries(DROPDOWN_OPTIONS.fontStyle)) {
				d.addOption(optKey, optVal);
			}
			d.setValue(selector.fontStyle || "normal"); 
			d.onChange(async (v) => { 
				if (v === "normal" || v === "italic" || v === "underline" || v === "line-through") {
					await applySilent("fontStyle", v);
				}
			}); 
		});
	}));

	// 8. Border Toggle Row
	rows.push(createDetailRow("scl-detail-row scl-row-border", "Show border", "Draw a border around the link using the text color.", (setting) => {
		setting.addToggle((t) => {
			t.setValue(Boolean(selector.hasBorder));
			t.onChange(async (v: boolean) => {
				await tab.setControlValue(`scl_hasBorder_${index}`, v, true);
			});
		});
	}));

	for (const c of COLOR_ROW_CONFIGS) {
		const pickerClass = c.isBg ? "scl-bg-picker-row" : "scl-text-picker-row";
		rows.push(createDetailRow(`mod-toggle scl-color-row ${pickerClass} ${c.cls}`, c.name, c.desc, (setting) => {
			buildUnifiedColorRow({ 
				setting, 
				plugin: tab.plugin, 
				selector, 
				propKey: c.key, 
				modeName: c.name.replace(" Color", "").replace(" Background", "") + " mode",
				fallbackColor: c.fallback, 
				isBackground: c.isBg, 
				setControlValue: async (k, v, s) => { await tab.setControlValue(k, v, s); }, 
				refreshUI: () => { triggerStylesUpdate(); }, // 🔑 Only refresh preview styles contextually
				index 
			});
		}));
	}

	// 12. Delete Style Row
	rows.push(createDetailRow("scl-detail-row scl-row-delete", "Delete style", "Permanently remove this style rule.", (setting) => {
		setting.addButton((btn) => { 
			btn.setIcon("trash").setTooltip("Delete style").onClick(async () => { 
				clearColorHistory();
				
				const masterIndex: number = selectors.indexOf(selector);
				if (masterIndex !== -1) {
					selectors.splice(masterIndex, 1);
				}

				tab.activeEditIndex = null;

				tab.plugin.flyweightEngine.rebuildRuleEngine();
				await tab.plugin.saveSettings();

				tab._generateSnippet();
				tab.update();
			}); 
			btn.buttonEl.addClass("mod-warning"); 
		});
	}));
	
	return rows;
}
