import { MODULE_ID, DEFAULT_REWARD_TABLE } from "../constants.mjs";
import { getRewardTable } from "../vouchers.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Janela (só GM) para editar as recompensas por nível. */
export class RewardTableConfig extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "zintharion-reward-table",
    tag: "form",
    classes: ["zintharion", "zin-config"],
    window: { title: "ZINTHARION.Rewards.Title", icon: "fa-solid fa-gift", resizable: true },
    position: { width: 680, height: 720 },
    form: { handler: RewardTableConfig.#onSubmit, closeOnSubmit: false, submitOnChange: false },
    actions: {
      addRow: RewardTableConfig.#onAddRow,
      removeRow: RewardTableConfig.#onRemoveRow,
      reset: RewardTableConfig.#onReset
    }
  };

  static PARTS = {
    form: { template: `modules/${MODULE_ID}/templates/reward-table.hbs`, scrollable: [".zin-scroll"] },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  #rows = null;

  #invalid = new Set();

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    this.#rows ??= getRewardTable().map(r => ({ ...r }));
    context.rows = this.#rows.map((r, index) => ({ ...r, index, invalid: this.#invalid.has(index) }));
    context.buttons = [{ type: "submit", icon: "fa-solid fa-floppy-disk", label: "ZINTHARION.Ranks.Save" }];
    return context;
  }

  #readForm() {
    for ( const input of this.element?.querySelectorAll("[data-field]") ?? [] ) {
      const row = this.#rows[Number(input.dataset.index)];
      if ( !row ) continue;
      const field = input.dataset.field;
      row[field] = field === "items" ? input.value.trim() : Number(input.value) || 0;
    }
  }

  #validate() {
    this.#invalid.clear();
    const seen = new Set();
    this.#rows.forEach((r, i) => {
      const bad = !Number.isInteger(r.level) || (r.level < 1) || seen.has(r.level) || (r.gold < 0) || (r.bonus < 0);
      seen.add(r.level);
      if ( bad ) this.#invalid.add(i);
    });
    return this.#invalid.size === 0;
  }

  static #onAddRow() {
    this.#readForm();
    this.#rows.push({ level: Math.max(0, ...this.#rows.map(r => r.level)) + 1, gold: 0, bonus: 0, items: "" });
    this.render();
  }

  static #onRemoveRow(_event, target) {
    this.#readForm();
    this.#rows.splice(Number(target.dataset.index), 1);
    this.#invalid.clear();
    this.render();
  }

  static #onReset() {
    this.#rows = DEFAULT_REWARD_TABLE.map(r => ({ ...r }));
    this.#invalid.clear();
    this.render();
  }

  static async #onSubmit() {
    this.#readForm();
    if ( !this.#validate() ) {
      ui.notifications.error("ZINTHARION.Rewards.Error", { localize: true });
      this.render();
      return;
    }
    await game.settings.set(MODULE_ID, "rewardTable", { rows: [...this.#rows].sort((a, b) => a.level - b.level) });
    ui.notifications.info("ZINTHARION.Rewards.Saved", { localize: true });
    this.close();
  }
}
