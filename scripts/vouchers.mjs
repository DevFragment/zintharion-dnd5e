/**
 * Vouchers de subida de nível: cada recompensa da tabela vira um voucher que o jogador guarda e
 * usa quando quiser, com aprovação do Mestre.
 *
 * - O registro fica numa configuração do mundo, que só o Mestre grava. Não fica na ficha: o jogador
 *   é dono dela e poderia mudar, e restaurar ou sincronizar a ficha traria vouchers gastos de volta.
 * - Vale o maior nível já premiado de cada personagem ("top"), não o nível atual: cair de nível e
 *   subir de novo não paga outra vez. Cada voucher tem chave fixa (nível + posição), então a mesma
 *   recompensa não entra duas vezes nem se a conferência rodar de novo.
 * - Quem entrega é o Foundry do Mestre ativo. Sem Mestre conectado, a entrega acontece quando ele entrar.
 * - Nível acima do que o XP permite, ou ficha nova já montada em nível alto: o voucher fica retido.
 *   O jogador vê o motivo e pode pedir a liberação ao Mestre.
 * - Personagem que já tinha nível quando os vouchers começaram não ganha nada sozinho: o Mestre
 *   completa os níveis anteriores pelo painel.
 */
import { MODULE_ID, DEFAULT_REWARD_TABLE } from "./constants.mjs";
import { levelForXp } from "./sync/levelup.mjs";
import { PHYSICAL_TYPES } from "./sync/fields.mjs";

const LEDGER = "voucherLedger";
const REQUEST_FLAG = "voucherRequest";
/** Avisa as janelas abertas que os vouchers mudaram. */
const CHANGE_HOOK = "zintharion.vouchers";

const { ApplicationV2, DialogV2 } = foundry.applications.api;
const t = (key, data) => (data ? game.i18n.format(`ZINTHARION.Vouchers.${key}`, data) : game.i18n.localize(`ZINTHARION.Vouchers.${key}`));
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const num = value => Math.max(0, Math.floor(Number(value) || 0));
const money = value => num(value).toLocaleString(game.i18n.lang);
const logError = err => console.error(`${MODULE_ID} | Vouchers`, err);

/* -------------------------------------------- */
/*  Tabela e registro                           */
/* -------------------------------------------- */

export function getRewardTable() {
  let rows = null;
  try { rows = game.settings.get(MODULE_ID, "rewardTable")?.rows; } catch { /* antes do registro */ }
  return Array.isArray(rows) ? rows : DEFAULT_REWARD_TABLE;
}

/** Vouchers de um nível, com chave fixa. Uma linha "2x Consumível comum" vira dois vouchers. */
export function vouchersOf(level) {
  const row = getRewardTable().find(r => Number(r.level) === level);
  if ( !row ) return [];
  const list = [];
  if ( num(row.gold) ) list.push({ id: `${level}-gold`, gold: num(row.gold), label: "" });
  if ( num(row.bonus) ) list.push({ id: `${level}-bonus`, gold: num(row.bonus), label: "", bonus: true });
  let index = 0;
  for ( const line of String(row.items ?? "").split("\n").map(l => l.trim()).filter(Boolean) ) {
    const match = /^(\d{1,2})\s*x\s+(.+)$/i.exec(line);
    for ( let i = 0; i < (match ? Number(match[1]) : 1); i++ ) {
      list.push({ id: `${level}-${index++}`, gold: 0, label: match ? match[2] : line });
    }
  }
  return list.map(v => ({ ...v, level, status: "available", at: Date.now() }));
}

const labelOf = v => v.gold ? t(v.bonus ? "GoldBonus" : "Gold", { amount: money(v.gold) }) : v.label;

function ledger() {
  let value = null;
  try { value = game.settings.get(MODULE_ID, LEDGER); } catch { /* antes do registro */ }
  return { actors: {}, ...foundry.utils.deepClone(value ?? {}) };
}

const entryOf = actor => ledger().actors[actor?.id] ?? null;

let queue = Promise.resolve();

/**
 * Muda o registro, uma mudança por vez (duas ao mesmo tempo apagariam uma à outra).
 * @param {(data: object) => any} fn  Recebe o registro atual; devolver `false` cancela a gravação.
 */
function change(fn) {
  const run = queue.then(async () => {
    if ( !game.user.isGM ) return false;
    const data = ledger();
    const result = fn(data);
    if ( result !== false ) await game.settings.set(MODULE_ID, LEDGER, data);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

/** Muda um voucher só se ele ainda estiver num dos estados esperados. */
const setStatus = (actorId, voucherId, from, patch) => change(data => {
  const voucher = data.actors[actorId]?.list.find(v => v.id === voucherId);
  if ( !voucher || !from.includes(voucher.status) ) return false;
  Object.assign(voucher, patch);
  return true;
});

/* -------------------------------------------- */
/*  Entrega                                     */
/* -------------------------------------------- */

function usesXp() {
  try { return game.settings.get("dnd5e", "levelingMode") !== "noxp"; } catch { return true; }
}

async function card(title, body, { actor, ...data }={}) {
  const Message = ChatMessage.implementation;
  return Message.create({
    speaker: actor ? Message.getSpeaker({ actor }) : Message.getSpeaker({ alias: game.user.name }),
    content: `<div class="zin-chat-card zin-storage-card zin-voucher-card"><header><i class="fas fa-ticket" inert></i> ${esc(title)}</header>${body}</div>`,
    ...data
  });
}

const toGMs = () => game.users.filter(u => u.isGM).map(u => u.id);
const listHtml = list => `<ul>${list.map(v => `<li>${esc(labelOf(v))} <small>${esc(t("Level", { level: v.level }))}</small></li>`).join("")}</ul>`;

/** Confere um personagem: entrega o que falta entre o maior nível já premiado e o atual. */
async function checkActor(actor) {
  if ( !game.users.activeGM?.isSelf || (actor?.type !== "character") || actor.isToken || !game.actors.has(actor.id) ) return;
  let given = [];
  let held = [];
  let released = [];
  await change(data => {
    given = []; held = []; released = [];
    const level = num(actor.system.details?.level);
    const entry = data.actors[actor.id];
    // Primeira vez que o personagem é visto: começa a contar daqui, sem nada retroativo.
    if ( !entry ) {
      data.actors[actor.id] = { top: level, list: [] };
      return true;
    }
    const allowed = usesXp() ? levelForXp(actor.system.details?.xp?.value) : Infinity;
    // O XP alcançou o nível: solta o que estava retido só por isso.
    for ( const v of entry.list ) if ( (v.status === "held") && (v.reason === "xp") && (v.level <= allowed) ) {
      v.status = "available";
      delete v.reason;
      released.push(v);
    }
    if ( level <= entry.top ) return released.length > 0;
    const fresh = (entry.top === 0) && (level > 1);
    const known = new Set(entry.list.map(v => v.id));
    for ( let n = entry.top + 1; n <= level; n++ ) {
      for ( const v of vouchersOf(n) ) {
        if ( known.has(v.id) ) continue;
        if ( fresh || (n > allowed) ) Object.assign(v, { status: "held", reason: fresh ? "new" : "xp" });
        entry.list.push(v);
        (v.status === "held" ? held : given).push(v);
      }
    }
    entry.top = level;
    return true;
  });
  const name = `<b>${esc(actor.name)}</b>`;
  const ready = [...released, ...given];
  if ( ready.length ) await card(t("Title"), `<p>${t("Given", { name })}</p>${listHtml(ready)}`, { actor });
  if ( held.length ) {
    await card(t("Title"), `<p>${t(held[0].reason === "new" ? "HeldNew" : "HeldXp", { name })}</p>${listHtml(held)}`, { actor, whisper: toGMs() });
  }
}

const timers = new Map();

/** Espera a subida de nível terminar (o Plutonium cria e atualiza vários itens em sequência). */
function schedule(actor) {
  if ( !game.users.activeGM?.isSelf || (actor?.type !== "character") ) return;
  clearTimeout(timers.get(actor.id));
  timers.set(actor.id, setTimeout(() => {
    timers.delete(actor.id);
    checkActor(actor).catch(logError);
  }, 2000));
}

/* -------------------------------------------- */
/*  Usar (jogador) e aprovar (Mestre)           */
/* -------------------------------------------- */

const requestOf = message => message.flags?.[MODULE_ID]?.[REQUEST_FLAG] ?? null;
/** Pedidos sem resposta deste personagem: id do voucher → mensagem. */
const pendingRequests = actor => new Map(game.messages.contents
  .map(message => [requestOf(message), message])
  .filter(([r]) => r && !r.status && (r.actorId === actor.id))
  .map(([r, message]) => [r.voucherId, message]));

/** Item que pode ser escolhido: do mundo ou de compêndio. Cópia que está numa ficha pode ter sido alterada. */
async function resolveChoice(uuid) {
  const item = uuid ? await fromUuid(uuid) : null;
  return (item?.documentName === "Item") && !item.isEmbedded && !item.actor && PHYSICAL_TYPES.includes(item.type) ? item : null;
}

/** Janela para escolher a recompensa: escrever ou arrastar um item. */
async function askChoice(voucher) {
  return DialogV2.prompt({
    window: { title: t("UseTitle"), icon: "fa-solid fa-ticket" },
    content: `<p><b>${esc(labelOf(voucher))}</b></p>
      <div class="form-group"><label>${esc(t("Choice"))}</label><input type="text" name="text" maxlength="200" placeholder="${esc(t("ChoicePlaceholder"))}"></div>
      <div class="form-group"><label>${esc(t("Quantity"))}</label><input type="number" name="qty" min="1" max="99" step="1" value="1"></div>
      <div class="zin-voucher-drop">${esc(t("DropHint"))}</div><input type="hidden" name="uuid">
      <p class="hint">${esc(t("UseHint"))}</p>`,
    render: (_event, dialog) => {
      const root = dialog?.element ?? dialog;
      const zone = root?.querySelector?.(".zin-voucher-drop");
      zone?.addEventListener("dragover", event => event.preventDefault());
      zone?.addEventListener("drop", async event => {
        event.preventDefault();
        let data = {};
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        const item = await resolveChoice(data.uuid).catch(() => null);
        if ( !item ) return ui.notifications.warn(t("BadItem"));
        root.querySelector('[name="uuid"]').value = item.uuid;
        root.querySelector('[name="text"]').value = item.name;
        zone.textContent = item.name;
        zone.classList.add("zin-chosen");
      });
    },
    ok: { label: t("Send"), callback: (_event, button) => {
      const f = button.form.elements;
      return { text: f.text.value.trim(), uuid: f.uuid.value, qty: Math.min(99, Math.max(1, num(f.qty.value))) };
    } },
    rejectClose: false
  });
}

/** Voucher retido: pede ao Mestre para liberar (sem gastar nem escolher nada ainda). */
async function askRelease(actor, voucherId) {
  const voucher = entryOf(actor)?.list.find(v => (v.id === voucherId) && (v.status === "held"));
  if ( !voucher || !actor.isOwner ) return;
  if ( pendingRequests(actor).has(voucherId) ) return void ui.notifications.info(t("AlreadyAsked"));
  await sendRequest(actor, { voucherId, release: true });
}

/** Desiste de um pedido sem resposta: o voucher volta a poder ser usado. */
async function withdraw(actor, voucherId) {
  const message = pendingRequests(actor).get(voucherId);
  if ( message?.isOwner ) await message.update({ [`flags.${MODULE_ID}.${REQUEST_FLAG}.status`]: "withdrawn" });
}

async function sendRequest(actor, request) {
  await card(t("RequestTitle"), `<p>${esc(actor.name)}</p>`, {
    actor, whisper: toGMs(),
    flags: { [MODULE_ID]: { [REQUEST_FLAG]: { actorId: actor.id, ...request } } }
  });
  ui.notifications.info(t("Asked"));
}

async function useVoucher(actor, voucherId) {
  const find = () => entryOf(actor)?.list.find(v => (v.id === voucherId) && (v.status === "available"));
  const voucher = find();
  if ( !voucher || !actor.isOwner ) return;
  if ( pendingRequests(actor).has(voucherId) ) return void ui.notifications.info(t("AlreadyAsked"));
  const choice = voucher.gold ? {} : await askChoice(voucher);
  if ( !choice ) return;
  if ( !voucher.gold && !choice.text && !choice.uuid ) return void ui.notifications.warn(t("ChooseFirst"));
  if ( !find() || pendingRequests(actor).has(voucherId) ) return;
  await sendRequest(actor, { voucherId, ...choice });
}

/** Vouchers da tabela, até o nível já contado, que o personagem nunca recebeu (os cancelados contam como recebidos). */
function missingOf(entry) {
  if ( !entry ) return [];
  const known = new Set(entry.list.map(v => v.id));
  return getRewardTable().map(r => num(r.level)).filter(level => level && (level <= entry.top)).sort((a, b) => a - b)
    .flatMap(vouchersOf).filter(v => !known.has(v.id));
}

/** Põe a recompensa na ficha. Texto sem item fica para o Mestre entregar. */
async function deliver(actor, voucher, item, qty) {
  if ( voucher.gold ) {
    await actor.update({ "system.currency.gp": num(actor._source.system.currency?.gp) + voucher.gold });
  } else if ( item ) {
    const data = item.pack ? game.items.fromCompendium(item) : item.toObject();
    delete data._id;
    delete data.flags?.[MODULE_ID];
    Object.assign(data.system, { quantity: qty, equipped: false, attuned: false, container: null });
    const created = await actor.createEmbeddedDocuments("Item", [data]);
    if ( !created?.length ) throw new Error("O item não foi criado");
  }
}

const answering = new Set();

/** @param {object} request  O pedido como o Mestre viu na tela (o autor poderia mudar a mensagem depois). */
async function answer(message, request, approve) {
  if ( !game.user.isGM || requestOf(message)?.status || answering.has(message.id) ) return;
  answering.add(message.id);
  const finish = status => message.update({ [`flags.${MODULE_ID}.${REQUEST_FLAG}.status`]: status });
  try {
    if ( !approve ) return await finish("denied");
    const actor = game.actors.get(request.actorId);
    const voucher = entryOf(actor)?.list.find(v => v.id === request.voucherId);
    if ( !voucher || !message.author || !actor.testUserPermission(message.author, "OWNER") ) return await finish("gone");
    if ( request.release ) {
      // Pode já ter sido liberado pelo painel ou pelo XP enquanto o pedido esperava.
      const released = (voucher.status === "available") || await setStatus(actor.id, voucher.id, ["held"], { status: "available" });
      return await finish(released ? "released" : "gone");
    }
    const item = voucher.gold ? null : await resolveChoice(request.uuid);
    if ( request.uuid && !item && !voucher.gold ) return void ui.notifications.warn(t("BadItem"));
    const qty = Math.min(99, Math.max(1, num(request.qty)));
    const got = voucher.gold ? labelOf(voucher) : `${qty}x ${item?.name ?? request.text ?? ""}`;
    // Marca como usado antes de entregar: dois cliques nunca pagam duas vezes.
    const claimed = await setStatus(actor.id, voucher.id, ["available"], { status: "used", got, usedAt: Date.now() });
    if ( !claimed ) return await finish("gone");
    try {
      await deliver(actor, voucher, item, qty);
    } catch (err) {
      await setStatus(actor.id, voucher.id, ["used"], { status: "available", got: "", usedAt: null });
      ui.notifications.error(t("DeliverError"));
      throw err;
    }
    await finish("approved");
    const manual = !voucher.gold && !item;
    await card(t("Title"), `<p>${t("Used", { name: `<b>${esc(actor.name)}</b>`, voucher: esc(labelOf(voucher)), got: `<b>${esc(got)}</b>` })}</p>${manual ? `<p>${esc(t("Manual"))}</p>` : ""}`, { actor });
  } finally {
    answering.delete(message.id);
  }
}

/** O cartão do pedido é montado aqui, a partir do registro do Mestre, e não do texto da mensagem. */
function onRenderMessage(message, html) {
  const root = html?.querySelector?.(".zin-voucher-card");
  const source = requestOf(message);
  if ( !root || !source ) return;
  const request = { ...source };
  const actor = game.actors.get(request.actorId);
  const voucher = entryOf(actor)?.list.find(v => v.id === request.voucherId);
  root.querySelectorAll("p").forEach(p => p.remove());
  const body = document.createElement("div");
  const wants = !voucher || voucher.gold || request.release ? "" : `<p>${esc(t("Wants"))} <b>${num(request.qty) || 1}x ${esc(request.text)}</b></p><p class="zin-voucher-source"></p>`;
  body.innerHTML = `<p>${t(request.release ? "ReleaseText" : "RequestText", { name: `<b>${esc(actor?.name)}</b>`, voucher: `<b>${esc(voucher ? labelOf(voucher) : "—")}</b>`, level: voucher?.level ?? "—" })}</p>${wants}
    <div class="zin-storage-answer"></div>`;
  root.append(body);

  const place = body.querySelector(".zin-voucher-source");
  if ( place ) {
    if ( !request.uuid ) place.textContent = t("TextOnly");
    else resolveChoice(request.uuid).then(item => {
      if ( !item ) return void (place.textContent = t("BadItem"));
      // Nome, raridade e origem reais do item, com atalho para abrir.
      const link = document.createElement("a");
      const rarity = CONFIG.DND5E.itemRarity?.[item.system.rarity] ?? item.system.rarity;
      link.textContent = [item.name, rarity ? game.i18n.localize(String(rarity)) : null,
        item.pack ? game.packs.get(item.pack)?.metadata.label : t("WorldItem")].filter(Boolean).join(" · ");
      link.addEventListener("click", () => item.sheet.render(true));
      place.replaceChildren(link);
    }).catch(logError);
  }

  const row = body.querySelector(".zin-storage-answer");
  if ( request.status || !game.user.isGM ) return void (row.textContent = t(`Request.${request.status ?? "pending"}`));
  for ( const approve of [true, false] ) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = t(approve ? "Approve" : "Deny");
    button.addEventListener("click", () => answer(message, request, approve).catch(logError));
    row.append(button);
  }
}

/* -------------------------------------------- */
/*  Ficha                                       */
/* -------------------------------------------- */

const isScroll = v => /pergaminho|scroll/i.test(v.label);

/** Seção "Vouchers" no topo das listas do Inventário. Roda a cada render. */
export function renderVouchers(app) {
  const actor = app.actor;
  const tab = app.element?.querySelector('.tab[data-tab="inventory"]');
  if ( !tab || (actor?.type !== "character") ) return;
  tab.querySelector(".zin-vouchers")?.remove();
  const list = (entryOf(actor)?.list ?? []).filter(v => v.status !== "cancelled");
  if ( !list.length ) return;

  const pending = pendingRequests(actor);
  const open = list.filter(v => v.status !== "used");
  const used = list.filter(v => v.status === "used");
  const row = v => {
    const text = value => `<span class="zin-stored-qty">${esc(value)}</span>`;
    const button = (act, label) => `<button type="button" class="zin-stored-button always-interactive" data-act="${act}" data-voucher="${esc(v.id)}">${esc(t(label))}</button>`;
    const request = pending.get(v.id);
    const action = v.status === "used" ? text(t("Got", { got: v.got }))
      : request ? text(t("Status.pending")) + (request.isOwner ? button("withdraw", "Withdraw") : "")
      : v.status === "held" ? (actor.isOwner ? button("release", "AskRelease") : text(t("Status.held")))
      : actor.isOwner ? button("use", "Use") : text("");
    const why = v.status === "held" ? ` · ${esc(t(v.reason === "xp" ? "WhyXp" : "WhyNew"))}` : "";
    return `<li class="${v.status}"><i class="fas ${v.gold ? "fa-coins" : "fa-ticket"}" inert></i>
      <span class="zin-stored-name">${esc(labelOf(v))} <small>${esc(t("Level", { level: v.level }))}${isScroll(v) ? ` · ${esc(t("ScrollRule"))}` : ""}${why}</small></span>${action}</li>`;
  };
  const box = document.createElement("details");
  const key = `${MODULE_ID}.vouchersCollapsed.${actor.uuid}`;
  box.className = "zin-stored zin-vouchers";
  box.open = (open.length > 0) && (localStorage.getItem(key) !== "1");
  box.innerHTML = `<summary><span class="zin-stored-title">${esc(t("Title"))}</span><span class="zin-count">${open.length}</span></summary>
    <ol>${open.map(row).join("")}</ol>
    ${used.length ? `<details class="zin-voucher-used"><summary>${esc(t("UsedCount", { count: used.length }))}</summary><ol>${used.map(row).join("")}</ol></details>` : ""}`;
  box.querySelector(":scope > summary").addEventListener("click", () => {
    try { localStorage.setItem(key, box.open ? "1" : "0"); } catch { /* armazenamento indisponível */ }
  });
  box.addEventListener("click", event => {
    const button = event.target.closest("[data-voucher]");
    const act = { use: useVoucher, release: askRelease, withdraw }[button?.dataset.act];
    act?.(actor, button.dataset.voucher).catch(logError);
  });
  const first = tab.querySelector(".items-section, .zin-stored");
  if ( first ) first.before(box);
  else (tab.querySelector(".inventory-element") ?? tab).append(box);
}

/* -------------------------------------------- */
/*  Painel do Mestre                            */
/* -------------------------------------------- */

export class VoucherApp extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "zintharion-vouchers",
    classes: ["zintharion", "zin-party-app", "zin-voucher-app"],
    tag: "div",
    window: { title: "ZINTHARION.Vouchers.PanelTitle", icon: "fa-solid fa-ticket", resizable: true },
    position: { width: 640, height: 620 },
    actions: {
      release: VoucherApp.#onStatus,
      cancel: VoucherApp.#onStatus,
      restore: VoucherApp.#onStatus,
      releaseAll: VoucherApp.#onReleaseAll,
      fill: VoucherApp.#onFill,
      give: VoucherApp.#onGive
    }
  };

  #hook = null;

  static open() {
    if ( !game.user.isGM ) return void ui.notifications.warn(t("OnlyGM"));
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    if ( existing ) return existing.bringToFront?.() ?? existing.render(true);
    return new this().render(true);
  }

  /** @override */
  _onFirstRender(context, options) {
    super._onFirstRender(context, options);
    this.#hook = Hooks.on(CHANGE_HOOK, () => this.render());
  }

  /** @override */
  _onClose(options) {
    super._onClose(options);
    Hooks.off(CHANGE_HOOK, this.#hook);
  }

  /** @override */
  async _renderHTML() {
    const data = ledger();
    const button = (action, label) => `<button type="button" data-action="${action}">${esc(t(label))}</button>`;
    const row = v => `<li data-voucher="${esc(v.id)}" class="${v.status}">
      <span>${esc(labelOf(v))} <small>${esc(t("Level", { level: v.level }))}</small></span>
      <em>${esc(v.status === "used" ? t("Got", { got: v.got }) : t(`Status.${v.status}`))}</em>
      ${v.status === "held" ? button("release", "Release") : ""}
      ${["held", "available"].includes(v.status) ? button("cancel", "Cancel") : button("restore", "Restore")}</li>`;
    const actors = game.actors.filter(a => (a.type === "character") && data.actors[a.id])
      .sort((a, b) => (b.hasPlayerOwner - a.hasPlayerOwner) || a.name.localeCompare(b.name));
    if ( !actors.length ) return `<p class="zin-party-empty">${esc(t("PanelEmpty"))}</p>`;
    return actors.map(a => {
      const { top, list } = data.actors[a.id];
      const held = list.some(v => v.status === "held");
      return `<section class="zin-voucher-actor" data-actor-id="${a.id}">
        <header><b>${esc(a.name)}</b><small>${esc(t("Top", { level: top }))}</small>
          ${held ? button("releaseAll", "ReleaseAll") : ""}${missingOf(data.actors[a.id]).length ? button("fill", "Fill") : ""}${button("give", "Give")}</header>
        ${list.length ? `<ol>${list.map(row).join("")}</ol>` : `<p>${esc(t("NoVouchers"))}</p>`}</section>`;
    }).join("");
  }

  /** @override */
  _replaceHTML(result, content) {
    const scroll = content.scrollTop;
    content.innerHTML = result;
    content.scrollTop = scroll;
  }

  static #actorId(target) { return target.closest("[data-actor-id]")?.dataset.actorId; }

  static async #onStatus(_event, target) {
    const actorId = VoucherApp.#actorId(target);
    const id = target.closest("[data-voucher]")?.dataset.voucher;
    const [from, status] = {
      release: [["held"], "available"],
      cancel: [["held", "available"], "cancelled"],
      restore: [["used", "cancelled"], "available"]
    }[target.dataset.action];
    if ( target.dataset.action === "restore" ) {
      const ok = await DialogV2.confirm({ window: { title: t("Restore") }, content: `<p>${esc(t("RestoreHint"))}</p>`, rejectClose: false });
      if ( !ok ) return;
    }
    await setStatus(actorId, id, from, { status });
  }

  static async #onReleaseAll(_event, target) {
    const actorId = VoucherApp.#actorId(target);
    await change(data => {
      for ( const v of data.actors[actorId]?.list ?? [] ) if ( v.status === "held" ) v.status = "available";
    });
  }

  /** Ficha que já tinha nível quando os vouchers começaram: entrega os níveis anteriores que faltam. */
  static async #onFill(_event, target) {
    const actor = game.actors.get(VoucherApp.#actorId(target));
    const missing = missingOf(entryOf(actor));
    if ( !missing.length ) return;
    const ok = await DialogV2.confirm({
      window: { title: t("Fill") },
      content: `<p>${t("FillHint", { name: `<b>${esc(actor.name)}</b>`, count: missing.length })}</p><div class="zin-voucher-scroll">${listHtml(missing)}</div>`,
      rejectClose: false
    });
    if ( !ok ) return;
    let added = [];
    await change(data => {
      const entry = data.actors[actor.id];
      added = missingOf(entry);
      if ( !added.length ) return false;
      entry.list.push(...added);
      entry.list.sort((a, b) => a.level - b.level);
      return true;
    });
    if ( added.length ) await card(t("Title"), `<p>${t("GivenByGM", { name: `<b>${esc(actor.name)}</b>` })}</p>${listHtml(added)}`, { actor });
  }

  /** Dá na mão: os vouchers de um nível da tabela (sem repetir os que ele já teve) ou um avulso. */
  static async #onGive(_event, target) {
    const actor = game.actors.get(VoucherApp.#actorId(target));
    if ( !actor ) return;
    const levels = getRewardTable().map(r => `<option value="${num(r.level)}">${esc(t("Level", { level: num(r.level) }))}</option>`).join("");
    const pick = await DialogV2.prompt({
      window: { title: t("GiveTitle", { name: actor.name }) },
      content: `<div class="form-group"><label>${esc(t("GiveLevel"))}</label><select name="level"><option value="">—</option>${levels}</select></div>
        <div class="form-group"><label>${esc(t("GiveText"))}</label><input type="text" name="text" maxlength="200"></div>
        <div class="form-group"><label>${esc(t("GiveGold"))}</label><input type="number" name="gold" min="0" step="1"></div>`,
      ok: { label: t("Give"), callback: (_e, button) => {
        const f = button.form.elements;
        return { level: num(f.level.value), text: f.text.value.trim(), gold: num(f.gold.value) };
      } },
      rejectClose: false
    });
    if ( !pick ) return;
    let added = [];
    await change(data => {
      const entry = data.actors[actor.id];
      const known = new Set(entry.list.map(v => v.id));
      added = pick.level ? vouchersOf(pick.level).filter(v => !known.has(v.id)) : [];
      const extra = { level: num(actor.system.details?.level), status: "available", at: Date.now() };
      if ( pick.text ) added.push({ ...extra, id: foundry.utils.randomID(), gold: 0, label: pick.text });
      if ( pick.gold ) added.push({ ...extra, id: foundry.utils.randomID(), gold: pick.gold, label: "" });
      if ( !added.length ) return false;
      entry.list.push(...added);
      return true;
    });
    if ( !added.length ) return void ui.notifications.info(t("NothingToGive"));
    await card(t("Title"), `<p>${t("GivenByGM", { name: `<b>${esc(actor.name)}</b>` })}</p>${listHtml(added)}`, { actor });
  }
}

/* -------------------------------------------- */

export function registerVouchers(refreshSheets) {
  const changed = () => {
    refreshSheets();
    Hooks.callAll(CHANGE_HOOK);
  };
  game.settings.register(MODULE_ID, LEDGER, { scope: "world", config: false, type: Object, default: { actors: {} }, onChange: changed });

  Hooks.on("renderChatMessageHTML", onRenderMessage);
  // Pedido feito, respondido ou apagado: o botão da ficha muda.
  for ( const hook of ["createChatMessage", "updateChatMessage", "deleteChatMessage"] ) {
    Hooks.on(hook, message => { if ( requestOf(message) ) refreshSheets(); });
  }
  Hooks.on("chatMessage", (_log, message) => {
    if ( !/^\/vouchers?$/i.test(String(message ?? "").replace(/<[^>]*>/g, "").trim()) ) return;
    VoucherApp.open();
    return false;
  });
}

/** Começa a acompanhar os níveis (no "ready"). */
export function watchLevels() {
  const onItem = item => { if ( item.type === "class" ) schedule(item.parent); };
  Hooks.on("createItem", onItem);
  Hooks.on("updateItem", onItem);
  Hooks.on("createActor", schedule);
  Hooks.on("updateActor", (actor, changes) => {
    if ( foundry.utils.getProperty(changes, "system.details.xp") !== undefined ) schedule(actor);
  });
  // O Mestre entrou, ou passou a ser o Mestre ativo: confere quem subiu enquanto isso.
  const checkAll = () => {
    if ( !game.users.activeGM?.isSelf ) return;
    for ( const actor of game.actors ) if ( actor.type === "character" ) checkActor(actor).catch(logError);
  };
  Hooks.on("userConnected", () => setTimeout(checkAll, 1000));
  checkAll();
}
