/**
 * Depois de subir de nível (pelo "Subir de nível" do Plutonium ou pelo dnd5e):
 * - avisa se o nível passou do que o XP permite pela tabela de Zintharion;
 * - pergunta se quer enviar a ficha ao site, quando ela está vinculada.
 *
 * Só reage a mudanças feitas neste navegador (quem subiu de nível é quem recebe a pergunta).
 */
import { MODULE_ID } from "../constants.mjs";
import { getXpTable } from "../progression.mjs";
import { siteConfig } from "./api.mjs";
import { getLink, pushActor } from "./sync.mjs";

const i18n = (key, data) => (data ? game.i18n.format(`ZINTHARION.LevelUp.${key}`, data) : game.i18n.localize(`ZINTHARION.LevelUp.${key}`));

/** Nível que o XP permite pela tabela de Zintharion (índice 0 = nível 1). */
export function levelForXp(xp) {
  const table = getXpTable();
  let level = 1;
  table.forEach((minimum, index) => { if ( (Number(xp) || 0) >= minimum ) level = index + 1; });
  return level;
}

const timers = new Map();

/** Espera a importação terminar (o Plutonium cria e atualiza vários itens em sequência). */
function schedule(actor) {
  clearTimeout(timers.get(actor.id));
  timers.set(actor.id, setTimeout(() => {
    timers.delete(actor.id);
    afterLevelUp(actor).catch(err => console.warn(`${MODULE_ID} | Subir de nível`, err));
  }, 1200));
}

async function afterLevelUp(actor) {
  // Receber do site acabou de trocar a ficha: não é subir de nível.
  const lastPull = Math.max(Number(getLink(actor)?.lastPullAt) || 0, Number(actor._zinPullStartedAt) || 0);
  if ( Date.now() - lastPull < 30000 ) return;
  const level = Number(actor.system.details?.level) || 0;
  const xp = Number(actor.system.details?.xp?.value) || 0;
  const allowed = levelForXp(xp);
  if ( level > allowed ) ui.notifications.warn(i18n("AboveXp", { name: actor.name, level, allowed, xp: xp.toLocaleString(game.i18n.lang) }));

  // Ficha ainda em montagem (veio do site): o aviso da ficha já pede o Enviar no fim.
  if ( actor.getFlag(MODULE_ID, "pendingBuild") ) return;
  if ( !siteConfig().url || !getLink(actor)?.characterId || !actor.isOwner ) return;

  const push = await foundry.applications.api.DialogV2.confirm({
    window: { title: i18n("Title"), icon: "fa-solid fa-arrow-up-right-dots" },
    content: `<p>${i18n("Question", { name: foundry.utils.escapeHTML(actor.name), level })}</p>`,
    yes: { label: i18n("PushNow"), icon: "fa-solid fa-cloud-arrow-up" },
    no: { label: i18n("Later") },
    rejectClose: false
  });
  if ( push ) await pushActor(actor);
}

export function registerLevelUpHooks() {
  // Classe nova (multiclasse ou primeira classe).
  Hooks.on("createItem", (item, options, userId) => {
    if ( (userId !== game.user.id) || (item.type !== "class") || (item.parent?.type !== "character") ) return;
    schedule(item.parent);
  });

  // Mais níveis numa classe que já existia.
  Hooks.on("preUpdateItem", (item, changes, options) => {
    if ( (item.type !== "class") || (foundry.utils.getProperty(changes, "system.levels") === undefined) ) return;
    options.zinPreviousLevels = item.system.levels;
  });
  Hooks.on("updateItem", (item, changes, options, userId) => {
    if ( (userId !== game.user.id) || (item.type !== "class") || (item.parent?.type !== "character") ) return;
    if ( !Number.isFinite(options.zinPreviousLevels) || (item.system.levels <= options.zinPreviousLevels) ) return;
    schedule(item.parent);
  });
}
