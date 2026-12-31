import { MODULE_ID } from "../constants.mjs";
import { getRank } from "../ranks.mjs";
import { addPlutoniumImportButton, addPlutoniumTabButtons } from "../compat/plutonium.mjs";
import { bindItemClicks, enhanceInventory, markItemUseIcons } from "./collapse.mjs";
import {
  bindDiary, flushDiary, onDiaryAdd, onDiaryCollapse, onDiaryDelete, onDiaryToggle, prepareDiaryContext
} from "./diary.mjs";
import { renderStorage } from "../storage.mjs";
import { renderVouchers } from "../vouchers.mjs";

const T = path => `modules/${MODULE_ID}/templates/sheet/${path}`;

/** Tamanho padrão da ficha (cabe numa tela 1080p com 125% de escala sem cobrir o mapa todo). */
const DEFAULT_SIZE = { width: 900, height: 720 };

/** Flag do usuário com o último tamanho da ficha Zintharion (separado do tamanho da ficha padrão do dnd5e). */
const SIZE_FLAG = "sheetSize";

/** Coluna de perícias aberta ou fechada (por navegador). */
const RAIL_KEY = `${MODULE_ID}.skillsRail`;

/**
 * Tamanho inicial: o último que a pessoa usou ou o padrão, sem passar do tamanho da tela.
 * @param {object} [position]  Posição pedida por quem abriu a ficha (tem prioridade).
 */
function initialPosition(position={}) {
  const saved = game.user?.getFlag(MODULE_ID, SIZE_FLAG) ?? {};
  const maxWidth = Math.max(620, window.innerWidth - 40);
  const maxHeight = Math.max(480, window.innerHeight - 40);
  return {
    width: Math.min(Number(saved.width) || DEFAULT_SIZE.width, maxWidth),
    height: Math.min(Number(saved.height) || DEFAULT_SIZE.height, maxHeight),
    ...position
  };
}

/** Guarda o tamanho da ficha depois que a pessoa redimensiona (só largura e altura). */
function saveSize({ width, height }={}) {
  if ( !Number.isFinite(width) || !Number.isFinite(height) ) return;
  const saved = game.user.getFlag(MODULE_ID, SIZE_FLAG) ?? {};
  if ( (saved.width === Math.round(width)) && (saved.height === Math.round(height)) ) return;
  game.user.setFlag(MODULE_ID, SIZE_FLAG, { width: Math.round(width), height: Math.round(height) })
    .catch(err => console.warn(`${MODULE_ID} | Tamanho da ficha`, err));
}

/**
 * Abre ou fecha a coluna de perícias.
 * @this {ApplicationV2}
 */
function onToggleSkills(event, target) {
  const closed = !this.element.classList.contains("zin-rail-closed");
  try { localStorage.setItem(RAIL_KEY, closed ? "closed" : "open"); } catch (err) { /* armazenamento indisponível */ }
  this.element.classList.toggle("zin-rail-closed", closed);
  target?.setAttribute("aria-pressed", String(!closed));
}

/** Abas sem a coluna de perícias. */
const NO_RAIL_TABS = new Set(["biography", "diary"]);

/**
 * Favoritos vazios: preenche de uma vez com as armas equipadas e as habilidades com usos limitados
 * (o que se usa toda hora em jogo). Depois a pessoa arruma como quiser, pelos favoritos do dnd5e.
 * @this {ApplicationV2}
 */
async function onFillFavorites() {
  const actor = this.actor;
  if ( !actor?.isOwner || !("favorites" in actor.system) ) return;
  const hasActivities = item => (item.system.activities?.size ?? 0) > 0;
  const picks = actor.items.filter(item => {
    if ( (item.type === "weapon") && item.system.equipped ) return true;
    // Habilidades de classe, espécie e talentos com usos por descanso (Fúria, Canalizar Divindade...).
    if ( item.type === "feat" ) return (Number(item.system.uses?.max) > 0) && hasActivities(item);
    return false;
  });
  if ( !picks.length ) {
    ui.notifications.info(game.i18n.localize("ZINTHARION.Sheet.FillFavoritesNone"));
    return;
  }
  const current = actor.system.favorites ?? [];
  let sort = current.reduce((max, f) => Math.max(max, f.sort ?? 0), 0);
  const added = picks
    .map(item => foundry.utils.buildRelativeUuid(item, actor))
    .filter(id => !actor.system.hasFavorite(id))
    .map(id => ({ type: "item", id, sort: (sort += CONST.SORT_INTEGER_DENSITY) }));
  await actor.update({ "system.favorites": [...current.map(f => ({ ...f })), ...added] });
}

function railClosed() {
  try { return localStorage.getItem(RAIL_KEY) === "closed"; } catch (err) { return false; }
}

/**
 * Cria a classe da ficha Zintharion. Precisa ser chamada depois do init do dnd5e,
 * porque estende a ficha de personagem do sistema.
 * @returns {typeof foundry.applications.api.ApplicationV2}
 */
export function createZintharionCharacterSheet() {
  const Base = dnd5e.applications.actor.CharacterActorSheet;

  return class ZintharionCharacterSheet extends Base {
    /** @override */
    static DEFAULT_OPTIONS = {
      classes: ["zintharion-layout"],
      position: { ...DEFAULT_SIZE },
      actions: {
        zinToggleSkills: onToggleSkills,
        zinDiaryAdd: onDiaryAdd,
        zinDiaryDelete: onDiaryDelete,
        zinDiaryToggle: onDiaryToggle,
        zinDiaryCollapse: onDiaryCollapse,
        zinFillFavorites: onFillFavorites
      }
    };

    /**
     * Partes da ficha: cabeçalho próprio + abas horizontais. As abas de conteúdo
     * continuam sendo as do dnd5e, então nenhuma função do sistema se perde.
     * @override
     */
    static PARTS = (() => {
      const base = foundry.utils.deepClone(Base.PARTS);
      const parts = {
        header: {
          template: T("header.hbs"),
          templates: [T("ability.hbs")]
        },
        tabs: {
          id: "tabs",
          classes: ["zin-tabs"],
          template: T("tabs.hbs")
        },
        // Coluna de perícias: fica ao lado de todas as abas (rolar sem trocar de aba).
        zinSkills: {
          container: { classes: ["main-content"], id: "main" },
          template: T("skills-rail.hbs")
        },
        // A antiga barra lateral vira a aba "Ficha" (favoritos, exaustão, morte).
        sidebar: {
          container: { classes: ["tab-body"], id: "tabs" },
          template: T("overview-tab.hbs"),
          templates: ["systems/dnd5e/templates/actors/character-sidebar.hbs"],
          scrollable: [""]
        }
      };
      for ( const [id, part] of Object.entries(base) ) {
        if ( ["header", "tabs", "sidebar", "abilityScores"].includes(id) ) continue;
        parts[id] = part;
        // Diário logo depois da Biografia.
        if ( id === "biography" ) parts.diary = {
          container: { classes: ["tab-body"], id: "tabs" },
          template: T("diary-tab.hbs"),
          scrollable: [".zin-diary-list"]
        };
      }
      return parts;
    })();

    /** @override */
    static TABS = [
      { tab: "sidebar", label: "ZINTHARION.Sheet.TabOverview", icon: "fas fa-scroll" },
      ...Base.TABS.flatMap(t => {
        if ( t.tab === "details" ) return [{ ...t, label: "ZINTHARION.Sheet.TabCharacter", icon: "fas fa-user-shield" }];
        if ( t.tab === "biography" ) return [t, { tab: "diary", label: "ZINTHARION.Diary.Tab", icon: "fas fa-book-open" }];
        // "Traços Especiais" encurtado para as abas caberem numa linha com a coluna de perícias.
        if ( t.tab === "specialTraits" ) return [{ ...t, label: "ZINTHARION.Sheet.TabTraits" }];
        return [t];
      })
    ];

    /** Abre no último tamanho usado (ou no padrão), nunca maior que a tela. */
    constructor(options={}) {
      options.position = initialPosition(options.position);
      super(options);
    }

    /**
     * O dnd5e grava o tamanho a cada mudança de posição, numa preferência compartilhada com a ficha padrão.
     * Aqui nada é gravado nessa hora: o Foundry também muda o tamanho sozinho (tela pequena, console aberto)
     * e isso não pode virar a preferência da pessoa.
     * @inheritDoc
     */
    _onPosition(position) {
      this._saveSheetPosition ??= () => {};
      super._onPosition(position);
    }

    /** Grava o tamanho só quando a pessoa arrasta o canto da janela. */
    async _onFirstRender(context, options) {
      await super._onFirstRender(context, options);
      bindItemClicks(this);
      const handle = this.element.querySelector(".window-resize-handle");
      handle?.addEventListener("pointerdown", () => {
        window.addEventListener("pointerup", () => setTimeout(() => saveSize(this.position), 50), { once: true });
      });
    }

    /** Abre na aba "Personagem", como na referência. */
    tabGroups = { primary: "details" };

    /** @inheritDoc */
    changeTab(tab, group, options) {
      super.changeTab(tab, group, options);
      if ( group === "primary" ) this.#markRailTab();
    }

    /** Biografia e Diário são de leitura e escrita: ali a coluna de perícias some e o texto ganha a largura. */
    #markRailTab() {
      this.element?.classList.toggle("zin-rail-off", NO_RAIL_TABS.has(this.tabGroups.primary));
    }

    /* -------------------------------------------- */

    /** Tira as abas verticais do sistema: aqui elas ficam na horizontal. */
    _initializeApplicationOptions(options) {
      const opts = super._initializeApplicationOptions(options);
      opts.classes = opts.classes.filter(c => c !== "vertical-tabs");
      return opts;
    }

    /* -------------------------------------------- */

    /** Diário: salva o que foi digitado e ainda não gravou antes de redesenhar ou fechar. */
    async _preRender(context, options) {
      await flushDiary(this).catch(err => console.warn(`${MODULE_ID} | Diário`, err));
      return super._preRender(context, options);
    }

    /** @inheritDoc */
    async _preClose(options) {
      await flushDiary(this).catch(err => console.warn(`${MODULE_ID} | Diário`, err));
      return super._preClose(options);
    }

    /* -------------------------------------------- */

    /** @inheritDoc */
    async _onRender(context, options) {
      // A aba "Ficha" reaproveita o bloco lateral do sistema só pelos favoritos.
      // O cartão antigo (retrato, vida, CA...) é removido do DOM: se ficasse, os campos
      // de vida apareceriam duas vezes no formulário e a ficha não salvaria.
      this.element.querySelectorAll(".zin-overview .sidebar > .card").forEach(el => el.remove());
      await super._onRender(context, options);
      const editMode = this._mode === (this.constructor.MODES?.EDIT ?? 2);
      this.element.classList.toggle("zin-mode-edit", editMode);
      // Traços (Constituição Robusta, bônus de iniciativa...) é ajuste raro: a aba só aparece no modo de edição.
      if ( !editMode && (this.tabGroups.primary === "specialTraits") ) this.changeTab("details", "primary");
      this.element.classList.toggle("zin-rail-closed", railClosed());
      this.#markRailTab();
      this.element.querySelector(".zin-skills-toggle")?.setAttribute("aria-pressed", String(!railClosed()));
      try { addPlutoniumImportButton(this); } catch (err) { console.warn(`${MODULE_ID} | Plutonium Import`, err); }
      try { renderStorage(this); } catch (err) { console.warn(`${MODULE_ID} | Inventário guardado`, err); }
      try { renderVouchers(this); } catch (err) { console.warn(`${MODULE_ID} | Vouchers`, err); }
      try {
        enhanceInventory(this);
        markItemUseIcons(this);
        addPlutoniumTabButtons(this);
        bindDiary(this);
      } catch (err) {
        console.warn(`${MODULE_ID} | Inventário/Diário`, err);
      }
    }

    /* -------------------------------------------- */

    /** @inheritDoc */
    async _preparePartContext(partId, context, options) {
      context = await super._preparePartContext(partId, context, options);
      if ( (partId === "header") && !this.actor.limited ) await this.#prepareZinHeader(context, options);
      if ( partId === "tabs" ) context.zinLogo = game.settings.get(MODULE_ID, "logoPath") || null;
      if ( partId === "diary" ) context.zinDiary = await prepareDiaryContext(this);
      if ( partId === "zinSkills" ) {
        try { this.#prepareZinSkills(context); } catch (err) { console.warn(`${MODULE_ID} | Perícias`, err); }
      }
      if ( (partId === "sidebar") && !this.actor.limited ) {
        try { this.#prepareZinOverview(context); } catch (err) { console.warn(`${MODULE_ID} | Aba Ficha`, err); }
      }
      return context;
    }

    /* -------------------------------------------- */

    /**
     * Coluna de perícias: mesmos dados da aba Personagem do dnd5e (total, passiva, proficiência).
     * As ferramentas só aparecem se o personagem tiver alguma.
     * @param {object} context
     */
    #prepareZinSkills(context) {
      if ( this.actor.limited ) return;
      const PROF = { 0: "none", 0.5: "half", 1: "full", 2: "expert" };
      const map = entry => ({
        key: entry.key,
        label: entry.label,
        abbreviation: entry.abbreviation,
        total: entry.total,
        passive: entry.passive,
        prof: PROF[entry.prof?.multiplier ?? entry.value] ?? "none",
        hover: entry.hover ? game.i18n.localize(entry.hover) : "",
        reference: entry.reference
      });
      context.zinSkills = this._prepareSkillsTools(context, "skills").map(map);
      context.zinTools = this._prepareSkillsTools(context, "tools").map(map);
    }

    /* -------------------------------------------- */

    /**
     * Aba "Ficha": espaços de magia (clicáveis, como na aba Magias), testes passivos e sentidos.
     * Usa os mesmos cálculos e rótulos do dnd5e para os números baterem com as outras abas.
     * @param {object} context
     */
    #prepareZinOverview(context) {
      const actor = this.actor;
      const system = actor.system;
      const ordinal = new Intl.PluralRules(game.i18n.lang, { type: "ordinal" });

      const slots = [];
      const seen = new Set();
      for ( const spellcasting of Object.values(CONFIG.DND5E.spellcasting ?? {}) ) {
        if ( !spellcasting?.slots || (typeof spellcasting.getSpellSlotKey !== "function") ) continue;
        for ( const level of spellcasting.getAvailableLevels?.(actor) ?? [] ) {
          const key = spellcasting.getSpellSlotKey(level);
          if ( !level || !key || seen.has(key) ) continue;
          seen.add(key);
          const data = foundry.utils.getProperty(system.spells ?? {}, key);
          if ( !data ) continue;
          const max = data.override ?? data.max ?? 0;
          const value = data.value ?? 0;
          if ( !max && !value ) continue;
          const pips = Array.fromRange(Math.max(max, value), 1).map(n => {
            const filled = value >= n;
            const temp = n > max;
            const label = temp ? game.i18n.localize("DND5E.SpellSlotTemporary")
              : filled ? game.i18n.format(`DND5E.SpellSlotN.${ordinal.select(n)}`, { n })
                : game.i18n.localize("DND5E.SpellSlotExpended");
            const classes = ["pip"];
            if ( filled ) classes.push("filled");
            if ( temp ) classes.push("tmp");
            return { n, filled, label, classes: classes.join(" ") };
          });
          slots.push({
            key, value, max, pips,
            label: spellcasting.getLabel?.({ level, format: "short" }) || key,
            prop: `system.spells.${key}.value`
          });
        }
      }
      context.zinSlots = slots;

      // Morte: só quando importa (vida zerada, marcas feitas) ou no modo de edição, para configurar.
      const hp = system.attributes?.hp ?? {};
      const death = system.attributes?.death ?? {};
      context.zinShowDeath = !!context.editable || (Number(hp.value) <= 0 && Number(hp.max) > 0)
        || (Number(death.success) > 0) || (Number(death.failure) > 0);
      context.zinCanFillFavorites = actor.isOwner && ("favorites" in system) && !(system.favorites?.length);

      const formatLength = dnd5e.utils?.formatLength;
      const units = system.attributes?.senses?.units;
      context.zinPassives = ["prc", "ins", "inv"].filter(k => system.skills?.[k]).map(k => ({
        key: k,
        label: CONFIG.DND5E.skills[k]?.label ?? k,
        value: system.skills[k].passive
      }));
      context.zinSenses = (this._prepareSenses?.(context) ?? []).map(({ label, value }) => ({
        label,
        value: value ? (formatLength ? formatLength(value, units) : `${value} ${units ?? ""}`.trim()) : null
      }));
    }

    /* -------------------------------------------- */

    /**
     * Junta no cabeçalho o que antes ficava na barra lateral e nos atributos.
     * @param {object} context
     * @param {object} options
     */
    async #prepareZinHeader(context, options) {
      // Retrato, velocidade, exaustão e morte (mesmos dados da barra lateral do sistema).
      await this._prepareSidebarContext(context, options);

      const actor = this.actor;
      const system = actor.system;
      const level = system.details?.level ?? 0;

      context.zinAbilities = this._prepareAbilities(context).map(a => ({
        ...a,
        proficientSave: (a.proficient ?? 0) > 0
      }));

      // Linha de detalhes: classe, espécie, antecedente, tendência, deslocamento, sentidos.
      const bits = [];
      const species = actor.items.find(i => i.type === "race");
      const background = actor.items.find(i => i.type === "background");
      if ( species ) bits.push(species.name);
      if ( background ) bits.push(background.name);
      if ( system.details?.alignment ) bits.push(system.details.alignment);
      context.zinDetails = bits;

      const movement = [];
      for ( const [key, cfg] of Object.entries(CONFIG.DND5E.movementTypes ?? {}) ) {
        if ( cfg.hidden ) continue;
        const value = system.attributes?.movement?.speeds?.[key] ?? system.attributes?.movement?.[key];
        if ( value ) movement.push({ label: cfg.label, value, units: system.attributes.movement.units ?? "" });
      }
      context.zinMovement = movement;

      const rank = getRank(level);
      context.zinRank = rank;
      context.zinShowRank = game.settings.get(MODULE_ID, "showRank") && !!rank;
      context.zinRankTooltip = rank ? game.i18n.format("ZINTHARION.Sheet.Rank", { rank: rank.rank }) : "";
      context.zinLevel = level;
      // O url() vai numa variável CSS: caminho relativo seria lido a partir da pasta do CSS (404).
      const art = context.portrait?.src ?? actor.img ?? "";
      context.zinHeaderArt = (art && !/^([a-z][a-z0-9+.-]*:|\/)/i.test(art)) ? foundry.utils.getRoute(art) : art;
      // Só mostra a CD se a ficha tiver atributo de conjuração (sem classe conjuradora sairia "CD 9 ()").
      context.zinSpellDC = system.attributes?.spellcasting ? (system.attributes?.spell?.dc ?? null) : null;
      context.zinSpellAbility = CONFIG.DND5E.abilities[system.attributes?.spellcasting]?.abbreviation ?? "";
    }
  };
}
