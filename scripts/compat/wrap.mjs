import { MODULE_ID } from "../constants.mjs";

/**
 * Envolve um método do sistema. Com o libWrapper ativo, registra por ele (convive com outros
 * módulos que mexem no mesmo método e aparece nos relatórios de conflito do libWrapper).
 * Sem ele, troca o método direto, chamando o original.
 *
 * @param {string} path       Caminho global do método, para o libWrapper (ex.: "CONFIG.Actor.documentClass.prototype.getConcentrationDC").
 * @param {object} owner      Objeto que tem o método (usado sem libWrapper).
 * @param {string} method     Nome do método.
 * @param {Function} fn       function(wrapped, ...args): `this` é o objeto; `wrapped` chama o original.
 */
export function wrapMethod(path, owner, method, fn) {
  if ( typeof owner?.[method] !== "function" ) return false;
  if ( game.modules.get("lib-wrapper")?.active && globalThis.libWrapper?.register ) {
    try {
      globalThis.libWrapper.register(MODULE_ID, path, function(wrapped, ...args) {
        return fn.call(this, wrapped, ...args);
      }, "WRAPPER");
      return true;
    } catch (err) {
      console.warn(`${MODULE_ID} | libWrapper recusou ${path}; usando troca direta.`, err);
    }
  }
  const original = owner[method];
  owner[method] = function(...args) {
    return fn.call(this, (...a) => original.apply(this, a), ...args);
  };
  return true;
}
