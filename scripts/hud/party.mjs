/**
 * Painel "Grupo" (Mestre): os personagens dos jogadores numa janela só, para consultar no meio
 * da cena sem abrir ficha por ficha. Vida, CA, percepções passivas, CD de magia, condições,
 * concentração e exaustão, atualizando sozinho. No rodapé, pedir um teste para o grupo no chat.
 */
import { MODULE_ID } from "../constants.mjs";
import { ACCESS_HOOK, isOpenForAll, isStorageOpen, setStorageFor, setStorageForAll } from "../storage.mjs";
import { VoucherApp } from "../vouchers.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const t = (key, data) => (data ? game.i18n.format(`ZINTHARION.Party.${key}`, data) : game.i18n.localize(`ZINTHARION.Party.${key}`));
const glyphUrl = name => foundry.utils.getRoute(`modules/${MODULE_ID}/assets/glyphs/${name}.png`);

/**
 * Personagens com dono jogador. Se nenhum jogador é dono de personagem ainda (mundo em preparo),
 * mostra todos os personagens, com um aviso.
 */
function partyActors() {
  const all = game.actors.filter(a => a.type === "character").sort((a, b) => a.name.localeCompare(b.name));
  const owned = all.filter(a => a.hasPlayerOwner);
  return owned.length ? { actors: owned, fallback: false } : { actors: all, fallback: all.length > 0 };
}

function hpTone(pct, value) {
  if ( value <= 0 ) return "down";
  if ( pct <= 25 ) return "bad";
  if ( pct <= 50 ) return "hurt";
  return "ok";
}

function rowFor(actor) {
  const sys = actor.system;
  const hp = sys.attributes?.hp ?? {};
  // Ficha ainda sem vida máxima (sem classe): não conta como caído.
  const blank = !(Number(hp.max) > 0);
  const max = Math.max(1, Number(hp.max) || 1);
  const value = Math.max(0, Number(hp.value) || 0);
  const pct = Math.min(100, Math.round((value / max) * 100));
  const classes = actor.items.filter(i => i.type === "class")
    .map(c => `${c.name} ${c.system.levels ?? ""}`.trim()).join(" / ");
  const casts = Object.keys(sys.attributes?.spellcasting ?? {}).length
    || actor.items.some(i => (i.type === "class") && i.system.spellcasting?.progression && (i.system.spellcasting.progression !== "none"));
  const statuses = [...(actor.statuses ?? [])]
    .filter(id => !["concentrating", "exhaustion"].includes(id))
    .map(id => CONFIG.statusEffects.find(s => s.id === id))
    .filter(Boolean)
    .map(s => ({ img: s.img, label: game.i18n.localize(s.name) }));
  const death = sys.attributes?.death ?? {};
  return {
    id: actor.id,
    name: actor.name,
    img: actor.img || "icons/svg/mystery-man.svg",
    subtitle: classes,
    owners: game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")).map(u => u.name).join(", "),
    hp: { value, max, temp: Number(hp.temp) || 0, pct, tone: blank ? "blank" : hpTone(pct, value), blank },
    down: !blank && (value <= 0),
    death: (!blank && (value <= 0)) ? { success: Number(death.success) || 0, failure: Number(death.failure) || 0 } : null,
    ac: sys.attributes?.ac?.value ?? "—",
    passives: ["prc", "ins", "inv"].map(key => ({
      key,
      label: CONFIG.DND5E.skills[key]?.label ?? key,
      value: sys.skills?.[key]?.passive ?? "—"
    })),
    spellDc: casts ? (sys.attributes?.spell?.dc ?? null) : null,
    concentration: actor.concentration?.effects?.size ?? 0,
    exhaustion: Number(sys.attributes?.exhaustion) || 0,
    inspiration: !!sys.attributes?.inspiration,
    statuses,
    storageOpen: isStorageOpen(actor),
    onScene: !!actor.getActiveTokens?.(true)?.length
  };
}

/** Opções do "Pedir teste": perícias, salvaguardas e testes de atributo. */
function rollChoices() {
  const skills = Object.entries(CONFIG.DND5E.skills)
    .map(([key, s]) => ({ value: `skill:${key}`, label: game.i18n.localize(s.label) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const abilities = Object.entries(CONFIG.DND5E.abilities).map(([key, a]) => ({ key, label: game.i18n.localize(a.label) }));
  return [
    { group: t("GroupSkills"), options: skills },
    { group: t("GroupSaves"), options: abilities.map(a => ({ value: `save:${a.key}`, label: t("SaveOf", { ability: a.label }) })) },
    { group: t("GroupChecks"), options: abilities.map(a => ({ value: `check:${a.key}`, label: t("CheckOf", { ability: a.label }) })) }
  ];
}

export class PartyApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "zintharion-party",
    classes: ["zintharion", "zin-party-app"],
    tag: "div",
    window: { title: "ZINTHARION.Party.Title", icon: "fa-solid fa-users", resizable: true },
    position: { width: 760, height: "auto" },
    actions: {
      openSheet: PartyApp.#onOpenSheet,
      focusToken: PartyApp.#onFocusToken,
      requestRoll: PartyApp.#onRequestRoll,
      requestRest: PartyApp.#onRequestRest,
      storageAll: PartyApp.#onStorageAll,
      storageOne: PartyApp.#onStorageOne,
      vouchers: () => VoucherApp.open()
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/party.hbs`, scrollable: [".zin-party-list"] }
  };

  static #hooks = null;
  static #timer = null;

  /** Só uma janela por vez. */
  static open() {
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    if ( existing ) return existing.bringToFront?.() ?? existing.render(true);
    return new this().render(true);
  }

  /** Redesenha quando algo do grupo muda (agrupado: várias mudanças seguidas = um redesenho). */
  static #schedule() {
    const app = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    if ( !app?.rendered ) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => app.render(), 150);
  }

  static #watch() {
    if ( this.#hooks ) return;
    const relevant = doc => {
      const actor = doc?.documentName === "Actor" ? doc : doc?.parent ?? doc?.actor;
      return actor?.type === "character";
    };
    const on = doc => { if ( relevant(doc) ) this.#schedule(); };
    this.#hooks = [
      ["updateActor", on], ["createActor", on], ["deleteActor", on],
      ["createActiveEffect", on], ["updateActiveEffect", on], ["deleteActiveEffect", on],
      ["createItem", on], ["deleteItem", on],
      ["createToken", () => this.#schedule()], ["deleteToken", () => this.#schedule()], ["canvasReady", () => this.#schedule()],
      [ACCESS_HOOK, () => this.#schedule()]
    ].map(([hook, fn]) => [hook, Hooks.on(hook, fn)]);
  }

  static #unwatch() {
    for ( const [hook, id] of this.#hooks ?? [] ) Hooks.off(hook, id);
    this.#hooks = null;
  }

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const { actors, fallback } = partyActors();
    context.rows = actors.map(rowFor);
    context.fallback = fallback;
    const open = context.rows.filter(r => r.storageOpen).length;
    context.storage = isOpenForAll() ? t("StorageAllOpen") : open ? t("StorageSomeOpen", { count: open }) : t("StorageAllClosed");
    context.choices = rollChoices();
    context.last = this._lastRequest ?? { roll: "skill:prc", dc: "" };
    context.glyphs = Object.fromEntries(["hp", "shield", "spells", "exhaustion", "skills"].map(n => [n, glyphUrl(n)]));
    return context;
  }

  /** @override */
  _onFirstRender(context, options) {
    super._onFirstRender(context, options);
    PartyApp.#watch();
  }

  /** @override */
  _onClose(options) {
    super._onClose(options);
    PartyApp.#unwatch();
  }

  static #actor(target) {
    return game.actors.get(target.closest("[data-actor-id]")?.dataset.actorId) ?? null;
  }

  /** Inventário guardado: abre ou fecha para o grupo inteiro. */
  static #onStorageAll(_event, target) {
    return setStorageForAll(target.dataset.open === "true");
  }

  static #onStorageOne(_event, target) {
    const actor = PartyApp.#actor(target);
    return actor ? setStorageFor(actor, !isStorageOpen(actor)) : null;
  }

  static #onOpenSheet(_event, target) {
    PartyApp.#actor(target)?.sheet.render(true);
  }

  /** Retrato: centraliza a câmera no token do personagem (e seleciona). Sem token na cena, abre a ficha. */
  static #onFocusToken(event, target) {
    const actor = PartyApp.#actor(target);
    const token = actor?.getActiveTokens?.(true)?.[0];
    if ( !token ) return actor?.sheet.render(true);
    token.control({ releaseOthers: !event.shiftKey });
    canvas.animatePan({ x: token.center.x, y: token.center.y, duration: 250 });
  }

  /**
   * Pedido de descanso no chat, o mesmo do Grupo do dnd5e: cada jogador clica e descansa o próprio
   * personagem (no curto, escolhe os dados de vida). O Mestre não descansa ninguém à força.
   */
  async _requestRest(type) {
    const rest = CONFIG.DND5E.restTypes?.[type];
    const { actors } = partyActors();
    if ( !rest || !actors.length ) return;
    await ChatMessage.implementation.create({
      flavor: t(`RestFlavor.${type}`),
      speaker: ChatMessage.implementation.getSpeaker({ alias: game.user.name }),
      type: "request",
      system: {
        button: { icon: rest.icon ?? "fa-solid fa-bed", label: rest.label },
        data: { newDay: type === "long", recoverTemp: false, recoverTempMax: false, type },
        handler: "rest",
        targets: actors.map(a => ({ actor: a.uuid }))
      }
    });
  }

  static #onRequestRest(_event, target) {
    return this._requestRest(target.dataset.rest);
  }

  /** Manda ao chat um pedido de teste com botão para cada jogador rolar (enriquecedores do dnd5e). */
  static async #onRequestRoll(_event, target) {
    const form = target.closest(".zin-party-request");
    const roll = form?.querySelector("select")?.value ?? "";
    const dcRaw = form?.querySelector("input")?.value?.trim() ?? "";
    const dc = /^\d{1,2}$/.test(dcRaw) ? Number(dcRaw) : null;
    const [type, key] = roll.split(":");
    if ( !["skill", "save", "check"].includes(type) || !key ) return;
    this._lastRequest = { roll, dc: dcRaw };

    // Perícia com o maior de dois atributos: o atributo muda por personagem, então o texto não cita nenhum.
    const skill = CONFIG.DND5E.skills[key];
    const label = (type === "skill" && skill?.bestOf)
      ? `{${game.i18n.format(`ZINTHARION.Skills.Request${dc ? "DC" : ""}`, { skill: skill.label, dc })}}` : "";
    const tag = type === "skill" ? `[[/skill skill=${key}${dc ? ` dc=${dc}` : ""}]]${label}`
      : type === "save" ? `[[/save ability=${key}${dc ? ` dc=${dc}` : ""}]]`
      : `[[/check ability=${key}${dc ? ` dc=${dc}` : ""}]]`;
    const content = `<div class="zin-chat-card zin-party-request-card">
      <header><span class="zin-glyph" style="--zin-glyph:url('${glyphUrl("skills")}')" aria-hidden="true"></span> ${foundry.utils.escapeHTML(t("RequestTitle"))}</header>
      <p>${tag}</p>
    </div>`;
    await ChatMessage.implementation.create({ content, speaker: ChatMessage.implementation.getSpeaker({ alias: game.user.name }) });
  }
}

/** Botão "Grupo" na aba de Atores (só para o Mestre). */
export function addPartyDirectoryButton(actions) {
  if ( !game.user.isGM || actions.querySelector(".zin-party-directory") ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "zin-party-directory";
  button.innerHTML = `<i class="fa-solid fa-users" inert></i> ${foundry.utils.escapeHTML(t("DirectoryButton"))}`;
  button.addEventListener("click", () => PartyApp.open());
  actions.append(button);
}
