/**
 * Compatibilidade com o Plutonium.
 *
 * 1) Botão "Subir de nível": o Plutonium só coloca o botão em fichas que ele conhece,
 *    pelo nome da classe da ficha. Durante o aviso de render da ficha Zintharion,
 *    apresentamos a ficha com um nome que ele reconhece e cujo único alvo é o
 *    elemento `.level-information` — que existe só na nossa ficha, num espaço reservado.
 *    Assim o botão aparece no topo da ficha, ao lado dos descansos, sem afetar a ficha padrão.
 *
 * 2) Diamante Astral na Loja de Equipamentos: o Plutonium soma só PC/PP/PE/PO/PL ao calcular
 *    o dinheiro disponível, então o DA era ignorado (e podia até ser zerado após uma compra).
 *    Aqui incluímos as moedas extras do sistema (DA) nessa soma.
 */
import { MODULE_ID } from "../constants.mjs";

const PLUTONIUM_ID = "plutonium";

/** Nome de ficha que o Plutonium associa ao alvo `.level-information`. */
const LEVEL_UP_SHEET_ALIAS = "Tidy5eSheet";

const STANDARD_COINS = ["cp", "sp", "ep", "gp", "pp"];

const PATCHED = Symbol.for(`${MODULE_ID}.plutoniumPatched`);

const isPlutoniumActive = () => !!game.modules?.get(PLUTONIUM_ID)?.active;

/* -------------------------------------------- */
/*  Botão de subir de nível                     */
/* -------------------------------------------- */

const aliasCache = new WeakMap();

function getAlias(cls) {
  let alias = aliasCache.get(cls);
  if ( !alias ) {
    // Subclasse vazia: mesmos dados estáticos da ficha, só o nome muda.
    alias = class extends cls {};
    Object.defineProperty(alias, "name", { value: LEVEL_UP_SHEET_ALIAS });
    aliasCache.set(cls, alias);
  }
  return alias;
}

/**
 * Precisa ser chamado quando o script carrega (antes do "ready"), para rodar
 * antes do aviso de render do Plutonium, que é registrado no "ready" dele.
 */
export function registerPlutoniumLevelUp() {
  Hooks.on("renderActorSheetV2", app => {
    try {
      if ( !app?.options?.classes?.includes("zintharion-layout") ) return;
      if ( !isPlutoniumActive() ) return;
      const cls = app.constructor;
      Object.defineProperty(app, "constructor", { value: getAlias(cls), configurable: true, writable: true });
      // O Plutonium lê o nome na hora; depois do aviso a ficha volta ao normal.
      queueMicrotask(() => { delete app.constructor; });
    } catch (err) {
      console.warn(`${MODULE_ID} | Plutonium: botão de nível`, err);
    }
  });
}

/* -------------------------------------------- */
/*  Diamante Astral na loja                     */
/* -------------------------------------------- */

const extraCoins = () => Object.keys(CONFIG.DND5E.currencies ?? {}).filter(k => !STANDARD_COINS.includes(k));

/** Valor em peças de cobre das moedas extras (DA) guardadas no estado da loja. */
function extraCoinsAsCopper(state) {
  const currencies = CONFIG.DND5E.currencies;
  const cpPerGp = currencies.cp?.conversion ?? 100;
  let total = 0;
  for ( const coin of extraCoins() ) {
    const conversion = currencies[coin]?.conversion;
    if ( !conversion ) continue;
    total += (Number(state?.[coin]) || 0) * (cpPerGp / conversion);
  }
  return total;
}

/** Encontra o protótipo dono de `_getAvailableCp` e inclui o DA na soma. */
function patchCurrencyManager(instance) {
  let proto = Object.getPrototypeOf(instance);
  while ( proto && !Object.prototype.hasOwnProperty.call(proto, "_getAvailableCp") ) proto = Object.getPrototypeOf(proto);
  if ( !proto ) return false;

  const original = proto._getAvailableCp;
  if ( original[PATCHED] ) return true;
  // Se uma versão futura do Plutonium já somar todas as moedas do sistema, não mexe.
  if ( /getCurrencyDenominations|\bda\b/.test(String(original)) ) return true;

  const wrapped = function() {
    return original.call(this) + extraCoinsAsCopper(this._state);
  };
  wrapped[PATCHED] = true;
  proto._getAvailableCp = wrapped;
  console.log(`${MODULE_ID} | Plutonium: Diamante Astral incluído no dinheiro da Loja de Equipamentos.`);
  return true;
}

export function patchPlutoniumCurrency() {
  if ( !isPlutoniumActive() || !extraCoins().length ) return;
  const BaseComponent = globalThis.BaseComponent;
  const original = BaseComponent?.prototype?._proxyAssignSimple;
  if ( (typeof original !== "function") || original[PATCHED] ) return;

  let done = false;
  const wrapped = function(hookProp, ...args) {
    // A loja carrega o dinheiro do personagem por aqui; na primeira vez, corrigimos a soma.
    if ( !done && (hookProp === "state") && (typeof this?._getAvailableCp === "function")
      && (typeof this?.setCurrencyFromActor === "function") ) {
      try { done = patchCurrencyManager(this); } catch (err) {
        done = true;
        console.warn(`${MODULE_ID} | Plutonium: moedas`, err);
      }
    }
    return original.call(this, hookProp, ...args);
  };
  wrapped[PATCHED] = true;
  BaseComponent.prototype._proxyAssignSimple = wrapped;
}

/* -------------------------------------------- */
/*  Botão "Plutonium Import" no topo da janela  */
/* -------------------------------------------- */

/** Acha o controle "Plutonium Import" entre os controles do menu ⋮ da ficha. */
function findImportControl(app) {
  if ( typeof app._headerControlButtons !== "function" ) return null;
  for ( const control of app._headerControlButtons() ) {
    const icon = String(control.icon ?? "");
    if ( /\bfa-atom\b|\bfa-d-and-d\b/.test(icon) || (control.label === "Plutonium Import") ) return control;
  }
  return null;
}

/**
 * Abre o "Plutonium Import" desta ficha (usado pelo aviso de montagem de fichas vindas do site).
 * @returns {boolean} false se o Plutonium não estiver ativo ou a ficha não tiver o controle.
 */
export function openPlutoniumImport(app, event) {
  if ( !isPlutoniumActive() ) return false;
  const control = findImportControl(app);
  if ( typeof control?.onClick !== "function" ) return false;
  control.onClick(event);
  return true;
}

/**
 * Coloca o atalho do "Plutonium Import" na barra superior da janela, ao lado do menu ⋮.
 * O item continua existindo no menu; aqui é só um botão visível para ele.
 */
export function addPlutoniumImportButton(app) {
  const header = app.element?.querySelector(".window-header");
  if ( !header || header.querySelector(".zin-plut-import") ) return;
  if ( !isPlutoniumActive() || !app.isEditable ) return;

  const control = findImportControl(app);
  if ( !control ) return;

  const label = game.i18n.localize(control.label);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `header-control icon ${control.icon} zin-plut-import`;
  btn.dataset.tooltip = label;
  btn.setAttribute("aria-label", label);
  btn.addEventListener("pointerdown", event => event.stopPropagation());
  btn.addEventListener("dblclick", event => event.stopPropagation());
  btn.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    // Busca de novo na hora do clique (permissões podem ter mudado).
    const current = findImportControl(app);
    if ( typeof current?.onClick === "function" ) current.onClick(event);
  });

  const toggle = header.querySelector('[data-action="toggleControls"]');
  if ( toggle ) toggle.before(btn);
  else header.append(btn);
}

/* -------------------------------------------- */
/*  API do Plutonium                            */
/* -------------------------------------------- */

/** API pública do Plutonium (null se ele não estiver ativo). */
export function plutoniumApi() {
  if ( !isPlutoniumActive() ) return null;
  return game.modules.get(PLUTONIUM_ID)?.api ?? globalThis.plutonium ?? null;
}

/** A pessoa pode importar pelo Plutonium? (configuração "papel mínimo" dele) */
export function canPlutoniumImport() {
  const api = plutoniumApi();
  if ( !api?.importer ) return false;
  let minimum = 1;
  try { minimum = api.config?.getValue?.("import", "minimumRole") ?? 1; } catch (err) { /* padrão: jogador */ }
  return game.user.role >= minimum;
}

/**
 * Lê "nome|livro" (formato do site e do 5etools) ou { name, source }.
 * @returns {{name: string, source: string}|null}
 */
export function parseRef(ref) {
  if ( !ref ) return null;
  if ( typeof ref === "object" ) return ref.name ? { name: String(ref.name), source: ref.source ? String(ref.source) : "" } : null;
  const [name, source=""] = String(ref).split("|").map(s => s.trim());
  return name ? { name, source } : null;
}

/**
 * Entrada do 5etools (oficial ou homebrew carregada no Plutonium) por nome e livro.
 * @param {string} prop  Tipo no 5etools: class, race, background, feat, spell, item, monster...
 */
export async function findPlutoniumEntry(prop, ref) {
  const { UrlUtil, DataLoader } = globalThis;
  const build = UrlUtil?.URL_TO_HASH_BUILDER?.[prop];
  if ( !ref?.name || !ref?.source || (typeof build !== "function") || (typeof DataLoader?.pCacheAndGet !== "function") ) return null;
  try {
    return (await DataLoader.pCacheAndGet(prop, ref.source, build({ name: ref.name, source: ref.source }), { isSilent: true })) ?? null;
  } catch (err) {
    console.warn(`${MODULE_ID} | Plutonium: ${prop} "${ref.name}|${ref.source}" não encontrado`, err);
    return null;
  }
}

/** Importador do Plutonium para um tipo, já ligado a esta ficha (como no arrastar do 5etools). */
async function getImporter(api, prop, actor) {
  const probe = await api.importer.pGetImporter({ prop });
  if ( !probe ) return null;
  const imp = new probe.constructor({ actor });
  await imp.pInit();
  return imp;
}

/**
 * Importa nesta ficha uma entrada do 5etools com o importador do Plutonium.
 * Quando há escolhas (classe, espécie, antecedente), abre o assistente dele já na entrada certa.
 * @returns {Promise<boolean>} false se o Plutonium não estiver ativo ou a entrada não existir.
 */
export async function importPlutoniumEntry(actor, prop, ref) {
  const api = plutoniumApi();
  if ( !api?.importer?.pGetImporter || !api.importer.ImportOpts || !canPlutoniumImport() ) return false;
  const ent = await findPlutoniumEntry(prop, parseRef(ref));
  if ( !ent ) return false;
  const imp = await getImporter(api, prop, actor);
  if ( !imp ) return false;
  const helper = api.importer.ActorMultiImportHelper ? new api.importer.ActorMultiImportHelper({ actor }) : null;
  await imp.pImportEntry(ent, new api.importer.ImportOpts({ actor }));
  await helper?.pDoFinalize?.();
  return true;
}

/** Espécie com subespécie: no 5etools as duas viram uma entrada só, "Espécie (Subespécie)". */
export async function importPlutoniumSpecies(actor, species) {
  const sub = species?.subrace;
  if ( sub?.name ) {
    const merged = { name: `${species.name} (${sub.name})`, source: sub.source || species.source };
    if ( await findPlutoniumEntry("race", merged) ) return importPlutoniumEntry(actor, "race", merged);
  }
  return importPlutoniumEntry(actor, "race", species);
}

/** Abre o importador do Plutonium desta ficha já num modo (magias, talentos, itens...). */
export async function openPlutoniumImporter(actor, modeId) {
  const api = plutoniumApi();
  if ( !api?.importer?.pOpen || !canPlutoniumImport() ) return false;
  await api.importer.pOpen({ actor, modeId });
  return true;
}

/* -------------------------------------------- */
/*  Itens do site com dados do Plutonium        */
/* -------------------------------------------- */

let itemNameIndex = null;

/** Índice nome → entrada de todos os itens do Plutonium (oficiais e homebrew), montado uma vez. */
async function plutoniumItemsByName() {
  if ( itemNameIndex ) return itemNameIndex;
  const { DataLoader } = globalThis;
  const index = new Map();
  if ( DataLoader?.pCacheAndGetAllSite ) {
    const lists = await Promise.all([
      DataLoader.pCacheAndGetAllSite("item", { isSilent: true }),
      DataLoader.pCacheAndGetAllBrew?.("item", { isSilent: true })
    ].map(p => Promise.resolve(p).catch(() => [])));
    for ( const ent of lists.flat() ) {
      const key = ent?.name?.toLowerCase();
      if ( key && !index.has(key) ) index.set(key, ent);
    }
  }
  itemNameIndex = index;
  return index;
}

/**
 * Dados completos de um item pelo Plutonium (ataque, dano, propriedades, atividades), sem criar nada.
 * Com livro, busca a entrada exata; só com nome, procura pelo nome (em inglês, como no 5etools).
 * @returns {Promise<object|null>} Dados prontos para criar o item no ator.
 */
export async function plutoniumItemData(actor, ref) {
  const api = plutoniumApi();
  ref = parseRef(ref);
  if ( !api?.importer?.pGetImporter || !api.importer.ImportOpts || !ref ) return null;
  try {
    const ent = ref.source ? await findPlutoniumEntry("item", ref)
      : (await plutoniumItemsByName()).get(ref.name.toLowerCase());
    if ( !ent ) return null;
    const imp = await getImporter(api, "item", actor);
    const summary = await imp?.pImportEntry(ent, new api.importer.ImportOpts({ actor, isDataOnly: true }));
    const doc = summary?.imported?.[0]?.document;
    if ( !doc ) return null;
    const data = foundry.utils.deepClone(doc.toObject?.() ?? doc);
    delete data._id;
    return data;
  } catch (err) {
    console.warn(`${MODULE_ID} | Plutonium: dados do item "${ref.name}"`, err);
    return null;
  }
}

/**
 * Referência do 5etools guardada pelo Plutonium no item (nome|livro), para o site.
 * O código do Plutonium é "nome_livro" em minúsculas; o nome do item no Foundry mantém as maiúsculas.
 */
export function plutoniumRefOf(item) {
  const flags = item?.flags?.[PLUTONIUM_ID];
  if ( !flags?.source || !flags?.hash ) return null;
  const prop = flags.propDroppable ?? null;
  // 1) Nome exato, se a entrada já estiver carregada no Plutonium.
  let name = null;
  try { name = globalThis.DataLoader?.getFromCache?.(prop ?? flags.page, flags.source, flags.hash)?.name ?? null; } catch (err) { /* sem cache */ }
  // 2) Subclasse: o código é o da classe + a subclasse; o nome do item (em inglês, do Plutonium) é o da subclasse.
  if ( !name && (prop === "subclass") ) name = item.name;
  // 3) Primeira parte do código ("nome_livro", em minúsculas).
  if ( !name ) {
    const [encoded] = String(flags.hash).split(globalThis.HASH_PART_SEP ?? ",")[0].split(globalThis.HASH_LIST_SEP ?? "_");
    try { name = decodeURIComponent(encoded); } catch (err) { name = encoded; }
    if ( item.name?.toLowerCase() === name.toLowerCase() ) name = item.name;
  }
  return { name, source: String(flags.source), prop };
}

/* -------------------------------------------- */
/*  Atalhos do Plutonium nas abas               */
/* -------------------------------------------- */

/** Botões por aba: importador já no modo certo, e a Loja no Inventário. */
const TAB_SHORTCUTS = {
  inventory: [
    { modeId: "items", icon: "fa-solid fa-book-atlas", label: "ImportItems" },
    { shop: true, icon: "fa-solid fa-store", label: "OpenShop" }
  ],
  features: [
    { modeId: "feats", icon: "fa-solid fa-medal", label: "ImportFeats" },
    { modeId: "other-options-and-features", icon: "fa-solid fa-book-atlas", label: "ImportOptions" }
  ],
  spells: [
    { modeId: "spells", icon: "fa-solid fa-book-atlas", label: "ImportSpells" }
  ]
};

/**
 * Coloca os atalhos do Plutonium na barra de busca de Inventário, Características e Magias.
 * Só aparecem para quem pode editar a ficha e importar pelo Plutonium.
 */
export function addPlutoniumTabButtons(app) {
  const actor = app.actor ?? app.document;
  if ( !app.isEditable || !canPlutoniumImport() ) return;
  const api = plutoniumApi();
  for ( const [tab, shortcuts] of Object.entries(TAB_SHORTCUTS) ) {
    const bar = app.element?.querySelector(`.tab[data-tab="${tab}"] .inventory-element > .middle`);
    if ( !bar || bar.querySelector(".zin-plut-tools") ) continue;
    const group = document.createElement("div");
    group.className = "zin-plut-tools";
    for ( const shortcut of shortcuts ) {
      if ( shortcut.shop && (typeof api?.equipmentShop?.pOpen !== "function") ) continue;
      const label = game.i18n.localize(`ZINTHARION.Plutonium.${shortcut.label}`);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "zin-tool zin-plut-tool always-interactive";
      btn.dataset.tooltip = label;
      btn.setAttribute("aria-label", label);
      btn.innerHTML = `<i class="${shortcut.icon}" inert></i>`;
      btn.addEventListener("click", async event => {
        event.preventDefault();
        event.stopPropagation();
        try {
          if ( shortcut.shop ) await api.equipmentShop.pOpen({ actor });
          else await openPlutoniumImporter(actor, shortcut.modeId);
        } catch (err) {
          console.error(`${MODULE_ID} | Plutonium`, err);
          ui.notifications.error(game.i18n.localize("ZINTHARION.Plutonium.OpenFailed"));
        }
      });
      group.append(btn);
    }
    if ( group.children.length ) bar.append(group);
  }
}
