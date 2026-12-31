/**
 * Perícias de Zintharion no Plutonium.
 *
 * O Plutonium tem listas próprias de perícias (nomes do 5etools), separadas do dnd5e. Aqui as novas
 * entram nessas listas ("qualquer perícia", especialização, atributo mostrado ao lado do nome) e nas
 * opções de perícia das classes e antecedentes, com a mesma regra e a mesma configuração do dnd5e.
 */
import { MODULE_ID } from "../constants.mjs";
import { ZINTHARION_SKILLS, openChoices } from "../skills.mjs";
import { plutoniumApi } from "./plutonium.mjs";

const PATCHED = Symbol.for(`${MODULE_ID}.plutoniumSkills`);

/** chave do dnd5e → nome usado dentro do Plutonium (o rótulo da ficha, em minúsculas, como no 5etools). */
const names = () => Object.fromEntries(Object.keys(ZINTHARION_SKILLS)
  .map(key => [key, String(CONFIG.DND5E.skills[key].label).toLowerCase()]));

/** Tabelas globais do Plutonium: atributo, abreviação e "qualquer perícia". */
function registerNames() {
  const { Parser, Renderer } = globalThis;
  const all = Renderer?.generic?.FEATURE__SKILLS_ALL;
  if ( !Parser?.SKILL_TO_ATB_ABV || !Array.isArray(all) ) return false;
  for ( const [key, name] of Object.entries(names()) ) {
    Parser.SKILL_TO_ATB_ABV[name] ??= CONFIG.DND5E.skills[key].ability;
    if ( Parser.SKILL_TO_SHORT ) Parser.SKILL_TO_SHORT[name] ??= key;
    if ( !all.includes(name) ) all.push(name);
  }
  all.sort((a, b) => a.localeCompare(b));
  return true;
}

/**
 * Tabela "chave do dnd5e → nome" do Plutonium. Ela é interna, mas é passada inteira para
 * Parser._parse_bToA: pedimos ao conversor de classes uma escolha de exemplo e completamos a tabela na passagem.
 */
function registerKeys(converter) {
  const { Parser } = globalThis;
  const original = Parser?._parse_bToA;
  if ( (typeof original !== "function") || (typeof converter?._getClassAdvancements_skills !== "function") ) return false;
  let found = false;
  Parser._parse_bToA = function(map, ...args) {
    if ( (map?.acr === "acrobatics") && (map?.slt === "sleight of hand") ) {
      for ( const [key, name] of Object.entries(names()) ) map[key] ??= name;
      found = true;
    }
    return original.call(this, map, ...args);
  };
  try {
    converter._getClassAdvancements_skills({ startingProficiencies: { skills: [{ choose: { from: ["arcana"], count: 1 } }] } }, {});
  } finally {
    Parser._parse_bToA = original;
  }
  return found;
}

/** Soma as perícias às listas "escolha N de..." (não mexe em perícias fixas nem em "qualquer perícia"). */
function openLists(lists) {
  if ( !Array.isArray(lists) || !openChoices() ) return;
  for ( const entry of lists ) {
    const from = entry?.choose?.from;
    if ( !Array.isArray(from) || (from.length < 2) || !from.every(s => typeof s === "string") ) continue;
    entry.choose.from = [...new Set([...from, ...Object.values(names())])];
  }
}

const OPENERS = {
  class: cls => {
    openLists(cls?.startingProficiencies?.skills);
    openLists(cls?.multiclassing?.proficienciesGained?.skills);
  },
  background: bg => openLists(bg?.skillProficiencies)
};

/** Antes de `method(entrada, ...)`, abre as listas da entrada. */
function openBefore(owner, method, open) {
  const original = owner?.[method];
  if ( typeof original !== "function" ) return false;
  if ( original[PATCHED] ) return true;
  owner[method] = function(entry, ...args) {
    try { open(entry); } catch (err) { console.warn(`${MODULE_ID} | Plutonium: perícias`, err); }
    return original.call(this, entry, ...args);
  };
  owner[method][PATCHED] = true;
  return true;
}

/** (ready) Só registra os nomes nas listas se a tabela de chaves também aceitar, para nunca oferecer algo que não grava. */
export async function patchPlutoniumSkills() {
  const api = plutoniumApi();
  if ( !api?.importer?.pGetImporter ) return false;
  const importers = {};
  for ( const prop of Object.keys(OPENERS) ) importers[prop] = await api.importer.pGetImporter({ prop });

  if ( !registerKeys(importers.class?.constructor?._DataConverter) || !registerNames() ) {
    console.warn(`${MODULE_ID} | Plutonium: esta versão não aceita as perícias novas; marque-as na ficha.`);
    return false;
  }
  for ( const [prop, open] of Object.entries(OPENERS) ) {
    // Toda importação de classe passa por _pImportEntryClass; antecedentes, por _pImportEntry.
    openBefore(importers[prop] && Object.getPrototypeOf(importers[prop]), (prop === "class") ? "_pImportEntryClass" : "_pImportEntry", open);
  }
  // Listas de seleção do assistente (classe/antecedente escolhidos dentro dele).
  openBefore(globalThis.PageFilterClassesBase, "mutateForFilters", OPENERS.class);
  openBefore(globalThis.PageFilterBackgrounds, "mutateForFilters", OPENERS.background);
  return true;
}
