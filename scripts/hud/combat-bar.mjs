/**
 * Barra de combate Zintharion: uma faixa no rodapé da tela com tudo do turno,
 * para não precisar deixar a ficha aberta.
 *
 * - Aparece com o seu token selecionado (ou sempre com o seu personagem, se configurado).
 * - Retrato com vida (dano, cura, PV temporário), CA, condições e deslocamento.
 * - Recursos do turno: Ação, Ação bônus e Reação (apagam ao usar, voltam no início do seu turno),
 *   espaços de magia, Concentração Expandida e Exaustão.
 * - Grade de ícones: ações comuns, ataques, magias, características e itens. Clique usa,
 *   botão direito abre o item.
 * - Testes (atributos, salvaguardas, perícias, iniciativa, morte), descanso e encerrar turno.
 */
import { MODULE_ID } from "../constants.mjs";
import { getDcModifier, isExpandedConcentration } from "../concentration.mjs";

const BAR_ID = "zin-combat-bar";
const ECONOMY_FLAG = "economy";
const ECONOMY_TYPES = ["action", "bonus", "reaction"];
const TAB_KEY = `${MODULE_ID}.combatBarTab`;
const TABS = ["all", "common", "spells", "items", "passives"];

const t = (key, data) => (data ? game.i18n.format(`ZINTHARION.Bar.${key}`, data) : game.i18n.localize(`ZINTHARION.Bar.${key}`));
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));

/** Ações que todo personagem tem (2024: todas gastam a Ação). */
const COMMON_ACTIONS = [
  { id: "dash", icon: "fa-person-running" },
  { id: "disengage", icon: "fa-person-walking-arrow-right" },
  { id: "dodge", icon: "fa-shield-halved", status: "dodging" },
  { id: "help", icon: "fa-handshake-angle" },
  { id: "hide", icon: "fa-user-secret", skill: "ste" },
  { id: "ready", icon: "fa-hourglass-half" }
];

/**
 * Características que deixam fazer ações comuns como Ação bônus (Ação Ardilosa do Ladino,
 * Fuga Ágil do Goblin, Passo do Vento e Defesa Paciente do Monge). Procura pelo identificador
 * do dnd5e e pelo nome, em inglês e português.
 */
const BONUS_COMMON = [
  { keys: ["cunning-action", "acao-ardilosa", "acao-astuta"], actions: ["dash", "disengage", "hide"] },
  { keys: ["nimble-escape", "fuga-agil", "fuga-ligeira"], actions: ["disengage", "hide"] },
  { keys: ["step-of-the-wind", "passo-do-vento", "passos-do-vento"], actions: ["dash", "disengage"] },
  { keys: ["patient-defense", "defesa-paciente"], actions: ["dodge", "disengage"] }
];

/** Características que devolvem a Ação no turno (Surto de Ação do Guerreiro). */
const EXTRA_ACTION_KEYS = ["action-surge", "surto-de-acao"];

const slugify = text => String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const itemKeys = item => [item?.system?.identifier, slugify(item?.name)].filter(Boolean);
const itemIs = (item, keys) => itemKeys(item).some(k => keys.includes(k));

/** Ações comuns que este personagem pode fazer como Ação bônus, e a característica que permite. */
function bonusCommonOf(actor) {
  const found = new Map();
  for ( const item of actor.items ) {
    if ( item.type !== "feat" ) continue;
    for ( const rule of BONUS_COMMON ) {
      if ( !itemIs(item, rule.keys) ) continue;
      for ( const id of rule.actions ) if ( !found.has(id) ) found.set(id, item.name);
    }
  }
  return found;
}

let element = null;
let state = { actor: null, token: null };
let popover = null;
let renderTimer = null;

/* -------------------------------------------- */
/*  Qual ator mostrar                            */
/* -------------------------------------------- */

function mode() {
  try { return game.settings.get(MODULE_ID, "combatBar"); } catch { return "selected"; }
}

function pickActor() {
  if ( mode() === "off" ) return { actor: null, token: null };
  const controlled = canvas?.ready ? canvas.tokens.controlled : [];
  if ( controlled.length === 1 ) {
    const token = controlled[0];
    const actor = token.actor;
    if ( actor?.isOwner && ["character", "npc"].includes(actor.type) ) return { actor, token };
  }
  if ( !controlled.length && (mode() === "always") && game.user.character?.isOwner ) {
    return { actor: game.user.character, token: null };
  }
  return { actor: null, token: null };
}

/* -------------------------------------------- */
/*  Combate e economia de ações                  */
/* -------------------------------------------- */

const combatantOf = actor => game.combat?.started
  ? game.combat.combatants.find(c => c.actor?.uuid === actor.uuid) ?? null
  : null;

const isMyTurn = actor => !!game.combat?.started && (game.combat.combatant?.actor?.uuid === actor.uuid);

function economyOf(actor) {
  if ( !combatantOf(actor) ) return { action: false, bonus: false, reaction: false, inCombat: false };
  const saved = actor.getFlag(MODULE_ID, ECONOMY_FLAG) ?? {};
  const valid = saved.combatId === game.combat.id;
  return {
    action: valid && !!saved.action,
    bonus: valid && !!saved.bonus,
    reaction: valid && !!saved.reaction,
    // Quantas Investidas no turno (Ação + Ação bônus do Ladino = deslocamento triplo).
    dash: valid ? (Number(saved.dash) || 0) : 0,
    inCombat: true
  };
}

/**
 * Deslocamento gasto no turno: o Foundry guarda o caminho do token durante o combate e zera
 * no começo de cada turno. Soma os custos (unidades da cena) e converte para as do personagem.
 * @returns {{used: number, max: number, units: string}|null}
 */
function movementOf(actor, token, economy) {
  if ( !economy.inCombat || !isMyTurn(actor) ) return null;
  const walk = Number(actor.system.attributes?.movement?.walk) || 0;
  const doc = token?.document ?? game.combat?.combatant?.token;
  if ( !walk || !doc ) return null;
  const units = actor.system.attributes?.movement?.units || "ft";
  const sceneUnits = doc.parent?.grid?.units || units;
  let used = (doc.movementHistory ?? []).reduce((sum, w) => sum + (Number.isFinite(w.cost) ? w.cost : 0), 0);
  if ( sceneUnits !== units ) {
    try { used = dnd5e.utils.convertLength(used, sceneUnits, units, { strict: false }); } catch (err) { /* unidades livres */ }
  }
  return { used: Math.round(used * 10) / 10, max: walk * (1 + (economy.dash || 0)), units };
}

async function setEconomy(actor, changes) {
  const current = actor.getFlag(MODULE_ID, ECONOMY_FLAG) ?? {};
  const base = current.combatId === game.combat?.id ? current : {};
  await actor.update({
    [`flags.${MODULE_ID}.${ECONOMY_FLAG}`]: { ...base, ...changes, combatId: game.combat?.id ?? null }
  }, { render: false });
}

/** Marca o recurso gasto quando um item/magia é usado em combate. */
function onPostUseActivity(activity) {
  const actor = activity?.actor;
  const type = activity?.activation?.type;
  if ( !actor?.isOwner || !combatantOf(actor) ) return;
  const warn = err => console.warn(`${MODULE_ID} | Barra de combate`, err);
  // Surto de Ação: ganha mais uma Ação no turno, então a Ação volta a ficar livre.
  if ( itemIs(activity.item, EXTRA_ACTION_KEYS) ) return setEconomy(actor, { action: false }).catch(warn);
  if ( !ECONOMY_TYPES.includes(type) ) return;
  setEconomy(actor, { [type]: true }).catch(warn);
}

/**
 * Ataque com a arma da outra mão (Combate com Duas Armas) gasta a Ação bônus, a não ser que a
 * maestria Ágil (Nick) faça dele parte da ação de Ataque.
 */
function onRollAttack(rolls, { subject } = {}) {
  const actor = subject?.actor;
  const options = rolls?.[0]?.options ?? {};
  if ( !actor?.isOwner || !combatantOf(actor) ) return;
  if ( !String(options.attackMode ?? "").endsWith("offhand") || (options.mastery === "nick") ) return;
  setEconomy(actor, { bonus: true }).catch(err => console.warn(`${MODULE_ID} | Barra de combate`, err));
}

/** No início do turno de alguém, devolve Ação, Ação bônus e Reação. Só um cliente grava. */
function onCombatTurnChange(combat) {
  const actor = combat.combatant?.actor;
  if ( !actor || !actor.getFlag(MODULE_ID, ECONOMY_FLAG) ) return;
  const gm = game.users.activeGM;
  const writer = gm ? gm.isSelf : actor.isOwner;
  if ( !writer ) return;
  actor.update({ [`flags.${MODULE_ID}.-=${ECONOMY_FLAG}`]: null }, { render: false })
    .catch(err => console.warn(`${MODULE_ID} | Barra de combate`, err));
}

/**
 * Chegou o turno de um personagem meu: seleciona o token dele, e a barra aparece sem precisar
 * clicar no mapa. Só para jogadores (o Mestre controla muitos tokens) e só na cena que está aberta.
 */
function selectMyTurnToken(combat) {
  if ( game.user.isGM || !game.settings.get(MODULE_ID, "combatBarAutoSelect") ) return;
  const combatant = combat?.combatant;
  if ( !combatant?.isOwner || (combat.scene && (combat.scene !== canvas.scene)) ) return;
  const token = combatant.token?.object;
  if ( !token || token.controlled ) return;
  token.control({ releaseOthers: true });
}

/** Combate encerrado: limpa o que ficou marcado nas fichas. */
function onDeleteCombat(combat) {
  if ( !game.users.activeGM?.isSelf ) return;
  for ( const combatant of combat.combatants ) {
    const actor = combatant.actor;
    if ( actor?.getFlag(MODULE_ID, ECONOMY_FLAG) ) {
      actor.update({ [`flags.${MODULE_ID}.-=${ECONOMY_FLAG}`]: null }, { render: false }).catch(() => {});
    }
  }
}

/* -------------------------------------------- */
/*  Dados para a barra                           */
/* -------------------------------------------- */

const activitiesOf = item => [...(item.system.activities ?? [])];
const activationOf = item => activitiesOf(item).find(a => a.activation?.type)?.activation?.type ?? "";

function spellReady(item) {
  const sys = item.system;
  if ( !sys.level ) return true;
  if ( Number(sys.prepared) >= 1 || sys.prepared === true ) return true;
  const method = sys.method ?? sys.preparation?.mode;
  return ["innate", "atwill", "pact", "always"].includes(method);
}

function slotLevels(actor) {
  const levels = [];
  for ( const [key, slot] of Object.entries(actor.system.spells ?? {}) ) {
    const max = Number(slot?.max) || 0;
    if ( !max ) continue;
    const level = Number(slot.level ?? String(key).replace(/\D/g, "")) || 0;
    if ( !level ) continue;
    levels.push({ key, level, value: Number(slot.value) || 0, max, pact: key === "pact" });
  }
  return levels.sort((a, b) => (a.level - b.level) || (a.pact - b.pact));
}

function hasSlotFor(actor, item, slots) {
  const sys = item.system;
  if ( !sys.level ) return true;
  const method = sys.method ?? sys.preparation?.mode;
  if ( ["innate", "atwill"].includes(method) ) return true;
  return slots.some(s => (s.level >= sys.level) && (s.value > 0));
}

function usesOf(item) {
  const uses = item.system.uses;
  const max = Number(uses?.max) || 0;
  if ( !max ) return null;
  return { value: Number(uses.value) || 0, max };
}

function itemEntry(item, { slots, economy }) {
  const activation = activationOf(item);
  const uses = usesOf(item);
  const quantity = item.type === "consumable" ? Number(item.system.quantity) || 0 : null;
  let empty = (uses && uses.value <= 0) || (quantity !== null && quantity <= 0);
  if ( item.type === "spell" && !hasSlotFor(item.actor, item, slots) ) empty = true;
  const spent = economy.inCombat && ECONOMY_TYPES.includes(activation) && economy[activation];
  return {
    id: item.id,
    uuid: item.uuid,
    name: item.name,
    img: item.img,
    activation,
    level: item.type === "spell" ? (item.system.level || 0) : null,
    badge: quantity !== null ? String(quantity) : (uses ? `${uses.value}/${uses.max}` : ""),
    empty,
    spent
  };
}

function buildSections(actor, economy) {
  const slots = slotLevels(actor);
  const ctx = { slots, economy };
  const usable = item => activitiesOf(item).length > 0;
  const byName = (a, b) => a.name.localeCompare(b.name, game.i18n.lang);

  const weapons = actor.items.filter(i => (i.type === "weapon") && usable(i)
    && ((actor.type === "npc") || i.system.equipped));
  const spells = actor.items.filter(i => (i.type === "spell") && usable(i) && spellReady(i))
    .sort((a, b) => ((a.system.level || 0) - (b.system.level || 0)) || byName(a, b));
  const features = actor.items.filter(i => (i.type === "feat") && usable(i)).sort(byName);
  const items = actor.items.filter(i => (i.type === "consumable") && usable(i)
    && ((Number(i.system.quantity) || 0) > 0)).sort(byName);
  const passives = actor.items.filter(i => (i.type === "feat") && !usable(i)).sort(byName);

  // Com Ação Ardilosa e afins, a ação comum gasta a Ação bônus enquanto ela estiver livre.
  const bonusCommon = bonusCommonOf(actor);
  const common = COMMON_ACTIONS.map(a => {
    const via = bonusCommon.get(a.id) ?? null;
    const bonusFree = !(economy.inCombat && economy.bonus);
    return {
      ...a, name: t(`Common.${a.id}`), via,
      activation: (via && bonusFree) ? "bonus" : "action",
      spent: economy.inCombat && economy.action && (!via || economy.bonus)
    };
  });

  return {
    slots,
    weapons: weapons.map(i => itemEntry(i, ctx)),
    common,
    attacks: weapons.map(i => itemEntry(i, ctx)),
    spells: spells.map(i => itemEntry(i, ctx)),
    features: features.map(i => itemEntry(i, ctx)),
    items: items.map(i => itemEntry(i, ctx)),
    passives: passives.map(i => itemEntry(i, ctx))
  };
}

/* -------------------------------------------- */
/*  HTML                                         */
/* -------------------------------------------- */

const ECONOMY_ICON = { action: "zin-eco-action", bonus: "zin-eco-bonus", reaction: "zin-eco-reaction" };

/** Glifo do Zintharion (silhueta branca usada como máscara, pega a cor do texto). Caminho absoluto: vai numa variável CSS. */
const glyph = (name, cls = "") =>
  `<span class="zin-glyph ${cls}" style="--zin-glyph:url('${foundry.utils.getRoute(`modules/${MODULE_ID}/assets/glyphs/${name}.png`)}')" aria-hidden="true"></span>`;

const SECTION_GLYPH = {
  common: "dash", attacks: "weapons", spells: "spells", features: "features", items: "consumables", passives: "saves"
};

function tooltipAttrs(entry) {
  const html = dnd5e.utils.loadingTooltip?.({ uuid: entry.uuid })
    ?? `<section class="loading" data-uuid="${entry.uuid}"><i class="fas fa-spinner fa-spin-pulse" inert></i></section>`;
  return `data-tooltip-html="${esc(html)}" data-tooltip-class="dnd5e2 dnd5e-tooltip item-tooltip document-tooltip" data-tooltip-direction="UP"`;
}

function slotHtml(entry, extra = "") {
  const classes = ["zin-slot", extra, entry.empty ? "zin-empty" : "", entry.spent ? "zin-spent" : ""].filter(Boolean).join(" ");
  const shape = ECONOMY_ICON[entry.activation] ? `<span class="zin-slot-eco ${ECONOMY_ICON[entry.activation]}"></span>` : "";
  const level = entry.level ? `<span class="zin-slot-level">${entry.level}</span>` : "";
  const badge = entry.badge ? `<span class="zin-slot-badge">${esc(entry.badge)}</span>` : "";
  return `<button type="button" class="${classes}" data-action="use" data-item-id="${entry.id}"
    aria-label="${esc(entry.name)}" ${tooltipAttrs(entry)}>
    <img src="${esc(entry.img)}" alt="" draggable="false">${shape}${level}${badge}</button>`;
}

function commonHtml(entry) {
  const classes = ["zin-slot", "zin-slot-common", entry.spent ? "zin-spent" : ""].filter(Boolean).join(" ");
  const bonusLine = entry.via ? `<br><em>${esc(t("CommonBonus", { feature: entry.via }))}</em>` : "";
  return `<button type="button" class="${classes}" data-action="common" data-common="${entry.id}"
    aria-label="${esc(entry.name)}" data-tooltip="${esc(`<strong>${esc(entry.name)}</strong><br>${esc(t(`CommonHint.${entry.id}`))}${bonusLine}`)}" data-tooltip-direction="UP">
    ${glyph(entry.id)}<span class="zin-slot-eco ${ECONOMY_ICON[entry.activation]}"></span></button>`;
}

function sectionHtml(id, label, entries, render) {
  if ( !entries.length ) return "";
  return `<section class="zin-bar-section" data-section="${id}">
    <h4>${glyph(SECTION_GLYPH[id] ?? "features")}<span>${esc(label)}</span></h4>
    <div class="zin-bar-grid">${entries.map(e => render(e)).join("")}</div>
  </section>`;
}

function portraitHtml(actor, token, economy) {
  const hp = actor.system.attributes?.hp ?? {};
  const max = Math.max(1, Number(hp.max) || 1);
  const value = Math.max(0, Number(hp.value) || 0);
  const temp = Number(hp.temp) || 0;
  const pct = Math.min(100, Math.round((value / max) * 100));
  const tone = pct > 50 ? "ok" : pct > 25 ? "hurt" : "bad";
  const ac = actor.system.attributes?.ac?.value ?? "—";
  const img = actor.img || token?.document?.texture?.src || "icons/svg/mystery-man.svg";
  const statuses = [...(actor.statuses ?? [])]
    .map(id => CONFIG.statusEffects.find(s => s.id === id))
    .filter(s => s && s.id !== "concentrating")
    .slice(0, 5)
    .map(s => `<img src="${esc(s.img)}" alt="" data-tooltip="${esc(game.i18n.localize(s.name))}">`).join("");
  const walk = actor.system.attributes?.movement?.walk;
  const units = actor.system.attributes?.movement?.units;
  const speed = walk ? (dnd5e.utils.formatLength?.(walk, units) ?? `${walk} ${units ?? ""}`) : "";

  return `<div class="zin-bar-hero">
    <button type="button" class="zin-bar-medallion" data-action="sheet" data-tooltip="${esc(t("OpenSheet"))}" aria-label="${esc(t("OpenSheet"))}">
      <img src="${esc(img)}" alt="">
    </button>
    <span class="zin-bar-ac" data-tooltip="${esc(t("AC"))}">${glyph("shield")}<b>${ac}</b></span>
    ${statuses ? `<div class="zin-bar-statuses">${statuses}</div>` : ""}
    <div class="zin-bar-ribbon" title="${esc(actor.name)}"><span>${esc(actor.name)}</span></div>
    <button type="button" class="zin-bar-hp zin-hp-${tone}" data-action="hp" aria-label="${esc(t("HitPoints"))}" data-tooltip="${esc(t("HpHint"))}">
      <span class="zin-bar-hp-fill" style="width:${pct}%"></span>
      <span class="zin-bar-hp-text">${value}<small>/${max}</small>${temp ? ` <em>+${temp}</em>` : ""}</span>
    </button>
    ${movementHtml(actor, token, economy, speed)}
  </div>`;
}

/** Deslocamento: fora do turno, só a velocidade; no turno, quanto já andou e uma régua. */
function movementHtml(actor, token, economy, speed) {
  const move = economy ? movementOf(actor, token, economy) : null;
  if ( !move ) return speed ? `<div class="zin-bar-speed">${glyph("dash")}${esc(speed)}</div>` : "";
  const fmt = v => (dnd5e.utils.formatLength?.(v, move.units) ?? `${v} ${move.units}`);
  const pct = Math.min(100, Math.round((move.used / Math.max(1, move.max)) * 100));
  const over = move.used > move.max;
  const left = Math.max(0, Math.round((move.max - move.used) * 10) / 10);
  const tip = t("MovementTip", { used: fmt(move.used), max: fmt(move.max), left: fmt(left) })
    + (economy.dash ? `<br>${t("MovementDash", { times: 1 + economy.dash })}` : "");
  return `<div class="zin-bar-speed zin-bar-move${over ? " zin-over" : ""}" data-tooltip="${esc(tip)}">
    ${glyph("dash")}<span>${esc(move.used.toLocaleString(game.i18n.lang))}<small>/${esc(fmt(move.max))}</small></span>
    <i class="zin-bar-move-track"><i style="width:${pct}%"></i></i>
  </div>`;
}

function topHtml(actor, economy, slots) {
  const gems = ECONOMY_TYPES.map(type => {
    const used = economy[type];
    const label = t(`Economy.${type}`);
    return `<button type="button" class="zin-gem ${ECONOMY_ICON[type]}${used ? " zin-used" : ""}${economy.inCombat ? "" : " zin-idle"}"
      data-action="economy" data-type="${type}" aria-pressed="${used}"
      data-tooltip="${esc(`${label}<br>${economy.inCombat ? (used ? t("EconomyUsed") : t("EconomyFree")) : t("EconomyOutside")}`)}"
      aria-label="${esc(label)}"><span class="zin-gem-stone"></span></button>`;
  }).join("");

  const slotGroups = slots.map(s => {
    const stones = Array.from({ length: s.max }, (_, i) => `<i class="zin-astral${i < s.value ? " zin-lit" : ""}"></i>`).join("");
    const label = s.pact ? t("Pact", { level: s.level }) : `${s.level}º`;
    return `<span class="zin-bar-slots" data-tooltip="${esc(t("SlotsTip", { label, value: s.value, max: s.max }))}">
      <b>${esc(label)}</b>${stones}</span>`;
  }).join("");

  const chips = [];
  const concentration = actor.concentration?.effects?.size ?? 0;
  if ( concentration ) {
    const limit = actor.system.attributes?.concentration?.limit ?? 1;
    const dc = 10 + (isExpandedConcentration() ? getDcModifier(concentration) : 0);
    chips.push(`<span class="zin-bar-chip zin-chip-conc" data-tooltip="${esc(t("ConcentrationTip", { dc }))}">
      ${glyph("spells")}${concentration}/${limit} <small>${t("Dc")} ${dc}+</small></span>`);
  }
  const exhaustion = Number(actor.system.attributes?.exhaustion) || 0;
  if ( exhaustion ) {
    chips.push(`<span class="zin-bar-chip zin-chip-exh" data-tooltip="${esc(t("Exhaustion"))}">${glyph("exhaustion")}${exhaustion}</span>`);
  }

  return `<div class="zin-bar-crown">
    <div class="zin-bar-gems">${gems}</div>
    ${slotGroups ? `<div class="zin-bar-slotrow">${slotGroups}</div>` : ""}
    ${chips.length ? `<div class="zin-bar-chips">${chips.join("")}</div>` : ""}
  </div>`;
}

function weaponsHtml(weapons) {
  const shown = weapons.slice(0, 2);
  while ( shown.length < 2 ) shown.push(null);
  return `<div class="zin-bar-weapons">${shown.map(w => w
    ? slotHtml(w, "zin-slot-weapon")
    : `<span class="zin-slot zin-slot-weapon zin-slot-blank" aria-hidden="true">${glyph("weapons")}</span>`
  ).join("")}</div>`;
}

function sideHtml(actor) {
  const myTurn = isMyTurn(actor);
  const canEnd = myTurn || (game.user.isGM && game.combat?.started);
  const button = (action, name, label) =>
    `<button type="button" class="zin-bar-tool" data-action="${action}" data-tooltip="${esc(label)}" aria-label="${esc(label)}">${glyph(name)}</button>`;
  return `<div class="zin-bar-side">
    <div class="zin-bar-tools">
      ${button("checks", "hit-dice", t("Checks"))}
      ${button("rest", "rest", t("Rest"))}
      ${button("sheet", "sheet", t("OpenSheet"))}
    </div>
    <button type="button" class="zin-bar-end${myTurn ? " zin-my-turn" : ""}" data-action="endTurn" ${canEnd ? "" : "disabled"}
      data-tooltip="${esc(game.combat?.started ? (myTurn ? t("EndTurn") : t("NotYourTurn")) : t("NoCombat"))}" aria-label="${esc(t("EndTurn"))}">
      ${glyph("hourglass")}
    </button>
  </div>`;
}

function tabsHtml(active, sections) {
  const count = {
    all: 1,
    common: 1,
    spells: sections.spells.length,
    items: sections.items.length,
    passives: sections.passives.length
  };
  return `<nav class="zin-bar-tabs" aria-label="${esc(t("Filter"))}">${TABS.filter(id => count[id]).map(id =>
    `<button type="button" data-action="tab" data-tab="${id}" class="${id === active ? "active" : ""}" aria-pressed="${id === active}">${esc(t(`Tab.${id}`))}</button>`
  ).join("")}</nav>`;
}

function activeTab() {
  const saved = localStorage.getItem(TAB_KEY);
  return TABS.includes(saved) ? saved : "all";
}

function barHtml(actor, token) {
  const economy = economyOf(actor);
  const sections = buildSections(actor, economy);
  const tab = activeTab();
  const show = group => (tab === "all" && group !== "passives") || tab === group;

  const body = [
    show("common") ? sectionHtml("common", t("Section.common"), sections.common, commonHtml) : "",
    show("common") ? sectionHtml("attacks", t("Section.attacks"), sections.attacks, e => slotHtml(e)) : "",
    show("spells") ? sectionHtml("spells", t("Section.spells"), sections.spells, e => slotHtml(e)) : "",
    (tab === "all") ? sectionHtml("features", t("Section.features"), sections.features, e => slotHtml(e)) : "",
    show("items") ? sectionHtml("items", t("Section.items"), sections.items, e => slotHtml(e)) : "",
    show("passives") ? sectionHtml("passives", t("Section.passives"), sections.passives, e => slotHtml(e)) : ""
  ].join("");

  return `${topHtml(actor, economy, sections.slots)}
    <div class="zin-bar-main">
      ${portraitHtml(actor, token, economy)}
      ${weaponsHtml(sections.weapons)}
      <div class="zin-bar-body">${body || `<p class="zin-bar-empty">${esc(t("Empty"))}</p>`}</div>
      ${sideHtml(actor)}
    </div>
    ${tabsHtml(tab, sections)}`;
}

/* -------------------------------------------- */
/*  Desenho                                      */
/* -------------------------------------------- */

function ensureElement() {
  if ( element?.isConnected ) return element;
  const host = document.getElementById("ui-bottom") ?? document.body;
  element = document.createElement("section");
  element.id = BAR_ID;
  element.className = "zin-combat-bar";
  element.setAttribute("aria-label", t("Title"));
  host.prepend(element);
  element.addEventListener("click", onClick);
  element.addEventListener("contextmenu", onContextMenu);
  // Roda do mouse rola a grade de ícones para o lado.
  element.addEventListener("wheel", event => {
    const body = event.target.closest(".zin-bar-body");
    if ( !body || (body.scrollWidth <= body.clientWidth) || event.shiftKey ) return;
    event.preventDefault();
    body.scrollLeft += event.deltaY || event.deltaX;
  }, { passive: false });
  return element;
}

function render() {
  renderTimer = null;
  state = pickActor();
  const hideHotbar = (() => { try { return game.settings.get(MODULE_ID, "combatBarHideHotbar"); } catch { return true; } })();
  document.body.classList.toggle("zin-bar-open", !!state.actor);
  document.body.classList.toggle("zin-bar-hide-hotbar", !!state.actor && hideHotbar);
  if ( !state.actor ) {
    closePopover();
    element?.remove();
    element = null;
    return;
  }
  const el = ensureElement();
  const scroll = el.querySelector(".zin-bar-body")?.scrollLeft ?? 0;
  el.dataset.actorId = state.actor.id;
  el.innerHTML = barHtml(state.actor, state.token);
  const body = el.querySelector(".zin-bar-body");
  if ( body ) body.scrollLeft = scroll;
  if ( popover && !popover.isConnected ) popover = null;
}

export function refreshCombatBar() {
  if ( renderTimer ) return;
  renderTimer = setTimeout(render, 40);
}

const touches = actor => !!actor && !!state.actor && (actor.uuid === state.actor.uuid || actor === state.actor);

/* -------------------------------------------- */
/*  Ações                                        */
/* -------------------------------------------- */

async function onClick(event) {
  const target = event.target.closest("[data-action]");
  if ( !target || !element.contains(target) ) return;
  const actor = state.actor;
  if ( !actor ) return;
  const action = target.dataset.action;
  if ( action !== "hp" && action !== "checks" && action !== "rest" && !target.closest(".zin-bar-pop") ) closePopover();

  switch ( action ) {
    case "use": {
      const item = actor.items.get(target.dataset.itemId);
      if ( item ) await item.use({ event });
      break;
    }
    case "common": return useCommon(actor, target.dataset.common, event);
    case "economy": {
      if ( !combatantOf(actor) ) return ui.notifications.info(t("EconomyOutside"));
      const type = target.dataset.type;
      return setEconomy(actor, { [type]: !economyOf(actor)[type] });
    }
    case "sheet": return actor.sheet.render({ force: true });
    case "endTurn":
      if ( game.combat?.started && (isMyTurn(actor) || game.user.isGM) ) return game.combat.nextTurn();
      return;
    case "tab":
      localStorage.setItem(TAB_KEY, target.dataset.tab);
      return render();
    case "hp": return togglePopover("hp", target, hpPopover);
    case "checks": return togglePopover("checks", target, checksPopover);
    case "rest": return togglePopover("rest", target, restPopover);
    case "applyHp": return applyHp(actor, target.dataset.mode);
    case "roll": return roll(actor, target.dataset);
    case "shortRest": closePopover(); return actor.shortRest();
    case "longRest": closePopover(); return actor.longRest();
  }
}

function onContextMenu(event) {
  const slot = event.target.closest('[data-action="use"]');
  if ( !slot ) return;
  event.preventDefault();
  state.actor?.items.get(slot.dataset.itemId)?.sheet.render({ force: true });
}

/**
 * Ação comum. Quem tem Ação Ardilosa (e afins) gasta a Ação bônus enquanto ela estiver livre;
 * Shift+clique, ou a Ação bônus já usada, gasta a Ação.
 */
async function useCommon(actor, id, event) {
  const def = COMMON_ACTIONS.find(a => a.id === id);
  if ( !def ) return;
  const via = bonusCommonOf(actor).get(id) ?? null;
  const economy = economyOf(actor);
  const type = (via && !event?.shiftKey && !(economy.inCombat && economy.bonus)) ? "bonus" : "action";
  if ( economy.inCombat ) {
    await setEconomy(actor, id === "dash" ? { [type]: true, dash: (economy.dash || 0) + 1 } : { [type]: true });
  }
  if ( def.skill ) return actor.rollSkill({ skill: def.skill });
  if ( def.status ) await actor.toggleStatusEffect(def.status, { active: true });
  const how = type === "bonus" ? ` <small>(${esc(t("Economy.bonus"))} · ${esc(via)})</small>` : "";
  const content = `<div class="zin-chat-card zin-common-action">
    <header>${glyph(id)} ${esc(t(`Common.${id}`))}${how}</header>
    <p>${esc(t(`CommonHint.${id}`))}</p></div>`;
  return ChatMessage.implementation.create({ speaker: ChatMessage.implementation.getSpeaker({ actor }), content });
}

async function applyHp(actor, modeName) {
  const input = popover?.querySelector("input[name=amount]");
  const amount = Math.abs(Math.round(Number(input?.value) || 0));
  if ( !amount ) { input?.focus(); return; }
  if ( modeName === "damage" ) await actor.applyDamage(amount);
  else if ( modeName === "heal" ) await actor.applyDamage([{ value: amount, type: "healing" }]);
  else if ( modeName === "temp" ) await actor.applyTempHP(amount);
  closePopover();
}

function roll(actor, { kind, key }) {
  closePopover();
  switch ( kind ) {
    case "check": return actor.rollAbilityCheck({ ability: key });
    case "save": return actor.rollSavingThrow({ ability: key });
    case "skill": return actor.rollSkill({ skill: key });
    case "initiative": return actor.rollInitiativeDialog?.() ?? actor.rollInitiative({ createCombatants: true });
    case "death": return actor.rollDeathSave();
    case "concentration": return actor.rollConcentration();
  }
}

/* -------------------------------------------- */
/*  Janelinhas (vida, testes, descanso)           */
/* -------------------------------------------- */

function closePopover() {
  popover?.remove();
  popover = null;
}

function togglePopover(kind, anchor, build) {
  if ( popover?.dataset.kind === kind ) return closePopover();
  closePopover();
  popover = document.createElement("div");
  popover.className = `zin-bar-pop zin-bar-pop-${kind}`;
  popover.dataset.kind = kind;
  popover.innerHTML = build(state.actor);
  element.append(popover);
  const bar = element.getBoundingClientRect();
  const box = anchor.getBoundingClientRect();
  const left = Math.max(4, Math.min(bar.width - popover.offsetWidth - 4, box.left - bar.left + (box.width / 2) - (popover.offsetWidth / 2)));
  popover.style.left = `${left}px`;
  popover.querySelector("input")?.focus();
  popover.querySelector("input")?.addEventListener("keydown", ev => {
    if ( ev.key === "Enter" ) { ev.preventDefault(); applyHp(state.actor, ev.shiftKey ? "heal" : "damage"); }
    if ( ev.key === "Escape" ) closePopover();
  });
}

function hpPopover() {
  return `<label class="zin-pop-title">${esc(t("HpAmount"))}</label>
    <input type="number" name="amount" min="0" step="1" inputmode="numeric" placeholder="0">
    <div class="zin-pop-row">
      <button type="button" data-action="applyHp" data-mode="damage" class="zin-pop-damage">${glyph("weapons")} ${esc(t("Damage"))}</button>
      <button type="button" data-action="applyHp" data-mode="heal" class="zin-pop-heal">${glyph("hp")} ${esc(t("Heal"))}</button>
      <button type="button" data-action="applyHp" data-mode="temp">${glyph("shield")} ${esc(t("Temp"))}</button>
    </div>
    <p class="zin-pop-hint">${esc(t("HpKeys"))}</p>`;
}

function checksPopover(actor) {
  const abilities = Object.entries(CONFIG.DND5E.abilities).filter(([key]) => actor.system.abilities?.[key]);
  const fmt = n => (n >= 0 ? `+${n}` : `${n}`);
  const abilityRows = abilities.map(([key, cfg]) => {
    const a = actor.system.abilities[key];
    return `<div class="zin-pop-ability">
      <span>${esc(cfg.abbreviation ?? key).toUpperCase()}</span>
      <button type="button" data-action="roll" data-kind="check" data-key="${key}" data-tooltip="${esc(t("Check"))}">${fmt(a.mod ?? 0)}</button>
      <button type="button" data-action="roll" data-kind="save" data-key="${key}" data-tooltip="${esc(t("Save"))}" class="${a.proficient ? "zin-prof" : ""}">${fmt(a.save?.value ?? a.save ?? a.mod ?? 0)}</button>
    </div>`;
  }).join("");
  const skills = Object.entries(actor.system.skills ?? {})
    .map(([key, s]) => ({ key, total: s.total ?? s.mod ?? 0, prof: s.value ?? 0, label: CONFIG.DND5E.skills[key]?.label ?? key }))
    .sort((a, b) => a.label.localeCompare(b.label, game.i18n.lang))
    .map(s => `<button type="button" data-action="roll" data-kind="skill" data-key="${s.key}" class="zin-pop-skill${s.prof ? " zin-prof" : ""}">
      <span>${esc(s.label)}</span><b>${fmt(s.total)}</b></button>`).join("");
  const hp = Number(actor.system.attributes?.hp?.value) || 0;
  return `<div class="zin-pop-cols">
      <div><div class="zin-pop-title">${esc(t("Abilities"))}</div>
        <div class="zin-pop-ability zin-pop-head"><span></span><small>${esc(t("Check"))}</small><small>${esc(t("Save"))}</small></div>
        ${abilityRows}
        <div class="zin-pop-row zin-pop-extra">
          <button type="button" data-action="roll" data-kind="initiative">${glyph("hit-dice")} ${esc(t("Initiative"))}</button>
          ${actor.concentration?.effects?.size ? `<button type="button" data-action="roll" data-kind="concentration">${glyph("spells")} ${esc(t("Concentration"))}</button>` : ""}
          ${(actor.type === "character" && hp <= 0) ? `<button type="button" data-action="roll" data-kind="death">${glyph("exhaustion")} ${esc(t("DeathSave"))}</button>` : ""}
        </div>
      </div>
      <div><div class="zin-pop-title">${esc(t("Skills"))}</div><div class="zin-pop-skills">${skills}</div></div>
    </div>`;
}

function restPopover() {
  return `<div class="zin-pop-title">${esc(t("Rest"))}</div>
    <div class="zin-pop-row zin-pop-col">
      <button type="button" data-action="shortRest">${glyph("rest")} ${esc(t("ShortRest"))}</button>
      <button type="button" data-action="longRest">${glyph("rest")} ${esc(t("LongRest"))}</button>
    </div>`;
}

/* -------------------------------------------- */
/*  Ganchos                                      */
/* -------------------------------------------- */

export function registerCombatBar() {
  const refreshIf = doc => { if ( touches(doc) ) refreshCombatBar(); };
  const refreshIfParent = doc => { if ( touches(doc?.parent) || touches(doc?.actor) ) refreshCombatBar(); };

  Hooks.on("controlToken", () => refreshCombatBar());
  Hooks.on("canvasReady", () => refreshCombatBar());
  Hooks.on("updateActor", refreshIf);
  Hooks.on("updateToken", doc => { if ( touches(doc.actor) ) refreshCombatBar(); });
  for ( const hook of ["createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
    Hooks.on(hook, refreshIfParent);
  }
  for ( const hook of ["createCombat", "updateCombat", "deleteCombat", "createCombatant", "deleteCombatant",
    "combatStart", "combatRound", "combatTurn"] ) {
    Hooks.on(hook, () => refreshCombatBar());
  }
  Hooks.on("combatTurnChange", onCombatTurnChange);
  // Início do combate (rodada 0 → 1) e troca de turno: seleciona o token de quem é a vez.
  Hooks.on("updateCombat", (combat, changes) => {
    if ( ("turn" in changes) || ("round" in changes) ) selectMyTurnToken(combat);
  });
  Hooks.on("deleteCombat", onDeleteCombat);
  Hooks.on("dnd5e.postUseActivity", onPostUseActivity);
  Hooks.on("dnd5e.rollAttack", onRollAttack);

  // Fecha a janelinha ao clicar fora da barra.
  document.addEventListener("pointerdown", event => {
    if ( popover && !element?.contains(event.target) ) closePopover();
  }, true);

  refreshCombatBar();
}
