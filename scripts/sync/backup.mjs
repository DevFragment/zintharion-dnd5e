/**
 * Cópia de segurança do ator antes do "Receber": o Receber pode trocar a ficha inteira
 * (restauração) ou apagar itens que saíram do site. Guarda só a última cópia de cada ator,
 * no navegador de quem recebeu, e permite desfazer.
 */
import { MODULE_ID } from "../constants.mjs";

const PREFIX = `${MODULE_ID}.backup.`;
const keyFor = actor => `${PREFIX}${game.world.id}.${actor.id}`;

/** Ator sem o que muda em todo Receber (data de modificação, vínculo com o site). */
function comparable(data) {
  const copy = foundry.utils.deepClone(data);
  delete copy._stats;
  if ( copy.flags?.[MODULE_ID] ) delete copy.flags[MODULE_ID].site;
  for ( const item of copy.items ?? [] ) delete item._stats;
  for ( const effect of copy.effects ?? [] ) delete effect._stats;
  return JSON.stringify(copy);
}

/** Fotografa o ator antes de mexer. Devolve uma função que guarda a cópia se algo mudou. */
export function snapshotActor(actor) {
  const before = actor.toObject();
  // Ficha vazia (acabou de ser criada): não há o que proteger.
  if ( !before.items?.length ) return () => false;
  const beforeText = comparable(before);
  return () => {
    if ( comparable(actor.toObject()) === beforeText ) return false;
    return saveBackup(actor, before);
  };
}

function saveBackup(actor, data) {
  const entry = JSON.stringify({ at: Date.now(), name: actor.name, data });
  try {
    localStorage.setItem(keyFor(actor), entry);
    return true;
  } catch (err) {
    // Sem espaço: apaga as cópias de outros atores e tenta de novo.
    for ( const key of Object.keys(localStorage) ) {
      if ( key.startsWith(PREFIX) && (key !== keyFor(actor)) ) localStorage.removeItem(key);
    }
    try {
      localStorage.setItem(keyFor(actor), entry);
      return true;
    } catch (err2) {
      console.warn(`${MODULE_ID} | Não deu para guardar a cópia de ${actor.name}`, err2);
      return false;
    }
  }
}

/** Data da última cópia do ator, ou null. */
export function backupInfo(actor) {
  if ( !actor ) return null;
  try {
    const raw = localStorage.getItem(keyFor(actor));
    if ( !raw ) return null;
    const { at } = JSON.parse(raw);
    return { at, label: new Date(at).toLocaleString() };
  } catch {
    return null;
  }
}

/** Volta o ator para a cópia guardada antes do último Receber (mantém id, dono, pasta e vínculo). */
export async function restoreBackup(actor) {
  const raw = localStorage.getItem(keyFor(actor));
  if ( !raw ) return false;
  const { at, data } = JSON.parse(raw);
  const i18n = (key, d) => game.i18n.format(`ZINTHARION.Sync.${key}`, d ?? {});
  const ok = await foundry.applications.api.DialogV2.confirm({
    window: { title: i18n("UndoTitle") },
    content: `<p>${i18n("UndoHint", { name: foundry.utils.escapeHTML?.(actor.name) ?? actor.name, date: new Date(at).toLocaleString() })}</p>`,
    rejectClose: false
  });
  if ( !ok ) return false;

  const json = foundry.utils.deepClone(data);
  delete json._id;
  delete json.ownership;
  delete json.folder;
  delete json.sort;
  delete json._stats;
  const link = actor.getFlag(MODULE_ID, "site");
  if ( json.flags?.[MODULE_ID] ) delete json.flags[MODULE_ID].site;
  await actor.importFromJSON(JSON.stringify(json));
  if ( link ) await actor.setFlag(MODULE_ID, "site", link);
  localStorage.removeItem(keyFor(actor));
  ui.notifications.info(i18n("UndoDone", { name: actor.name }));
  return true;
}
