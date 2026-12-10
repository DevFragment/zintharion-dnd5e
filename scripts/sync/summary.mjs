/**
 * Resumo da ficha: os valores que o dnd5e calcula na hora e não salva
 * (modificadores, CA, CD de magia, perícias...). O site só exibe, sem reimplementar as regras.
 * Formato em src/lib/foundry/summary.ts (site).
 */
import { getRank } from "../ranks.mjs";

const loc = key => (key ? game.i18n.localize(key) : "");
const label = cfg => loc(cfg?.label ?? cfg ?? "");
const num = value => Number(value ?? 0) || 0;

const PHYSICAL = ["weapon", "equipment", "consumable", "tool", "loot", "container"];
const LB_TO_KG = 0.45359237;

/** Nome de uma proficiência (arma, ferramenta...) traduzido pelo dnd5e; cai na chave crua. */
function traitLabel(key, trait) {
  try {
    const text = dnd5e.documents.Trait.keyLabel(key, { trait });
    if ( text && (text !== key) ) return text;
  } catch {}
  return key;
}

/** Nome de condição/efeito: condições do dnd5e e efeitos de status (Concentrando, etc.). */
function statusLabel(id) {
  const condition = CONFIG.DND5E.conditionTypes?.[id];
  if ( condition ) return label(condition);
  const effect = CONFIG.statusEffects?.find(e => e.id === id);
  return loc(effect?.name ?? effect?.label) || id;
}

/** Itens vazios criados pelo botão "+" da ficha ("Novo Magia", "Novo Talento (2)"...). */
function isPlaceholder(item) {
  const typeLabel = loc(CONFIG.Item.typeLabels?.[item.type]);
  const blank = game.i18n.format("DOCUMENT.New", { type: typeLabel });
  const sameName = (item.name === blank) || item.name.startsWith(`${blank} (`);
  return sameName && !htmlText(item.system.description?.value);
}

const htmlText = html => String(html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** Dados de exibição de um item físico (o site não guarda peso, preço nem tipo dos itens do Foundry). */
function itemDetails(item) {
  const sys = item.system;
  const weight = sys.weight ?? {};
  const unitWeight = num(weight.value ?? weight);
  const kg = (weight.units === "kg") ? unitWeight : unitWeight * LB_TO_KG;
  const conversion = num(CONFIG.DND5E.currencies?.[sys.price?.denomination ?? "gp"]?.conversion) || 1;
  const properties = [...(sys.properties ?? [])];
  return {
    id: item.id,
    name: item.name,
    type: item.type,
    subtype: sys.type?.value || null,
    typeLabel: sys.type?.label || loc(CONFIG.Item.typeLabels?.[item.type]) || item.type,
    weight: Math.round(kg * 1000) / 1000,
    price: Math.round((num(sys.price?.value) / conversion) * 100) / 100,
    rarity: sys.rarity || null,
    attunement: !!sys.attunement && (sys.attunement !== "none"),
    properties: properties.map(p => label(CONFIG.DND5E.itemProperties?.[p]) || p),
    twoHanded: properties.includes("two"),
    equipped: !!sys.equipped
  };
}

export function buildSummary(actor) {
  const system = actor.system;
  const attrs = system.attributes ?? {};
  const level = num(system.details?.level);
  const cfg = CONFIG.DND5E;

  const classes = actor.items.filter(i => i.type === "class").map(cls => ({
    name: cls.name,
    identifier: cls.system.identifier ?? null,
    levels: num(cls.system.levels),
    subclass: cls.subclass?.name ?? null,
    hitDie: cls.system.hd?.denomination ?? null
  }));

  const abilities = {};
  for ( const [key, abl] of Object.entries(system.abilities ?? {}) ) {
    abilities[key] = {
      label: cfg.abilities[key]?.abbreviation ? loc(cfg.abilities[key].abbreviation) : key,
      value: num(abl.value),
      mod: num(abl.mod),
      save: num(abl.save?.value ?? abl.save),
      saveProficient: num(abl.proficient) > 0
    };
  }

  const skills = {};
  for ( const [key, skill] of Object.entries(system.skills ?? {}) ) {
    skills[key] = {
      label: label(cfg.skills[key]) || key,
      ability: skill.ability,
      total: num(skill.total),
      passive: num(skill.passive),
      proficient: num(skill.proficient ?? skill.value)
    };
  }

  const speed = [];
  for ( const [key, movement] of Object.entries(cfg.movementTypes ?? {}) ) {
    if ( movement.hidden ) continue;
    const value = attrs.movement?.speeds?.[key] ?? attrs.movement?.[key];
    if ( value ) speed.push({ label: label(movement), value: num(value), units: attrs.movement?.units ?? "" });
  }

  const senses = [];
  for ( const [key, sense] of Object.entries(cfg.senses ?? {}) ) {
    const value = attrs.senses?.ranges?.[key] ?? attrs.senses?.[key];
    if ( value && (typeof value === "number") ) senses.push(`${label(sense)} ${value} ${attrs.senses?.units ?? ""}`.trim());
  }

  const spellSlots = [];
  for ( const [key, slot] of Object.entries(system.spells ?? {}) ) {
    if ( !num(slot?.max) ) continue;
    const lvl = Number(key.replace(/\D/g, "")) || 0;
    spellSlots.push({
      level: lvl,
      label: key === "pact" ? loc("DND5E.PactMagic") : (loc(cfg.spellLevels?.[lvl]) || `${lvl}º`),
      value: num(slot.value),
      max: num(slot.max)
    });
  }
  spellSlots.sort((a, b) => a.level - b.level);

  const spells = actor.items.filter(i => (i.type === "spell") && !isPlaceholder(i)).map(spell => ({
    name: spell.name,
    level: num(spell.system.level),
    prepared: num(spell.system.prepared) > 0 || (spell.system.level === 0),
    school: label(cfg.spellSchools?.[spell.system.school]) || null
  })).sort((a, b) => (a.level - b.level) || a.name.localeCompare(b.name));

  const features = actor.items.filter(i => (i.type === "feat") && !isPlaceholder(i)).map(feat => ({
    name: feat.name,
    type: feat.system.type?.value ?? "",
    source: feat.system.type?.subtype || null
  }));

  const traitLabels = (trait, config) => [...(trait?.value ?? [])].map(v => label(config?.[v]) || v);
  const keyLabels = (values, trait) => [...(values ?? [])].map(v => traitLabel(v, trait));

  const currency = {};
  for ( const key of Object.keys(cfg.currencies) ) currency[key] = num(system.currency?.[key]);

  const hp = attrs.hp ?? {};
  const xp = system.details?.xp;
  const spellAbility = attrs.spellcasting;

  return {
    version: 1,
    level,
    rank: getRank(level)?.rank ?? null,
    xp: xp ? { value: num(xp.value), min: num(xp.min), max: num(xp.max) } : null,
    classes,
    species: actor.items.find(i => i.type === "race")?.name ?? null,
    background: actor.items.find(i => i.type === "background")?.name ?? null,
    alignment: system.details?.alignment || null,
    hp: { value: num(hp.value), max: num(hp.effectiveMax ?? hp.max), temp: num(hp.temp), tempmax: num(hp.tempmax) },
    hitDice: attrs.hd ? { value: num(attrs.hd.value), max: num(attrs.hd.max) } : null,
    ac: attrs.ac?.value ?? null,
    initiative: attrs.init?.total ?? null,
    proficiency: num(attrs.prof),
    speed,
    senses,
    abilities,
    skills,
    spellcasting: spellAbility || spells.length
      ? { ability: spellAbility || null, dc: attrs.spell?.dc ?? null, attack: attrs.spell?.attack ?? null }
      : null,
    spellSlots,
    spells,
    features,
    languages: system.traits?.languages?.labels?.languages ?? traitLabels(system.traits?.languages, {}),
    proficiencies: {
      weapons: keyLabels(system.traits?.weaponProf?.value, "weapon"),
      armor: keyLabels(system.traits?.armorProf?.value, "armor"),
      tools: keyLabels(Object.keys(system.tools ?? {}), "tool")
    },
    items: actor.items.filter(i => PHYSICAL.includes(i.type) && !isPlaceholder(i)).map(itemDetails),
    currency,
    exhaustion: num(attrs.exhaustion),
    inspiration: !!attrs.inspiration,
    deathSaves: { success: num(attrs.death?.success), failure: num(attrs.death?.failure) },
    conditions: [...(actor.statuses ?? [])].map(statusLabel)
  };
}
