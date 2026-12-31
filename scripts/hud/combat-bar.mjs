/**
 * Barra de combate Zintharion: uma faixa no rodapé da tela com tudo do turno,
 * para não precisar deixar a ficha aberta.
 *
 * - Aparece com o seu token selecionado (ou sempre com o seu personagem, se configurado).
 * - Retrato com vida (dano, cura, PV temporário), CA, condições e deslocamento.
 * - Recursos do turno: Ação, Ação bônus e Reação (apagam ao usar, voltam no início do seu turno),
 *   espaços de magia, Concentração Expandida e Exaustão.
 * - Ícones em grupos com título (ações, características, magias por círculo com os espaços
 *   que sobram, itens), filtráveis por aba; ou tudo de uma vez no modo "Tudo à vista".
 *   Clique usa, botão direito abre o item.
 * - Testes (atributos, salvaguardas, perícias, iniciativa, morte), descanso e encerrar turno.
 */
import { MODULE_ID } from "../constants.mjs";
import { getDcModifier, isExpandedConcentration } from "../concentration.mjs";
import { isStored } from "../storage.mjs";
import { fitBar, watchBarFit } from "./bar-fit.mjs";

const BAR_ID = "zin-combat-bar";
const ECONOMY_FLAG = "economy";
const ECONOMY_TYPES = ["action", "bonus", "reaction"];
const TAB_KEY = `${MODULE_ID}.combatBarTab`;
const TABS = ["all", "common", "spells", "items", "passives"];
/** "groups": grupos com título e os espaços de cada círculo (padrão). "all": todos os ícones de uma vez. */
const LAYOUT_KEY = `${MODULE_ID}.combatBarLayout`;
const layoutOf = () => (localStorage.getItem(LAYOUT_KEY) === "all" ? "all" : "groups");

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
/** O que a barra mostrou da última vez: para animar só o que mudou (vida, pedras gastas, começo do turno). */
let lastView = null;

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

/** Cor do brilho do soquete: raridade do item (como no inventário do site) ou astral para magias. */
const RARITY_TINT = {
  uncommon: "#4FBF7A", rare: "#4C8DF0", veryRare: "#A66BF2", veryrare: "#A66BF2", legendary: "#E8A317", artifact: "#E25C4C"
};
const SPELL_TINT = "#8F63F0";

/** Espaço de magia que a magia gasta: nível, "pact" ou nada (truque, inata, à vontade). */
function slotKeyOf(item) {
  if ( item.type !== "spell" || !item.system.level ) return null;
  const method = item.system.method ?? item.system.preparation?.mode;
  if ( ["innate", "atwill", "ritual"].includes(method) ) return null;
  return method === "pact" ? "pact" : String(item.system.level);
}

function itemEntry(item, { slots, economy }) {
  const activation = activationOf(item);
  const uses = usesOf(item);
  const quantity = item.type === "consumable" ? Number(item.system.quantity) || 0 : null;
  let empty = (uses && uses.value <= 0) || (quantity !== null && quantity <= 0);
  if ( item.type === "spell" && !hasSlotFor(item.actor, item, slots) ) empty = true;
  const spent = economy.inCombat && ECONOMY_TYPES.includes(activation) && economy[activation];
  const rarity = String(item.system.rarity ?? "").replace(/\s/g, "");
  return {
    id: item.id,
    uuid: item.uuid,
    name: item.name,
    img: item.img,
    activation,
    level: item.type === "spell" ? (item.system.level || 0) : null,
    slotKey: slotKeyOf(item),
    tint: (item.type === "spell" && item.system.level) ? SPELL_TINT : (RARITY_TINT[rarity] ?? null),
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

  const weapons = actor.items.filter(i => (i.type === "weapon") && usable(i) && !isStored(i)
    && ((actor.type === "npc") || i.system.equipped)).sort(byName);
  const spells = actor.items.filter(i => (i.type === "spell") && usable(i) && spellReady(i))
    .sort((a, b) => ((a.system.level || 0) - (b.system.level || 0)) || byName(a, b));
  const features = actor.items.filter(i => (i.type === "feat") && usable(i)).sort(byName);
  const items = actor.items.filter(i => (i.type === "consumable") && usable(i) && !isStored(i)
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

function tooltipAttrs(entry) {
  const html = dnd5e.utils.loadingTooltip?.({ uuid: entry.uuid })
    ?? `<section class="loading" data-uuid="${entry.uuid}"><i class="fas fa-spinner fa-spin-pulse" inert></i></section>`;
  return `data-tooltip-html="${esc(html)}" data-tooltip-class="dnd5e2 dnd5e-tooltip item-tooltip document-tooltip" data-tooltip-direction="UP"`;
}

/** Marca de custo só para Ação bônus e Reação: Ação é o padrão e não precisa de marca em todo ícone. */
const costMark = cost => ((cost === "bonus") || (cost === "reaction"))
  ? `<span class="zin-slot-cost ${ECONOMY_ICON[cost]}" aria-hidden="true"></span>` : "";

function slotHtml(entry, extra = "") {
  const classes = ["zin-slot", extra, entry.empty ? "zin-empty" : "", entry.spent ? "zin-spent" : "",
    entry.tint ? "zin-tinted" : ""].filter(Boolean).join(" ");
  // Círculo da magia no canto (no modo em grupos o título do grupo já diz, e o número some).
  const level = entry.level ? `<span class="zin-slot-level">${entry.level}</span>` : "";
  const badge = entry.badge ? `<span class="zin-slot-badge">${esc(entry.badge)}</span>` : "";
  return `<button type="button" class="${classes}" data-action="use" data-item-id="${entry.id}"
    data-cost="${esc(entry.activation)}"${entry.slotKey ? ` data-slot="${entry.slotKey}"` : ""}${entry.tint ? ` style="--tint:${entry.tint}"` : ""}
    aria-label="${esc(entry.name)}" ${tooltipAttrs(entry)}>
    <img src="${esc(entry.img)}" alt="" draggable="false">${costMark(entry.activation)}${level}${badge}</button>`;
}

const weaponHtml = entry => slotHtml(entry, "zin-slot-weapon");
const plainHtml = entry => slotHtml(entry);

function commonHtml(entry) {
  const classes = ["zin-slot", "zin-slot-common", entry.spent ? "zin-spent" : ""].filter(Boolean).join(" ");
  const bonusLine = entry.via ? `<br><em>${esc(t("CommonBonus", { feature: entry.via }))}</em>` : "";
  return `<button type="button" class="${classes}" data-action="common" data-common="${entry.id}" data-cost="${entry.activation}"
    aria-label="${esc(entry.name)}" data-tooltip="${esc(`<strong>${esc(entry.name)}</strong><br>${esc(t(`CommonHint.${entry.id}`))}${bonusLine}`)}" data-tooltip-direction="UP">
    ${glyph(entry.id)}${costMark(entry.activation)}</button>`;
}

/** Diamantes Astrais de um nível de espaço: acesos os que sobram. */
function diamondsHtml(slot) {
  const label = slot.pact ? t("Pact", { level: slot.level }) : `${slot.level}º`;
  const key = slot.pact ? "pact" : String(slot.level);
  const gems = Array.from({ length: slot.max }, (_, i) => `<i class="${i < slot.value ? "zin-lit" : ""}"></i>`).join("");
  return `<span class="zin-slot-gems${slot.pact ? " zin-pact" : ""}${slot.value ? "" : " zin-dry"}" data-slot="${key}" data-level="${slot.level}"
    data-tooltip="${esc(t("SlotsTip", { label, value: slot.value, max: slot.max }))}" data-tooltip-direction="UP">${gems}</span>`;
}

/** Grupo com título em cima (e, nos círculos de magia, os espaços que sobram ao lado do título). */
function groupHtml(id, label, html, head = "") {
  if ( !html && !head ) return "";
  return `<div class="zin-bar-group" data-section="${id}">
    <div class="zin-group-head"><span>${esc(label)}</span>${head}</div>
    <div class="zin-bar-grid" role="group" aria-label="${esc(label)}">${html}</div>
  </div>`;
}

/** Magias separadas por círculo. Um nível com espaços e sem magia preparada aparece só com o título (serve para subir o círculo). */
function spellGroupsHtml(spells, slots) {
  const groups = new Map();
  const add = key => { if ( !groups.has(key) ) groups.set(key, []); return groups.get(key); };
  for ( const entry of spells ) add(!entry.level ? "0" : (entry.slotKey === "pact" ? "pact" : String(entry.level))).push(entry);
  for ( const slot of slots ) add(slot.pact ? "pact" : String(slot.level));
  const pact = slots.find(s => s.pact);
  const order = key => (key === "pact" ? (pact?.level ?? 0) + 0.5 : Number(key));
  return [...groups.entries()].sort((a, b) => order(a[0]) - order(b[0])).map(([key, list]) => {
    const slot = slots.find(s => (key === "pact" ? s.pact : (!s.pact && String(s.level) === key)));
    const label = key === "0" ? t("Cantrips") : key === "pact" ? t("Pact", { level: pact?.level ?? "" }) : `${key}º`;
    return groupHtml(`spells-${key}`, label, list.map(plainHtml).join(""), slot ? diamondsHtml(slot) : "");
  }).join("");
}

/** Tabela dos espaços de magia, ao lado dos ícones no modo "Tudo à vista". */
function ledgerHtml(slots) {
  if ( !slots.length ) return "";
  return `<div class="zin-bar-ledger">
    <span class="zin-ledger-title">${esc(t("Slots"))}</span>
    ${slots.map(s => `<span class="zin-ledger-row"><b>${s.level}º</b>${diamondsHtml(s)}</span>`).join("")}
  </div>`;
}

/* ---------- Selo: retrato no círculo ritual, vida no arco, condições em volta ---------- */

/** Condições do personagem, com Concentração e Exaustão primeiro (e o número delas no canto). */
function statusesOf(actor) {
  const list = [];
  const find = id => CONFIG.statusEffects.find(s => s.id === id);
  const concentration = actor.concentration?.effects?.size ?? 0;
  if ( concentration ) {
    const limit = actor.system.attributes?.concentration?.limit ?? 1;
    const dc = 10 + (isExpandedConcentration() ? getDcModifier(concentration) : 0);
    const effect = find("concentrating");
    list.push({ img: effect?.img ?? "systems/dnd5e/icons/svg/statuses/concentrating.svg",
      tip: `<strong>${esc(t("Concentration"))}</strong><br>${esc(t("ConcentrationTip", { dc }))}`,
      badge: limit > 1 ? `${concentration}/${limit}` : "", kind: "conc" });
  }
  const exhaustion = Number(actor.system.attributes?.exhaustion) || 0;
  if ( exhaustion ) {
    list.push({ img: find("exhaustion")?.img ?? "systems/dnd5e/icons/svg/statuses/exhaustion.svg",
      tip: `${esc(t("Exhaustion"))} ${exhaustion}`, badge: String(exhaustion), kind: "exh" });
  }
  for ( const id of actor.statuses ?? [] ) {
    if ( ["concentrating", "exhaustion"].includes(id) ) continue;
    const effect = find(id);
    if ( effect ) list.push({ img: effect.img, tip: esc(game.i18n.localize(effect.name)), badge: "", kind: "" });
  }
  return list.slice(0, 6);
}

function sigilHtml(actor, token) {
  const hp = actor.system.attributes?.hp ?? {};
  const max = Math.max(1, Number(hp.max) || 1);
  const value = Math.max(0, Number(hp.value) || 0);
  const temp = Number(hp.temp) || 0;
  const pct = Math.min(100, Math.round((value / max) * 100));
  const tone = value <= 0 ? "down" : pct > 50 ? "ok" : pct > 25 ? "hurt" : "bad";
  const ac = actor.system.attributes?.ac?.value ?? "—";
  const img = actor.img || token?.document?.texture?.src || "icons/svg/mystery-man.svg";
  const orbit = statusesOf(actor).map((s, i) => `<span class="zin-sigil-status${s.kind ? ` zin-st-${s.kind}` : ""}" style="--i:${i}"
    data-tooltip="${esc(s.tip)}"><img src="${esc(s.img)}" alt="">${s.badge ? `<em>${esc(s.badge)}</em>` : ""}</span>`).join("");
  const ring = foundry.utils.getRoute(`modules/${MODULE_ID}/assets/bar/sigil-ring.svg`);

  return `<div class="zin-bar-sigil zin-hp-${tone}" style="--hp:${pct / 100}">
    <div class="zin-sigil-disc">
      <span class="zin-sigil-hp" aria-hidden="true"></span>
      <button type="button" class="zin-sigil-portrait" data-action="sheet" data-tooltip="${esc(t("OpenSheet"))}" aria-label="${esc(t("OpenSheet"))}">
        <img src="${esc(img)}" alt="">
      </button>
      <img class="zin-sigil-ring" src="${esc(ring)}" alt="" aria-hidden="true">
      <span class="zin-sigil-ac" data-tooltip="${esc(t("AC"))}">${glyph("shield")}<b>${ac}</b></span>
      ${orbit}
    </div>
    <button type="button" class="zin-sigil-hpbox" data-action="hp" aria-label="${esc(t("HitPoints"))}" data-tooltip="${esc(t("HpHint"))}">
      <b>${value}</b><small>/${max}</small>${temp ? `<em>+${temp}</em>` : ""}
    </button>
    <div class="zin-sigil-name" title="${esc(actor.name)}"><span>${esc(actor.name)}</span></div>
  </div>`;
}

/* ---------- Brasão: as pedras do turno ---------- */

function crestHtml(economy) {
  const gems = ECONOMY_TYPES.map(type => {
    const used = economy[type];
    const label = t(`Economy.${type}`);
    return `<button type="button" class="zin-gem ${ECONOMY_ICON[type]}${used ? " zin-used" : ""}${economy.inCombat ? "" : " zin-idle"}"
      data-action="economy" data-type="${type}" aria-pressed="${used}"
      data-tooltip="${esc(`${label}<br>${economy.inCombat ? (used ? t("EconomyUsed") : t("EconomyFree")) : t("EconomyOutside")}`)}"
      aria-label="${esc(label)}"><span class="zin-gem-set"><span class="zin-gem-stone"></span></span></button>`;
  }).join("");
  return `<div class="zin-bar-crest"><div class="zin-bar-gems">${gems}</div></div>`;
}

/* ---------- Disco do turno: deslocamento no arco, ampulheta, rodada e ferramentas ---------- */

/** O que o arco e o cartucho do deslocamento mostram. Fora da sua vez, só o deslocamento do personagem. */
function moveView(actor, token, economy) {
  const walk = Number(actor.system.attributes?.movement?.walk) || 0;
  const units = actor.system.attributes?.movement?.units;
  const fmt = (v, u = units) => (dnd5e.utils.formatLength?.(v, u) ?? `${v} ${u ?? ""}`);
  const move = movementOf(actor, token, economy);
  if ( !move ) {
    return { mv: 1, live: false, over: false, html: walk
      ? `<span class="zin-turn-move" data-tooltip="${esc(t("Speed"))}">${glyph("dash")}<b>${esc(fmt(walk))}</b></span>` : "" };
  }
  const left = Math.max(0, Math.round((move.max - move.used) * 10) / 10);
  const over = move.used > move.max;
  const tip = t("MovementTip", { used: fmt(move.used, move.units), max: fmt(move.max, move.units), left: fmt(left, move.units) })
    + (economy.dash ? `<br>${t("MovementDash", { times: 1 + economy.dash })}` : "");
  return {
    mv: Math.round((left / Math.max(1, move.max)) * 100) / 100,
    live: true,
    over,
    html: `<span class="zin-turn-move" data-tooltip="${esc(tip)}">${glyph("dash")}<b>${esc(left.toLocaleString(game.i18n.lang))}</b><small>/ ${esc(fmt(move.max, move.units))}</small></span>`
  };
}

function turnHtml(actor, token, economy) {
  const myTurn = isMyTurn(actor);
  const started = !!game.combat?.started;
  const canEnd = myTurn || (game.user.isGM && started);
  const ring = foundry.utils.getRoute(`modules/${MODULE_ID}/assets/bar/sigil-ring.svg`);
  const move = moveView(actor, token, economy);
  const tool = (action, name, label) =>
    `<button type="button" class="zin-turn-tool" data-action="${action}" data-tooltip="${esc(label)}" aria-label="${esc(label)}">${glyph(name)}</button>`;
  const classes = ["zin-bar-turn", myTurn ? "zin-my-turn" : "", started ? "" : "zin-no-combat",
    move.live ? "" : "zin-move-idle", move.over ? "zin-move-over" : ""].filter(Boolean).join(" ");
  return `<div class="${classes}" style="--mv:${move.mv}">
    ${move.html}
    <button type="button" class="zin-bar-end" data-action="endTurn" ${canEnd ? "" : "disabled"}
      data-tooltip="${esc(started ? (myTurn ? t("EndTurn") : t("NotYourTurn")) : t("NoCombat"))}" aria-label="${esc(t("EndTurn"))}">
      <span class="zin-turn-arc" aria-hidden="true"></span>
      <span class="zin-turn-face"><img class="zin-turn-ring" src="${esc(ring)}" alt="" aria-hidden="true">${glyph("hourglass")}</span>
      <img class="zin-turn-frame" src="${esc(ring)}" alt="" aria-hidden="true">
    </button>
    <span class="zin-turn-round">${started ? esc(t("Round", { round: game.combat.round })) : esc(t("OutOfCombat"))}</span>
    <div class="zin-turn-tools">
      ${tool("checks", "hit-dice", t("Checks"))}
      ${tool("rest", "rest", t("Rest"))}
      ${tool("sheet", "sheet", t("OpenSheet"))}
    </div>
  </div>`;
}

/* ---------- Filtros e o modo "Tudo à vista" ---------- */

/** Abas com o nome escrito (mais claro que só ícone) e, embaixo, o botão que expande para ver tudo. */
function tabsHtml(active, sections, layout) {
  const count = {
    all: 1,
    common: 1,
    spells: sections.spells.length,
    items: sections.items.length,
    passives: sections.passives.length
  };
  const all = layout === "all";
  return `<nav class="zin-bar-tabs" aria-label="${esc(t("Filter"))}">${TABS.filter(id => count[id]).map(id =>
    `<button type="button" data-action="tab" data-tab="${id}" class="zin-tab${id === active ? " active" : ""}" aria-pressed="${id === active}">${esc(t(`Tab.${id}`))}</button>`
  ).join("")}
    <button type="button" class="zin-bar-layout${all ? " active" : ""}" data-action="layout" aria-pressed="${all}"
      data-tooltip="${esc(all ? t("LayoutGroupsTip") : t("LayoutAllTip"))}"><span class="zin-layout-icon" aria-hidden="true"></span>${esc(all ? t("LayoutGroups") : t("LayoutAll"))}</button>
  </nav>`;
}

function activeTab() {
  const saved = localStorage.getItem(TAB_KEY);
  return TABS.includes(saved) ? saved : "all";
}

function barHtml(actor, token) {
  const economy = economyOf(actor);
  const sections = buildSections(actor, economy);
  const tab = activeTab();
  const layout = layoutOf();
  const showActions = (tab === "all") || (tab === "common");
  const showSpells = (tab === "all") || (tab === "spells");
  const showItems = (tab === "all") || (tab === "items");
  const actions = [...sections.weapons.map(weaponHtml), ...sections.common.map(commonHtml)].join("");

  let body;
  if ( layout === "all" ) {
    // Tudo à vista: uma grade só, sem títulos; a barra ganha linhas em vez de rolar.
    const icons = [
      showActions ? actions : "",
      showActions ? sections.features.map(plainHtml).join("") : "",
      showSpells ? sections.spells.map(plainHtml).join("") : "",
      showItems ? sections.items.map(plainHtml).join("") : "",
      (tab === "passives") ? sections.passives.map(plainHtml).join("") : ""
    ].join("");
    body = icons ? `<div class="zin-bar-flat">${icons}</div>${showSpells ? ledgerHtml(sections.slots) : ""}` : "";
  } else {
    body = [
      showActions ? groupHtml("common", t("Section.common"), actions) : "",
      showActions ? groupHtml("features", t("Section.features"), sections.features.map(plainHtml).join("")) : "",
      showSpells ? spellGroupsHtml(sections.spells, sections.slots) : "",
      showItems ? groupHtml("items", t("Section.items"), sections.items.map(plainHtml).join("")) : "",
      (tab === "passives") ? groupHtml("passives", t("Section.passives"), sections.passives.map(plainHtml).join("")) : ""
    ].join("");
  }

  return `${sigilHtml(actor, token)}
    <div class="zin-bar-plate">
      ${crestHtml(economy)}
      <div class="zin-bar-deck">
        <div class="zin-bar-trayframe">
          <button type="button" class="zin-tray-arrow zin-prev" data-action="scroll" data-dir="-1" aria-label="${esc(t("ScrollBack"))}"></button>
          <div class="zin-bar-tray">${body || `<p class="zin-bar-empty">${esc(t("Empty"))}</p>`}</div>
          <button type="button" class="zin-tray-arrow zin-next" data-action="scroll" data-dir="1" aria-label="${esc(t("ScrollMore"))}"></button>
        </div>
        ${tabsHtml(tab, sections, layout)}
      </div>
    </div>
    ${turnHtml(actor, token, economy)}`;
}

/* -------------------------------------------- */
/*  Desenho                                      */
/* -------------------------------------------- */

/** Agenda uma nova medida do espaço livre ao lado do chat (definida ao registrar a barra). */
let scheduleFit = null;

/** Setas e esmaecimento nas pontas da bandeja quando há ícones escondidos para o lado. */
function updateTray() {
  const tray = element?.querySelector(".zin-bar-tray");
  const frame = tray?.parentElement;
  if ( !frame ) return;
  const max = tray.scrollWidth - tray.clientWidth;
  frame.classList.toggle("zin-more-left", tray.scrollLeft > 2);
  frame.classList.toggle("zin-more-right", tray.scrollLeft < max - 2);
}

/**
 * Passar o mouse num ícone acende o que ele gasta: a pedra do turno (Ação, Ação bônus, Reação)
 * e os pilares dos espaços de magia que servem para lançá-lo.
 */
function onPointerOver(event) {
  const slot = event.target.closest(".zin-slot[data-cost], .zin-slot[data-slot]");
  if ( slot?.dataset.cost && ECONOMY_TYPES.includes(slot.dataset.cost) ) element.dataset.hoverCost = slot.dataset.cost;
  else delete element.dataset.hoverCost;
  const key = slot?.dataset.slot;
  for ( const gems of element.querySelectorAll(".zin-slot-gems") ) {
    // Magia de pacto só nos espaços do pacto; as outras em qualquer espaço do círculo dela para cima.
    const fits = !!key && ((key === "pact") ? (gems.dataset.slot === "pact") : (Number(gems.dataset.level) >= Number(key)));
    gems.classList.toggle("zin-lit-up", fits);
  }
}

function onPointerLeave() {
  delete element?.dataset.hoverCost;
  for ( const gems of element?.querySelectorAll(".zin-slot-gems.zin-lit-up") ?? [] ) gems.classList.remove("zin-lit-up");
}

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
  element.addEventListener("pointerover", onPointerOver);
  element.addEventListener("pointerleave", onPointerLeave);
  // Roda do mouse rola a bandeja de ícones para o lado.
  element.addEventListener("wheel", event => {
    const tray = event.target.closest(".zin-bar-tray");
    if ( !tray || (tray.scrollWidth <= tray.clientWidth) || event.shiftKey ) return;
    event.preventDefault();
    tray.scrollLeft += event.deltaY || event.deltaX;
  }, { passive: false });
  element.addEventListener("scroll", updateTray, { capture: true, passive: true });
  return element;
}

function viewOf(actor) {
  const hp = actor.system.attributes?.hp ?? {};
  const pct = Math.min(1, Math.max(0, (Number(hp.value) || 0) / Math.max(1, Number(hp.max) || 1)));
  const economy = economyOf(actor);
  const combat = game.combat;
  return {
    actorId: actor.id,
    hp: Math.round(pct * 100) / 100,
    mv: moveView(actor, state.token, economy).mv,
    eco: Object.fromEntries(ECONOMY_TYPES.map(type => [type, !!economy[type]])),
    turnKey: isMyTurn(actor) ? `${combat.id}.${combat.round}.${combat.turn}` : null
  };
}

/** Movimento só como resposta: o arco da vida desliza, a pedra gasta apaga, e as pedras acendem quando a sua vez chega. */
function animateChanges(el, prev, view) {
  if ( !prev || (prev.actorId !== view.actorId) ) return;
  if ( prev.hp !== view.hp ) {
    const sigil = el.querySelector(".zin-bar-sigil");
    if ( sigil ) {
      sigil.style.setProperty("--hp", prev.hp);
      sigil.classList.add(view.hp < prev.hp ? "zin-hit" : "zin-healed");
      requestAnimationFrame(() => requestAnimationFrame(() => sigil.style.setProperty("--hp", view.hp)));
    }
  }
  if ( prev.mv !== view.mv ) {
    const turn = el.querySelector(".zin-bar-turn");
    if ( turn ) {
      turn.style.setProperty("--mv", prev.mv);
      requestAnimationFrame(() => requestAnimationFrame(() => turn.style.setProperty("--mv", view.mv)));
    }
  }
  for ( const type of ECONOMY_TYPES ) {
    if ( !prev.eco[type] && view.eco[type] ) el.querySelector(`.zin-gem[data-type="${type}"]`)?.classList.add("zin-just-used");
  }
  if ( view.turnKey && (view.turnKey !== prev.turnKey) ) {
    el.classList.remove("zin-turn-start");
    void el.offsetWidth;
    el.classList.add("zin-turn-start");
    setTimeout(() => el.classList.remove("zin-turn-start"), 1800);
  }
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
    lastView = null;
    return;
  }
  const el = ensureElement();
  const scroll = el.querySelector(".zin-bar-tray")?.scrollLeft ?? 0;
  el.dataset.actorId = state.actor.id;
  el.classList.toggle("zin-layout-all", layoutOf() === "all");
  el.innerHTML = barHtml(state.actor, state.token);
  const tray = el.querySelector(".zin-bar-tray");
  // Ajusta ao espaço que o chat deixa antes de repor a rolagem, que depende da largura.
  fitBar(el);
  scheduleFit?.();
  if ( tray ) tray.scrollLeft = scroll;
  updateTray();
  const view = viewOf(state.actor);
  animateChanges(el, lastView, view);
  lastView = view;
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
    case "scroll": {
      const tray = element.querySelector(".zin-bar-tray");
      tray?.scrollBy({ left: Number(target.dataset.dir) * tray.clientWidth * 0.75, behavior: "smooth" });
      return;
    }
    case "tab":
      localStorage.setItem(TAB_KEY, target.dataset.tab);
      return render();
    case "layout":
      localStorage.setItem(LAYOUT_KEY, layoutOf() === "all" ? "groups" : "all");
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
  // Acima da placa (ou do botão, se ele estiver mais alto): nunca cobre os ícones.
  const plateTop = element.querySelector(".zin-bar-plate")?.getBoundingClientRect().top ?? box.top;
  popover.style.bottom = `${Math.round(bar.bottom - Math.min(box.top, plateTop) + 8)}px`;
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

  // O chat abriu, fechou ou mudou de tamanho: a barra ocupa só o espaço que sobra.
  scheduleFit = watchBarFit(() => element, () => {
    closePopover();
    updateTray();
  });

  refreshCombatBar();
}
