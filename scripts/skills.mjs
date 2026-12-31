/**
 * Perícias próprias de Zintharion: Tecnologia, Culinária, Liderança, Pilotagem, Sedução,
 * Estratégia e Engenharia.
 *
 * Entram em CONFIG.DND5E.skills, então o próprio dnd5e cuida do resto: ficha, rolagem,
 * especialização, efeitos ativos (system.skills.<chave>), talentos com "qualquer perícia" e
 * links [[/skill ...]]. Aqui fica só o que o sistema não faz sozinho:
 *
 * - Culinária usa o maior modificador entre Sabedoria e Inteligência.
 * - As listas de perícias das classes e antecedentes não conhecem as novas; elas são somadas
 *   às opções na hora de escolher (sem alterar os itens).
 * - Fichas criadas antes do módulo não têm estas perícias salvas; ao ganhar proficiência, o
 *   dnd5e completaria o atributo com Destreza. O atributo certo é preenchido no lugar.
 */
import { MODULE_ID } from "./constants.mjs";
import { wrapMethod } from "./compat/wrap.mjs";

/** `bestOf`: usa o maior modificador entre estes atributos (`ability` é o padrão no empate). */
export const ZINTHARION_SKILLS = {
  tec: { label: "ZINTHARION.Skills.Tec", ability: "int", fullKey: "technology", icon: "icons/commodities/tech/cog-brass.webp" },
  cul: { label: "ZINTHARION.Skills.Cul", ability: "wis", bestOf: ["wis", "int"], fullKey: "cooking", icon: "icons/tools/cooking/soup-ladle.webp" },
  lid: { label: "ZINTHARION.Skills.Lid", ability: "cha", fullKey: "leadership", icon: "icons/sundries/flags/banner-standard-blue.webp" },
  pil: { label: "ZINTHARION.Skills.Pil", ability: "dex", fullKey: "piloting", icon: "icons/tools/navigation/compass-brass-blue-red.webp" },
  sed: { label: "ZINTHARION.Skills.Sed", ability: "cha", fullKey: "seduction", icon: "icons/skills/social/diplomacy-handshake.webp" },
  est: { label: "ZINTHARION.Skills.Est", ability: "int", fullKey: "strategy", icon: "icons/tools/navigation/map-marked-red.webp" },
  eng: { label: "ZINTHARION.Skills.Eng", ability: "int", fullKey: "engineering", icon: "icons/commodities/tech/blueprint.webp" }
};

/** Itens cujas listas de perícias ganham as novas. Espécies e talentos têm listas temáticas e ficam como são. */
const OPEN_ITEM_TYPES = ["class", "background"];

export const openChoices = () => {
  try { return !!game.settings.get(MODULE_ID, "skillsInChoices"); } catch { return false; }
};

/** (init) Registra as perícias. Muda o objeto existente, que o dnd5e já pode ter guardado. */
export function registerSkills() {
  for ( const [key, config] of Object.entries(ZINTHARION_SKILLS) ) {
    if ( key in CONFIG.DND5E.skills ) {
      console.warn(`${MODULE_ID} | A perícia "${key}" já existe (outro módulo?) e não foi trocada.`);
      continue;
    }
    CONFIG.DND5E.skills[key] = { ...config };
  }
  patchBestAbility();
  patchSkillChoices();
}

/* -------------------------------------------- */
/*  Culinária: maior entre Sabedoria e Inteligência */
/* -------------------------------------------- */

const bestOf = key => CONFIG.DND5E.skills[key]?.bestOf;

function patchBestAbility() {
  for ( const type of ["character", "npc"] ) {
    const prototype = CONFIG.Actor.dataModels?.[type]?.prototype;
    wrapMethod(`CONFIG.Actor.dataModels.${type}.prototype.prepareSkill`, prototype, "prepareSkill", function(wrapped, skillId, options={}) {
      const abilities = bestOf(skillId);
      // Atributo pedido na rolagem, ou trocado na ficha para um fora da lista (ex.: Carisma), é respeitado.
      const current = options.ability ?? (options.skillData ?? this.skills?.[skillId])?.ability;
      if ( !abilities || options.ability || !abilities.includes(current) ) return wrapped(skillId, options);
      const mod = key => this.abilities?.[key]?.mod ?? -Infinity;
      const ability = abilities.reduce((best, key) => (mod(key) > mod(best) ? key : best));
      return wrapped(skillId, { ...options, ability });
    });
  }

  // Links e pedidos de teste no chat mandam sempre o atributo padrão da perícia; aqui vale o do personagem.
  wrapMethod("CONFIG.Actor.documentClass.prototype.rollSkill", CONFIG.Actor.documentClass.prototype, "rollSkill", function(wrapped, config={}, ...args) {
    if ( bestOf(config?.skill) && (config.ability === CONFIG.DND5E.skills[config.skill].ability) ) {
      config = { ...config };
      delete config.ability;
    }
    return wrapped(config, ...args);
  });
}

/* -------------------------------------------- */
/*  Escolhas de perícia ao criar/subir de nível */
/* -------------------------------------------- */

/**
 * (setup) Perícia gravada pela primeira vez sem atributo: usa o da configuração, não o padrão do campo (Destreza).
 * Roda no setup porque o esquema do dnd5e só pode ser montado depois que todos os módulos mexeram no CONFIG.
 */
export function patchSkillDefaults() {
  for ( const type of ["character", "npc"] ) {
    const field = CONFIG.Actor.dataModels?.[type]?.schema?.fields?.skills;
    if ( !field || Object.hasOwn(field, "_cleanType") ) continue;
    const original = field._cleanType;
    field._cleanType = function(data, options, state, ...args) {
      for ( const key of Object.keys(ZINTHARION_SKILLS) ) {
        const entry = data?.[key];
        const isNew = !options?.partial || !state?.source?.[key];
        if ( isNew && (foundry.utils.getType(entry) === "Object") && !entry.ability ) {
          entry.ability = CONFIG.DND5E.skills[key].ability;
        }
      }
      return original.call(this, data, options, state, ...args);
    };
  }
}

/** A lista é uma escolha de perícias (e só perícias) com mais de uma opção específica? */
const isSkillList = pool => (pool?.size > 1) && [...pool].every(k => k.startsWith("skills:") && (k !== "skills:*"));

function patchSkillChoices() {
  const Trait = CONFIG.DND5E.advancementTypes?.Trait?.documentClass;
  wrapMethod("CONFIG.DND5E.advancementTypes.Trait.documentClass.prototype.unfulfilledChoices", Trait?.prototype, "unfulfilledChoices", async function(wrapped, ...args) {
    const choices = this.configuration?.choices;
    if ( !openChoices() || (this.configuration?.mode !== "default") || !OPEN_ITEM_TYPES.includes(this.item?.type)
      || !choices?.some(c => isSkillList(c.pool)) ) return wrapped(...args);
    const extra = Object.keys(ZINTHARION_SKILLS).map(k => `skills:${k}`);
    // O dnd5e lê as listas antes do primeiro await terminar de resolver as opções, então a troca
    // precisa durar até o fim da chamada; `depth` cobre chamadas simultâneas no mesmo avanço.
    const state = openPools.get(this) ?? { depth: 0, pools: choices.map(c => c.pool) };
    if ( !state.depth++ ) {
      openPools.set(this, state);
      choices.forEach(c => { if ( isSkillList(c.pool) ) c.pool = new Set([...c.pool, ...extra]); });
    }
    try {
      return await wrapped(...args);
    } finally {
      if ( !--state.depth ) {
        choices.forEach((c, i) => { c.pool = state.pools[i]; });
        openPools.delete(this);
      }
    }
  });
}

/** Avanços com as listas ampliadas no momento (chamadas em andamento). */
const openPools = new WeakMap();
