/**
 * Inventário guardado: itens que o personagem tem mas não carrega (casa, banco, carroça).
 *
 * - O item continua na ficha (e no site), com a marca "stored". Guardado, não pesa, não fica
 *   equipado nem sintonizado, não dá efeitos e não pode ser usado. Um recipiente leva o conteúdo.
 * - Só o Mestre abre e fecha: por personagem ou para todos (Painel Grupo, ficha, comando /guardado).
 *   A permissão fica numa configuração do mundo, que o jogador não consegue gravar.
 * - Fechado, o jogador vê a lista e pede o item; o Mestre aprova ou recusa no chat.
 * - Todo movimento vai para o chat.
 *
 * As travas rodam no navegador de quem faz a mudança (é como o Foundry funciona: o jogador é dono
 * da ficha). Seguram a interface inteira; quem mexe pelo console ainda aparece sem registro no chat.
 */
import { MODULE_ID } from "./constants.mjs";
import { wrapMethod } from "./compat/wrap.mjs";
import { PHYSICAL_TYPES } from "./sync/fields.mjs";

const FLAG = "stored";
const REQUEST_FLAG = "storageRequest";
const ACCESS = "storageAccess";
/** Avisa as janelas abertas que a permissão mudou. */
export const ACCESS_HOOK = "zintharion.storageAccess";

const { DialogV2 } = foundry.applications.api;
const t = (key, data) => (data ? game.i18n.format(`ZINTHARION.Storage.${key}`, data) : game.i18n.localize(`ZINTHARION.Storage.${key}`));
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const qtyOf = item => Math.max(0, Math.floor(Number(item._source.system.quantity ?? 1) || 0));

/* -------------------------------------------- */
/*  Estado                                      */
/* -------------------------------------------- */

const parentOf = item => {
  const id = item?.system?.container;
  return id ? (item.actor?.items.get(id) ?? null) : null;
};

/**
 * O mesmo que isStored, para usar dentro dos cálculos do sistema: um erro aqui deixaria o personagem
 * sem os dados derivados, e a ficha não abriria.
 */
function safeStored(item) {
  try { return isStored(item); } catch (err) {
    console.warn(`${MODULE_ID} | Inventário guardado`, err);
    return false;
  }
}

/** O item está guardado, ele mesmo ou dentro de um recipiente guardado. */
export function isStored(item) {
  const seen = new Set();
  for ( let i = item; i?.actor && !seen.has(i.id); i = parentOf(i) ) {
    seen.add(i.id);
    if ( i.flags?.[MODULE_ID]?.[FLAG] ) return true;
  }
  return false;
}

export const storedItems = actor => actor.items.filter(i => PHYSICAL_TYPES.includes(i.type) && isStored(i))
  .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));

function access() {
  let value = {};
  try { value = game.settings.get(MODULE_ID, ACCESS) ?? {}; } catch { /* antes do registro */ }
  return { all: value.all === true, actors: Array.isArray(value.actors) ? value.actors : [] };
}

export const isOpenForAll = () => access().all;

export function isStorageOpen(actor) {
  const { all, actors } = access();
  return all || actors.includes(actor?.id);
}

/** Pode mexer agora: o Mestre sempre, o jogador só com o inventário aberto. */
const canMove = actor => game.user.isGM || isStorageOpen(actor);

/* -------------------------------------------- */
/*  Abrir e fechar (Mestre)                     */
/* -------------------------------------------- */

async function card({ title, body, actor, ...data }) {
  const Message = ChatMessage.implementation;
  return Message.create({
    speaker: actor ? Message.getSpeaker({ actor }) : Message.getSpeaker({ alias: game.user.name }),
    content: cardHtml(title, body),
    ...data
  });
}

const cardHtml = (title, body) => `<div class="zin-chat-card zin-storage-card">
  <header><i class="fas fa-box-archive" inert></i> ${esc(title)}</header><p>${body}</p></div>`;

/** Abre ou fecha para todos. */
export async function setStorageForAll(open) {
  if ( !game.user.isGM ) return void ui.notifications.warn(t("OnlyGM"));
  const now = access();
  if ( open ? now.all : (!now.all && !now.actors.length) ) {
    return void ui.notifications.info(t(open ? "AlreadyOpen" : "AlreadyClosed"));
  }
  await game.settings.set(MODULE_ID, ACCESS, { all: !!open, actors: [] });
  await card({ title: t("Title"), body: esc(t(open ? "OpenedAll" : "ClosedAll")) });
}

/** Abre ou fecha para um personagem. */
export async function setStorageFor(actor, open) {
  if ( !game.user.isGM ) return void ui.notifications.warn(t("OnlyGM"));
  if ( !actor || (isStorageOpen(actor) === !!open) ) return;
  const now = access();
  // Aberto para todos e fechando um: os outros continuam abertos.
  const base = now.all ? game.actors.filter(a => a.type === "character").map(a => a.id) : now.actors;
  const actors = new Set(base);
  if ( open ) actors.add(actor.id);
  else actors.delete(actor.id);
  await game.settings.set(MODULE_ID, ACCESS, { all: false, actors: [...actors] });
  await card({ title: t("Title"), body: esc(t(open ? "OpenedOne" : "ClosedOne", { name: actor.name })) });
}

/**
 * Resgate: devolve tudo o que está guardado ao inventário normal, sem precisar abrir a ficha.
 * Quem estava dentro de um recipiente continua dentro dele.
 */
export async function recoverStorage(actor) {
  if ( !game.user.isGM ) return void ui.notifications.warn(t("OnlyGM"));
  const marked = actor.items.filter(i => i.flags?.[MODULE_ID]?.[FLAG]);
  if ( !marked.length ) return void ui.notifications.info(t("NothingToRecover", { name: actor.name }));
  await actor.updateEmbeddedDocuments("Item", marked.map(i => ({ _id: i.id, [`flags.${MODULE_ID}.${FLAG}`]: null })), { zinStorage: true });
  await card({ title: t("Title"), body: esc(t("Recovered", { name: actor.name, count: marked.length })) });
}

const COMMAND = /^\/(guardado|storage)\b\s*(\S*)\s*(.*)$/i;

/** /guardado (alterna para todos), /guardado abrir|fechar [nome do personagem]. */
function onChatCommand(_log, message) {
  const text = String(message ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim();
  const match = COMMAND.exec(text);
  if ( !match ) return;
  const [, , verb, rest] = match;
  const fail = err => console.error(`${MODULE_ID} | Inventário guardado`, err);
  const word = verb.toLowerCase();
  const recover = ["recuperar", "recover"].includes(word);
  const open = ["abrir", "liberar", "destrancar", "open"].includes(word) ? true
    : ["fechar", "bloquear", "trancar", "close"].includes(word) ? false
    : (word ? null : !access().all);
  if ( !game.user.isGM ) ui.notifications.warn(t("OnlyGM"));
  else if ( (open === null) && !recover || (recover && !rest.trim()) ) ui.notifications.warn(t("CommandHelp"));
  else if ( rest.trim() ) {
    const name = rest.trim().toLowerCase();
    const found = game.actors.filter(a => (a.type === "character") && a.name.toLowerCase().startsWith(name));
    if ( found.length !== 1 ) ui.notifications.warn(t(found.length ? "ManyFound" : "NotFound", { name: rest.trim() }));
    else (recover ? recoverStorage(found[0]) : setStorageFor(found[0], open)).catch(fail);
  }
  else setStorageForAll(open).catch(fail);
  return false;
}

/** Começou um combate: fecha para todos (se a opção estiver ligada). */
function onCombatStart() {
  if ( !game.user.isGM || !game.settings.get(MODULE_ID, "storageCloseOnCombat") ) return;
  const now = access();
  if ( now.all || now.actors.length ) setStorageForAll(false).catch(err => console.error(`${MODULE_ID} | Inventário guardado`, err));
}

/* -------------------------------------------- */
/*  Guardar e pegar                             */
/* -------------------------------------------- */

/** Dados do item que precisam ser iguais para duas pilhas virarem uma. */
function stackKey(item) {
  const { quantity, equipped, attuned, container, ...system } = item.toObject().system;
  return JSON.stringify([item.type, item.name, system]);
}

function findTwin(item, stored) {
  if ( item.type === "container" ) return null;
  const key = stackKey(item);
  return item.actor.items.find(i => (i !== item) && (i.type === item.type) && (i.name === item.name)
    && (isStored(i) === stored) && !i.system.container && !i.system.equipped && !i.system.attuned && (stackKey(i) === key)) ?? null;
}

const contentsOf = container => container.actor.items.filter(i => {
  const seen = new Set();
  for ( let p = parentOf(i); p && !seen.has(p.id); p = parentOf(p) ) {
    seen.add(p.id);
    if ( p === container ) return true;
  }
  return false;
});

/**
 * Guarda ou pega um item, inteiro ou parte da pilha, e registra no chat.
 * @returns {Promise<boolean>}  Se moveu.
 */
export async function moveItem(item, quantity, store) {
  const actor = item?.actor;
  if ( !actor?.isOwner || !PHYSICAL_TYPES.includes(item.type) || (isStored(item) === store) ) return false;
  if ( !canMove(actor) ) {
    ui.notifications.warn(t("Closed"));
    return false;
  }
  const total = qtyOf(item);
  const asked = Math.floor(Number(quantity));
  const qty = (item.type === "container") || !Number.isFinite(asked) ? total : Math.min(total, Math.max(1, asked));
  const options = { zinStorage: true };
  const mark = store ? { at: Date.now() } : null;
  const twin = findTwin(item, store);

  if ( twin ) {
    await twin.update({ "system.quantity": qtyOf(twin) + qty }, options);
    if ( qty >= total ) await item.delete(options);
    else await item.update({ "system.quantity": total - qty }, options);
  }
  else if ( qty >= total ) {
    const state = { "system.equipped": false, "system.attuned": false };
    const updates = [{ _id: item.id, ...state, "system.container": null, [`flags.${MODULE_ID}.${FLAG}`]: mark }];
    if ( store && (item.type === "container") ) {
      for ( const i of contentsOf(item) ) if ( i.system.equipped || i.system.attuned ) updates.push({ _id: i.id, ...state });
    }
    await actor.updateEmbeddedDocuments("Item", updates, options);
  }
  else {
    const copy = item.toObject();
    delete copy._id;
    Object.assign(copy.system, { quantity: qty, equipped: false, attuned: false, container: null });
    copy.flags[MODULE_ID] = { ...copy.flags[MODULE_ID], [FLAG]: mark };
    // A parte separada é um item novo para o site.
    delete copy.flags[MODULE_ID].siteItemId;
    const created = await actor.createEmbeddedDocuments("Item", [copy], options);
    if ( !created?.length ) return false;
    await item.update({ "system.quantity": total - qty }, options);
  }
  await card({ title: t("Title"), actor,
    body: t(store ? "LogStore" : "LogTake", { name: `<b>${esc(actor.name)}</b>`, qty, item: `<b>${esc(item.name)}</b>` }) });
  return true;
}

/* ---------- Janelas ---------- */

const qtyField = (max, value) => `<div class="form-group"><label>${esc(t("Quantity"))}</label>
  <input type="number" name="qty" min="1" max="${max}" step="1" value="${value}"></div>`;

/** Pergunta quantos, se for uma pilha. Devolve null se a pessoa desistiu. */
async function askQuantity(item, title, label) {
  const max = qtyOf(item);
  if ( (max <= 1) || (item.type === "container") ) return max;
  return DialogV2.prompt({
    window: { title },
    content: `<p>${esc(item.name)} (${max})</p>${qtyField(max, max)}`,
    ok: { label, callback: (_event, button) => button.form.elements.qty.valueAsNumber },
    rejectClose: false
  });
}

/** Escolhe um item carregado para guardar. */
async function chooseAndStore(actor) {
  const carried = actor.items.filter(i => PHYSICAL_TYPES.includes(i.type) && !isStored(i) && (qtyOf(i) > 0))
    .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
  if ( !carried.length ) return void ui.notifications.info(t("NothingCarried"));
  const choices = carried.map(i => `<option value="${i.id}">${esc(i.name)}${qtyOf(i) > 1 ? ` (${qtyOf(i)})` : ""}</option>`).join("");
  const id = await DialogV2.prompt({
    window: { title: t("StoreTitle") },
    content: `<div class="form-group"><label>${esc(t("Item"))}</label><select name="item">${choices}</select></div>
      <p class="hint">${esc(t("StoreHint"))}</p>`,
    ok: { label: t("Store"), callback: (_event, button) => button.form.elements.item.value },
    rejectClose: false
  });
  await storeItem(actor.items.get(id));
}

async function storeItem(item) {
  if ( !item ) return;
  const qty = await askQuantity(item, t("StoreTitle"), t("Store"));
  if ( qty ) await moveItem(item, qty, true);
}

async function takeItem(item) {
  const open = canMove(item.actor);
  const qty = await askQuantity(item, t(open ? "TakeTitle" : "RequestTitle"), t(open ? "Take" : "Ask"));
  if ( !qty ) return;
  // O Mestre pode ter aberto ou fechado enquanto a janela estava na tela.
  if ( canMove(item.actor) ) await moveItem(item, qty, false);
  else await requestItem(item, qty);
}

/* -------------------------------------------- */
/*  Pedido ao Mestre                            */
/* -------------------------------------------- */

const requestOf = message => message.flags?.[MODULE_ID]?.[REQUEST_FLAG] ?? null;

async function requestItem(item, qty) {
  const actor = item.actor;
  const pending = game.messages.some(m => {
    const r = requestOf(m);
    return r && !r.status && (r.itemUuid === item.uuid);
  });
  if ( pending ) return void ui.notifications.info(t("AlreadyAsked"));
  await card({
    title: t("RequestTitle"), actor,
    body: t("RequestText", { name: `<b>${esc(actor.name)}</b>`, qty, item: `<b>${esc(item.name)}</b>` }),
    whisper: game.users.filter(u => u.isGM).map(u => u.id),
    flags: { [MODULE_ID]: { [REQUEST_FLAG]: { itemUuid: item.uuid, qty } } }
  });
  ui.notifications.info(t("Asked"));
}

const answering = new Set();

async function answerRequest(message, approve) {
  const request = requestOf(message);
  if ( !game.user.isGM || !request || request.status || answering.has(message.id) ) return;
  answering.add(message.id);
  try {
    const item = await fromUuid(request.itemUuid);
    // O autor do pedido precisa ser dono da ficha, e o item precisa continuar guardado.
    const valid = item?.actor && isStored(item) && item.actor.testUserPermission(message.author, "OWNER");
    let status = "denied";
    if ( approve ) status = valid && await moveItem(item, request.qty, false) ? "approved" : "gone";
    await message.update({ [`flags.${MODULE_ID}.${REQUEST_FLAG}.status`]: status });
  } finally {
    answering.delete(message.id);
  }
}

function onRenderMessage(message, html) {
  const request = requestOf(message);
  const root = html?.querySelector?.(".zin-storage-card");
  if ( !request || !root ) return;
  const row = document.createElement("div");
  row.className = "zin-storage-answer";
  if ( request.status ) row.textContent = t(`Status.${request.status}`);
  else if ( !game.user.isGM ) row.textContent = t("Status.pending");
  else {
    for ( const approve of [true, false] ) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = t(approve ? "Approve" : "Deny");
      button.addEventListener("click", () => answerRequest(message, approve)
        .catch(err => console.error(`${MODULE_ID} | Pedido de item`, err)));
      row.append(button);
    }
  }
  root.append(row);
}

/* -------------------------------------------- */
/*  Travas                                      */
/* -------------------------------------------- */

let lastWarning = 0;
function warnClosed() {
  if ( (Date.now() - lastWarning) < 1500 ) return;
  lastWarning = Date.now();
  ui.notifications.warn(t("Closed"));
}

const ownFlags = data => data?.flags?.[MODULE_ID];
const isEmptyChange = changes => Object.entries(foundry.utils.flattenObject(changes))
  .every(([key, value]) => (key === "_id") || key.startsWith("_stats") || foundry.utils.isEmpty(value) && (typeof value === "object") && (value !== null));

function onPreUpdateItem(item, changes) {
  const actor = item.actor;
  if ( !actor || !PHYSICAL_TYPES.includes(item.type) ) return;
  const system = changes.system ?? {};
  const flags = ownFlags(changes) ?? {};

  if ( !canMove(actor) ) {
    let blocked = false;
    const strip = (object, key) => {
      if ( !(key in object) ) return;
      delete object[key];
      blocked = true;
    };
    const stored = isStored(item);
    // Marcar ou desmarcar como guardado só com o inventário aberto.
    strip(flags, FLAG);
    strip(flags, `-=${FLAG}`);
    if ( changes.flags ) strip(changes.flags, `-=${MODULE_ID}`);
    if ( stored ) for ( const key of ["quantity", "container"] ) strip(system, key);
    else if ( system.container && isStored(actor.items.get(system.container)) ) strip(system, "container");
    if ( blocked ) {
      warnClosed();
      if ( isEmptyChange(changes) ) return false;
    }
  }

  // Guardado (ou indo ser) não fica equipado nem sintonizado, venha a mudança da ficha ou do site.
  const target = system.container ? actor.items.get(system.container) : null;
  const goesStored = FLAG in flags ? !!flags[FLAG] : ("container" in system ? (!!item.flags?.[MODULE_ID]?.[FLAG] || isStored(target)) : isStored(item));
  if ( !goesStored ) return;
  for ( const key of ["equipped", "attuned"] ) {
    if ( (key in system) || item._source.system[key] ) foundry.utils.setProperty(changes, `system.${key}`, false);
  }
}

function onPreCreateItem(item, _data, options) {
  if ( !item.actor || !PHYSICAL_TYPES.includes(item.type) ) return;
  const marked = !!item.flags?.[MODULE_ID]?.[FLAG];
  const inside = isStored(parentOf(item));
  if ( !marked && !inside ) return;
  if ( !canMove(item.actor) ) {
    warnClosed();
    return false;
  }
  // Cópia arrastada de outra ficha chega como item carregado.
  if ( marked && !options?.zinStorage ) item.updateSource({ [`flags.${MODULE_ID}.${FLAG}`]: null });
}

function onPreDeleteItem(item) {
  if ( !item.actor || !isStored(item) || canMove(item.actor) ) return;
  warnClosed();
  return false;
}

/** Arrastar um item guardado para outra ficha: só com o inventário aberto. */
function onDropOnSheet(_actor, _sheet, data) {
  if ( data?.type !== "Item" || !data.uuid ) return;
  let item = null;
  try { item = fromUuidSync(data.uuid); } catch { /* compêndio não carregado */ }
  if ( !item?.actor || !isStored(item) || canMove(item.actor) ) return;
  warnClosed();
  return false;
}

/** Usar um item guardado, ou algo que gasta um item guardado, não funciona. */
function onPreUse(activity) {
  const item = activity?.item;
  if ( !item?.actor ) return;
  const spends = [...(activity.consumption?.targets ?? [])]
    .map(c => item.actor.items.get(c.target)).find(i => i && isStored(i));
  const stored = isStored(item) ? item : spends;
  if ( !stored ) return;
  ui.notifications.warn(t("CannotUse", { item: stored.name }));
  return false;
}

/** Envolve um getter do sistema onde quer que ele esteja na cadeia de protótipos. */
function wrapGetter(prototype, name, fn) {
  let owner = prototype;
  while ( owner && !Object.getOwnPropertyDescriptor(owner, name) ) owner = Object.getPrototypeOf(owner);
  const original = owner && Object.getOwnPropertyDescriptor(owner, name).get;
  if ( !original ) return false;
  Object.defineProperty(prototype, name, {
    configurable: true,
    get() { return fn.call(this, original.call(this)); }
  });
  return true;
}

/** O que o sistema calcula com o item: peso, efeitos e munição. */
function patchSystem() {
  const missing = [];
  for ( const type of PHYSICAL_TYPES ) {
    const ok = wrapMethod(`CONFIG.Item.dataModels.${type}.prototype.totalWeightIn`, CONFIG.Item.dataModels[type]?.prototype,
      "totalWeightIn", function(wrapped, ...args) {
        // Chama o original sempre: o libWrapper desliga quem pula essa chamada.
        const weight = wrapped(...args);
        return safeStored(this.parent) ? 0 : weight;
      });
    if ( !ok ) missing.push(`${type}.totalWeightIn`);
  }
  if ( !wrapGetter(CONFIG.Item.documentClass.prototype, "areEffectsSuppressed", function(value) {
    return value || safeStored(this);
  }) ) missing.push("areEffectsSuppressed");
  if ( !wrapGetter(CONFIG.Item.dataModels.weapon?.prototype, "ammunitionOptions", function(value) {
    if ( !Array.isArray(value) ) return value;
    return value.filter(o => !safeStored(o.item ?? this.parent?.actor?.items.get(o.value)));
  }) ) missing.push("weapon.ammunitionOptions");
  if ( missing.length ) console.warn(`${MODULE_ID} | Inventário guardado: o dnd5e mudou e faltou ajustar`, missing);
}

/* -------------------------------------------- */
/*  Ficha                                       */
/* -------------------------------------------- */

/** Recipientes guardados que a pessoa deixou abertos na lista (até recarregar a página). */
const openContainers = new Set();

const closedKey = actor => `${MODULE_ID}.storageCollapsed.${actor.uuid}`;

/**
 * Seção "Guardado" no fim do Inventário. Os itens guardados saem das listas normais.
 * Roda a cada render, antes de contar os itens das seções.
 */
export function renderStorage(app) {
  const actor = app.actor;
  const tab = app.element?.querySelector('.tab[data-tab="inventory"]');
  if ( !tab || (actor?.type !== "character") ) return;
  tab.querySelector(".zin-stored:not(.zin-vouchers)")?.remove();

  const items = storedItems(actor);
  const ids = new Set(items.map(i => i.id));
  for ( const el of tab.querySelectorAll("[data-item-id]") ) el.classList.toggle("zin-stored-hidden", ids.has(el.dataset.itemId));
  for ( const section of tab.querySelectorAll(".items-section") ) {
    const rows = [...section.querySelectorAll(":scope > .item-list > .item")];
    section.classList.toggle("zin-stored-hidden", !!rows.length && rows.every(r => r.classList.contains("zin-stored-hidden")));
  }

  const open = isStorageOpen(actor);
  const box = document.createElement("details");
  box.className = "zin-stored";
  box.open = localStorage.getItem(closedKey(actor)) !== "1";

  const editable = actor.isOwner;
  const button = (action, icon, label, extra = "") =>
    `<button type="button" class="zin-stored-button always-interactive" data-zin-storage="${action}" ${extra}><i class="fas ${icon}" inert></i> ${esc(label)}</button>`;
  // O que está dentro de um recipiente guardado aparece recolhido embaixo dele, e não solto na lista.
  const childrenOf = parent => items.filter(i => parentOf(i) === parent);
  const rowHtml = (item, seen = new Set()) => {
    if ( seen.has(item.id) ) return "";
    const inside = item.type === "container" ? childrenOf(item) : [];
    const path = new Set(seen).add(item.id);
    return `<li data-zin-item="${item.id}">
      <img src="${esc(item.img)}" alt="">
      <button type="button" class="zin-stored-name always-interactive" data-zin-storage="sheet">${esc(item.name)}</button>
      <span class="zin-stored-qty">×${qtyOf(item)}</span>
      ${editable ? button("take", canMove(actor) ? "fa-hand" : "fa-comment-dots", t(canMove(actor) ? "Take" : "Ask")) : ""}
      ${inside.length ? `<details class="zin-stored-content" data-container="${item.id}" ${openContainers.has(item.uuid) ? "open" : ""}>
        <summary>${esc(t("Contents", { count: inside.length }))}</summary><ol>${inside.map(i => rowHtml(i, path)).join("")}</ol></details>` : ""}
    </li>`;
  };
  const top = items.filter(i => !items.includes(parentOf(i)));
  const rows = top.map(i => rowHtml(i)).join("");
  box.innerHTML = `<summary>
      <span class="zin-stored-title">${esc(t("Title"))}</span><span class="zin-count">${top.length}</span>
      <span class="zin-stored-state ${open ? "open" : "closed"}"><i class="fas ${open ? "fa-lock-open" : "fa-lock"}" inert></i> ${esc(t(open ? "Open" : "ClosedState"))}</span>
      ${game.user.isGM ? button("toggle", open ? "fa-lock" : "fa-lock-open", t(open ? "CloseAction" : "OpenAction")) : ""}
      ${editable && canMove(actor) ? button("store", "fa-box-archive", t("Store")) : ""}
    </summary>
    ${rows ? `<ol>${rows}</ol>` : `<p>${esc(t("Empty"))}</p>`}`;

  box.addEventListener("click", event => {
    const target = event.target.closest("[data-zin-storage]");
    if ( !target ) {
      // Abrir ou recolher a seção ou um recipiente: lembra a escolha para o próximo desenho da ficha.
      const details = event.target.closest("summary")?.parentElement;
      if ( details === box ) {
        try { localStorage.setItem(closedKey(actor), box.open ? "1" : "0"); } catch { /* armazenamento indisponível */ }
      } else if ( details?.dataset.container ) {
        const uuid = actor.items.get(details.dataset.container)?.uuid;
        if ( details.open ) openContainers.delete(uuid);
        else openContainers.add(uuid);
      }
      return;
    }
    // Dentro do título, o clique também abriria ou fecharia a seção.
    event.preventDefault();
    event.stopPropagation();
    const item = actor.items.get(target.closest("[data-zin-item]")?.dataset.zinItem);
    const run = {
      toggle: () => setStorageFor(actor, !isStorageOpen(actor)),
      store: () => chooseAndStore(actor),
      take: () => item && takeItem(item),
      sheet: () => item?.sheet.render(true)
    }[target.dataset.zinStorage];
    Promise.resolve(run?.()).catch(err => console.error(`${MODULE_ID} | Inventário guardado`, err));
  });

  // Soltar um item da própria ficha aqui guarda.
  box.addEventListener("dragover", event => { event.preventDefault(); box.classList.add("zin-drop"); });
  box.addEventListener("dragleave", event => { if ( !box.contains(event.relatedTarget) ) box.classList.remove("zin-drop"); });
  box.addEventListener("drop", event => {
    box.classList.remove("zin-drop");
    let data = {};
    try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
    const item = data.type === "Item" && data.uuid ? fromUuidSync(data.uuid) : null;
    // De outro lugar: segue o caminho normal da ficha e entra como item carregado.
    if ( (item?.actor !== actor) || !PHYSICAL_TYPES.includes(item.type) ) return;
    event.preventDefault();
    event.stopPropagation();
    if ( isStored(item) ) return;
    if ( !canMove(actor) ) return warnClosed();
    storeItem(item).catch(err => console.error(`${MODULE_ID} | Inventário guardado`, err));
  });

  const last = [...tab.querySelectorAll(".items-section")].at(-1);
  if ( last ) last.after(box);
  else (tab.querySelector(".inventory-element") ?? tab).append(box);
}

/* -------------------------------------------- */

export function registerStorage(onAccessChange) {
  game.settings.register(MODULE_ID, ACCESS, {
    scope: "world",
    config: false,
    type: Object,
    default: { all: false, actors: [] },
    onChange: () => {
      onAccessChange();
      Hooks.callAll(ACCESS_HOOK);
    }
  });
  game.settings.register(MODULE_ID, "storageCloseOnCombat", {
    name: "ZINTHARION.Settings.StorageCloseOnCombat.Name",
    hint: "ZINTHARION.Settings.StorageCloseOnCombat.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
  patchSystem();
  Hooks.on("preUpdateItem", onPreUpdateItem);
  Hooks.on("preCreateItem", onPreCreateItem);
  Hooks.on("preDeleteItem", onPreDeleteItem);
  Hooks.on("dropActorSheetData", onDropOnSheet);
  Hooks.on("dnd5e.preUseActivity", onPreUse);
  Hooks.on("chatMessage", onChatCommand);
  Hooks.on("combatStart", onCombatStart);
  Hooks.on("renderChatMessageHTML", onRenderMessage);
}
