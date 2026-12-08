/**
 * Tradução pt-BR do dnd5e: a tradução instalada é mais antiga que o sistema (dnd5e 6.x),
 * e isso aparece na ficha como texto em inglês e como "undefined".
 *
 * 1) Preenche só as chaves que aparecem na ficha e não têm tradução (aba e listas de Efeitos,
 *    rótulos dos pontos de salvaguarda contra a morte).
 * 2) Conserta os textos de alvo das magias ("3 m undefined esfera", "1 undefined criatura"):
 *    o dnd5e 6 tirou o {number} dessas frases, a tradução antiga ainda pede e o número vira "undefined".
 *    Só mexe onde o texto em inglês do sistema não tem mais {number}.
 *
 * Nunca troca uma tradução que já funciona.
 */

const FILL = {
  "DND5E.EFFECT.Tab": "Efeitos",
  "DND5E.EFFECT.Action.Search": "Buscar efeitos",
  "DND5E.EFFECT.Category.Temporary": "Efeitos temporários",
  "DND5E.EFFECT.Category.Passive": "Efeitos passivos",
  "DND5E.EFFECT.Category.Inactive": "Efeitos inativos",
  "DND5E.EFFECT.Category.Unavailable": "Efeitos indisponíveis",
  // Rótulos dos pontos de salvaguarda contra a morte: o dnd5e usa a forma ordinal do idioma,
  // e em português todas caem em "other", que só existe em inglês como one/two/few.
  "DND5E.DeathSaveSuccessLabelN.other": "Sucesso na salvaguarda contra a morte",
  "DND5E.DeathSaveFailureLabelN.other": "Falha na salvaguarda contra a morte"
};

export function patchDnd5eTranslations() {
  if ( !game.i18n.lang?.startsWith("pt") ) return;
  const { getProperty, setProperty } = foundry.utils;
  const translations = game.i18n.translations;
  const fallback = game.i18n._fallback ?? {};

  for ( const [key, text] of Object.entries(FILL) ) {
    if ( getProperty(translations, key) === undefined ) setProperty(translations, key, text);
  }

  const types = getProperty(translations, "DND5E.TARGET.Type") ?? {};
  for ( const [type, data] of Object.entries(types) ) {
    const counted = data?.Counted;
    if ( !counted || (typeof counted !== "object") ) continue;
    for ( const [form, text] of Object.entries(counted) ) {
      if ( (typeof text !== "string") || !text.includes("{number}") ) continue;
      const english = getProperty(fallback, `DND5E.TARGET.Type.${type}.Counted.${form}`);
      if ( (typeof english !== "string") || english.includes("{number}") ) continue;
      counted[form] = text.replace(/\{number\}\s*/g, "").trim();
    }
  }
}
