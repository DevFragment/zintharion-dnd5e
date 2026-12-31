/**
 * Zintharion — módulo de regras e visual para a ficha do dnd5e.
 * Tema, brasão, rank por nível, tabela de XP editável, níveis acima de 20,
 * Diamante Astral, Exaustão configurável e sincronização com o site Zintharion.
 */
import { MODULE_ID, ASTRAL_DIAMOND } from "./constants.mjs";
import { registerSettings } from "./settings.mjs";
import { applyProgression, getXpTable, migrateXpTable } from "./progression.mjs";
import { getRank, getRankTable, registerRankHooks, syncRankFlag, detectRankEmblems } from "./ranks.mjs";
import { decorateCharacterSheet, refreshCharacterSheets } from "./sheet.mjs";
import { createZintharionCharacterSheet } from "./sheet/character-sheet.mjs";
import { registerPlutoniumLevelUp, patchPlutoniumCurrency } from "./compat/plutonium.mjs";
import { patchPlutoniumSkills } from "./compat/plutonium-skills.mjs";
import { patchDnd5eTranslations } from "./compat/i18n-ptbr.mjs";
import { buildEnvelope, pullActor, pushActor, importSiteCharacter } from "./sync/sync.mjs";
import { SiteSyncApp, watchSiteRequests } from "./sync/sync-app.mjs";
import { addSiteSyncButtons, addPendingBuildBanner } from "./sync/sheet-sync.mjs";
import { registerLevelUpHooks } from "./sync/levelup.mjs";
import { registerCombatBar } from "./hud/combat-bar.mjs";
import { PartyApp, addPartyDirectoryButton } from "./hud/party.mjs";
import { buildSummary } from "./sync/summary.mjs";
import { registerSkills, patchSkillDefaults } from "./skills.mjs";
import { registerVouchers, VoucherApp, watchLevels } from "./vouchers.mjs";
import { registerStorage, setStorageFor, setStorageForAll } from "./storage.mjs";
import { registerConcentration, triggerArcaneExplosion } from "./concentration.mjs";

/** Versão do dnd5e em que o módulo foi testado (a mesma do module.json). */
const TESTED_DND5E = "6.0.5";

// Plutonium: registrado já no carregamento, antes dos avisos do próprio Plutonium.
registerPlutoniumLevelUp();

/**
 * Os estilos estão listados no module.json, mas o servidor só relê esse arquivo quando reinicia.
 * Se o mundo foi aberto com o manifesto antigo (só zintharion.css), carrega os que faltam
 * do mesmo jeito que o Foundry carrega estilos de módulo (camada "modules"), na ordem do
 * manifesto e com o tema por último, para o tema continuar por cima.
 */
function ensureStylesheets() {
  const files = ["sheet-layout.css", "sheet/inventory.css", "sheet/diary.css", "sheet/responsive.css",
    "sync.css", "chat.css", "combat-bar.css", "party.css", "zintharion.css"];
  const manifest = [...(game.modules.get(MODULE_ID)?.styles ?? [])].map(String);
  if ( manifest.some(s => s.endsWith("styles/combat-bar.css")) ) return;
  const version = game.modules.get(MODULE_ID)?.version ?? "";
  const style = document.createElement("style");
  style.dataset.zinFallback = "";
  style.textContent = files
    .map(file => `@import "${foundry.utils.getRoute(`modules/${MODULE_ID}/styles/${file}`)}?v=${version}" layer(modules);`)
    .join(" ");
  document.head.append(style);
}

Hooks.once("init", () => {
  if ( game.system.id !== "dnd5e" ) return;
  ensureStylesheets();
  registerSettings();

  // Diamante Astral: aparece primeiro na bolsa (maior valor).
  const { key, gpValue } = ASTRAL_DIAMOND;
  CONFIG.DND5E.currencies = {
    [key]: {
      label: "ZINTHARION.Currency.DA",
      abbreviation: "ZINTHARION.Currency.DAAbbr",
      conversion: 1 / gpValue,
      icon: `modules/${MODULE_ID}/assets/diamante-astral.svg`
    },
    ...CONFIG.DND5E.currencies
  };

  // Perícias de Zintharion (Tecnologia, Culinária, Liderança...)
  try { registerSkills(); } catch (err) {
    console.error(`${MODULE_ID} | Não foi possível registrar as perícias`, err);
  }

  // Exaustão: novo máximo, ícones numerados até 20 e morte só no último nível.
  const exhaustion = CONFIG.DND5E.conditionTypes?.exhaustion;
  if ( exhaustion ) {
    const max = game.settings.get(MODULE_ID, "exhaustionMax");
    exhaustion.levels = max;
    exhaustion.img = `modules/${MODULE_ID}/assets/exhaustion/exhaustion.svg`;
    // Regra de Zintharion: −1 no d20 e −1,5 m (5 pés) de deslocamento por nível.
    exhaustion.reduction = { ...(exhaustion.reduction ?? {}), rolls: 1, speed: 5 };
    // dnd5e 6.x: `conditions` define status por nível (padrão: morte no 6).
    if ( exhaustion.conditions ) {
      const deathStatuses = Object.values(exhaustion.conditions).flat();
      exhaustion.conditions = { [max]: deathStatuses.length ? deathStatuses : ["dead"] };
    }
  }

  // Círculos de magia além do 9º (10º até o máximo configurado).
  const maxSpellLevel = game.settings.get(MODULE_ID, "maxSpellLevel");
  for ( let level = 10; level <= maxSpellLevel; level++ ) {
    CONFIG.DND5E.spellLevels[level] = `DND5E.SpellLevel${level}`;
  }

  // XP e nível máximo
  applyProgression();

  registerRankHooks();

  // Concentração Expandida + Explosão Arcana
  try { registerConcentration(); } catch (err) {
    console.error(`${MODULE_ID} | Não foi possível ativar a Concentração Expandida`, err);
  }

  // Inventário guardado (itens que o personagem não carrega), liberado pelo Mestre
  try { registerStorage(refreshCharacterSheets); } catch (err) {
    console.error(`${MODULE_ID} | Não foi possível ativar o inventário guardado`, err);
  }

  // Vouchers de recompensa ao subir de nível, usados com aprovação do Mestre
  try { registerVouchers(refreshCharacterSheets); } catch (err) {
    console.error(`${MODULE_ID} | Não foi possível ativar os vouchers`, err);
  }

  // Ficha "Zintharion": cabeçalho largo e abas horizontais. A ficha padrão continua disponível.
  try {
    const ZintharionCharacterSheet = createZintharionCharacterSheet();
    foundry.applications.apps.DocumentSheetConfig.registerSheet(Actor, MODULE_ID, ZintharionCharacterSheet, {
      types: ["character"],
      makeDefault: true,
      label: "ZINTHARION.Sheet.Label"
    });
  } catch (err) {
    console.error(`${MODULE_ID} | Não foi possível registrar a ficha Zintharion`, err);
  }

  // API pública para outros módulos/macros (ex.: sincronização com o site).
  game.modules.get(MODULE_ID).api = {
    getRank,
    getRankTable,
    getXpTable,
    syncRankFlag,
    detectRankEmblems,
    refreshCharacterSheets,
    triggerArcaneExplosion,
    // Site Zintharion
    site: {
      open: () => SiteSyncApp.open(),
      pull: actor => pullActor(actor),
      push: actor => pushActor(actor),
      importCharacter: importSiteCharacter,
      /** O que seria enviado ao site (para inspecionar/depurar). */
      envelope: actor => buildEnvelope(actor),
      summary: actor => buildSummary(actor)
    },
    /** Vouchers de recompensa (Mestre). */
    vouchers: () => VoucherApp.open(),
    /** Inventário guardado (Mestre), para macros: storage.openAll(), storage.closeAll(), storage.set(ator, true). */
    storage: {
      openAll: () => setStorageForAll(true),
      closeAll: () => setStorageForAll(false),
      set: (actor, open) => setStorageFor(actor, open)
    },
    /** Painel "Grupo" (Mestre). */
    party: () => PartyApp.open()
  };
});

// Rótulos dos espaços de magia 10º+ (o sistema só traduz até o 9º) e tradução pt-BR desatualizada do dnd5e.
Hooks.once("i18nInit", () => {
  if ( game.system.id !== "dnd5e" ) return;
  try { patchDnd5eTranslations(); } catch (err) { console.warn(`${MODULE_ID} | Tradução pt-BR`, err); }
  for ( const model of Object.values(CONFIG.DND5E.spellcasting ?? {}) ) {
    if ( !model?.slots || model.isSingleLevel || (typeof model.getLabel !== "function") ) continue;
    const original = model.getLabel.bind(model);
    model.getLabel = (options={}) => {
      if ( options.level > 9 ) return game.i18n.localize(`DND5E.SpellLevel${options.level}`);
      return original(options);
    };
  }
});

Hooks.once("setup", () => {
  if ( game.system.id !== "dnd5e" ) return;
  try { patchSkillDefaults(); } catch (err) { console.error(`${MODULE_ID} | Atributo padrão das perícias`, err); }
});

Hooks.once("ready", () => {
  if ( game.system.id !== "dnd5e" ) return;
  // Garante a tabela certa mesmo se outro módulo mexer depois do init.
  applyProgression();
  // GM: troca a tabela padrão antiga salva no mundo pela de Zintharion (e o site recebe a nova).
  migrateXpTable().catch(err => console.warn(`${MODULE_ID} | Tabela de XP`, err));
  // GM: procura emblemas de rank na pasta assets/zintharion/ranks.
  if ( game.user.isGM ) detectRankEmblems().catch(err => console.warn(`${MODULE_ID} | Emblemas`, err));
  // Plutonium: Diamante Astral conta como dinheiro na Loja de Equipamentos.
  try { patchPlutoniumCurrency(); } catch (err) { console.warn(`${MODULE_ID} | Plutonium`, err); }
  // Plutonium: perícias de Zintharion nas escolhas do importador.
  patchPlutoniumSkills().catch(err => console.warn(`${MODULE_ID} | Plutonium: perícias`, err));
  // Subir de nível: confere o XP e oferece enviar ao site.
  try { registerLevelUpHooks(); } catch (err) { console.warn(`${MODULE_ID} | Subir de nível`, err); }
  // Vouchers: entrega o que os personagens ganharam desde a última vez.
  try { watchLevels(); } catch (err) { console.warn(`${MODULE_ID} | Vouchers`, err); }
  // Barra de combate no rodapé (com o token selecionado).
  try { registerCombatBar(); } catch (err) { console.warn(`${MODULE_ID} | Barra de combate`, err); }
  // Avisa quando o site pede Receber/Enviar numa ficha deste usuário.
  try { watchSiteRequests(); } catch (err) { console.warn(`${MODULE_ID} | Pedidos do site`, err); }
  warnUntestedSystem();
});

/**
 * (GM) O módulo mexe em peças internas da ficha do dnd5e. Se o sistema mudou de versão
 * principal, avisa uma vez por versão: partes da ficha podem quebrar até o módulo ser atualizado.
 */
function warnUntestedSystem() {
  if ( !game.user.isGM ) return;
  const tested = game.modules.get(MODULE_ID)?.relationships?.systems?.find?.(s => s.id === "dnd5e")?.compatibility?.verified
    ?? TESTED_DND5E;
  const current = game.system.version;
  if ( String(current).split(".")[0] === String(tested).split(".")[0] ) return;
  const key = `${MODULE_ID}.untestedSystem`;
  if ( localStorage.getItem(key) === current ) return;
  localStorage.setItem(key, current);
  ui.notifications.warn(game.i18n.format("ZINTHARION.UntestedSystem", { current, tested }), { permanent: true });
}

// Botão "Site Zintharion" na aba de Atores.
Hooks.on("renderActorDirectory", (app, element) => {
  if ( game.system.id !== "dnd5e" ) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const actions = root?.querySelector(".header-actions");
  if ( actions ) addPartyDirectoryButton(actions);
  if ( !actions || actions.querySelector(".zin-site-directory") ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "zin-site-directory";
  button.innerHTML = `<i class="fa-solid fa-cloud" inert></i> ${game.i18n.localize("ZINTHARION.Sync.DirectoryButton")}`;
  button.addEventListener("click", () => SiteSyncApp.open());
  actions.append(button);
});

Hooks.on("renderCharacterActorSheet", (app, element) => {
  try {
    decorateCharacterSheet(app, element);
  } catch (err) {
    console.error(`${MODULE_ID} | Falha ao decorar a ficha`, err);
  }
  try {
    addSiteSyncButtons(app);
    addPendingBuildBanner(app);
  } catch (err) {
    console.error(`${MODULE_ID} | Site`, err);
  }
});
