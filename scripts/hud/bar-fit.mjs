/**
 * Encaixe da barra de combate com o chat: o campo de mensagem do Foundry flutua para a esquerda
 * da barra lateral quando a aba Chat não está à vista, em cima do rodapé. Aqui a barra mede o
 * espaço livre e encolhe até ele (os ícones que não cabem rolam na bandeja). Se sobrar pouco
 * demais, ela sobe e fica logo acima do campo de mensagem.
 */

/** Menor largura em que a barra ainda é prática; abaixo disso ela sobe. */
const MIN_WIDTH = 560;
/** Folga entre a barra e o chat. */
const GAP = 14;
/** Faixa do rodapé que a barra ocupa (placa e brasão), fixa para a medida não depender da própria largura. */
const BAND = 190;
/** Quanto a barra pode subir, em relação à altura da tela. Mais que isso ela pararia no meio do mapa. */
const MAX_LIFT = 0.35;

const isLog = el => el.matches(".chat-log, #chat-log, ol");

function visibleRect(el) {
  if ( !el?.isConnected || (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) ) return null;
  const rect = el.getBoundingClientRect();
  return (rect.width > 1) && (rect.height > 1) ? rect : null;
}

/** O chat está na barra lateral aberta ou numa janela própria: nada dele flutua sobre o rodapé. */
function chatDocked() {
  if ( ui.chat?.popout?.rendered ) return true;
  return !!ui.sidebar?.expanded && (ui.sidebar.tabGroups?.primary === "chat");
}

/** Partes do campo de mensagem que a pessoa vê e usa. */
const WIDGETS = "button, input, select, textarea, prose-mirror, [contenteditable='true'], #chat-message";

/** Retângulo do que dá para usar dentro do elemento. Moldura vazia ou transparente de outro módulo não conta. */
function widgetsRect(el) {
  const rects = [el, ...el.querySelectorAll(WIDGETS)].filter(e => e.matches(WIDGETS)).map(visibleRect).filter(Boolean);
  if ( !rects.length ) return null;
  return {
    left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)),
    top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom))
  };
}

/** O que está flutuando no chat: o campo com os botões, e os cartões (a lista vazia não conta). */
function chatRects() {
  const controls = [];
  const cards = [];
  if ( chatDocked() ) return { controls, cards };
  for ( const child of document.getElementById("chat-notifications")?.children ?? [] ) {
    if ( isLog(child) ) cards.push(...Array.from(child.children, visibleRect));
    else controls.push(widgetsRect(child));
  }
  return { controls: controls.filter(Boolean), cards: cards.filter(Boolean) };
}

/**
 * Mede e aplica o encaixe.
 * @param {HTMLElement} bar  A barra de combate.
 * @returns {boolean}        Se a largura ou a altura mudou.
 */
export function fitBar(bar) {
  if ( !bar?.isConnected || !bar.offsetWidth ) return false;
  const rect = bar.getBoundingClientRect();
  // A interface do Foundry pode estar em outra escala: as medidas da tela voltam para px da barra.
  const scale = (rect.width / bar.offsetWidth) || 1;
  const oldLift = parseFloat(bar.style.getPropertyValue("--zb-lift")) || 0;
  const bottom = rect.bottom + (oldLift * scale);
  const inBand = r => (r.right > rect.left) && (r.bottom > (bottom - (BAND * scale))) && (r.top < bottom);
  const roomTo = rects => Math.floor((Math.min(...rects.map(r => r.left)) - rect.left) / scale) - GAP;

  const { controls, cards } = chatRects();
  const chat = [...controls, ...cards].filter(inBand);
  const sidebar = [visibleRect(document.getElementById("sidebar"))].filter(r => r && inBand(r));

  let room = sidebar.length ? roomTo(sidebar) : Infinity;
  if ( room < MIN_WIDTH ) room = Infinity;
  let lift = 0;
  if ( chat.length ) {
    const beside = Math.min(room, roomTo(chat));
    if ( beside >= MIN_WIDTH ) room = beside;
    else {
      const fields = controls.filter(inBand);
      if ( fields.length ) {
        const height = Math.ceil((bottom - Math.min(...fields.map(r => r.top))) / scale) + GAP;
        // Campo alto demais: a barra fica no rodapé, na menor largura.
        if ( height <= (window.innerHeight / scale * MAX_LIFT) ) lift = Math.max(0, height);
        else room = Math.max(beside, MIN_WIDTH);
      }
    }
  }

  let changed = false;
  const set = (name, value) => {
    if ( bar.style.getPropertyValue(name) === value ) return;
    if ( value ) bar.style.setProperty(name, value);
    else bar.style.removeProperty(name);
    changed = true;
  };
  set("--zb-room", Number.isFinite(room) ? `${room}px` : "");
  set("--zb-lift", lift ? `${lift}px` : "");
  return changed;
}

/**
 * Refaz o encaixe quando o chat, a barra lateral ou a janela mudam.
 * @param {() => HTMLElement|null} getBar  A barra atual (ela é recriada ao trocar de token).
 * @param {() => void} onChange            Chamado quando o encaixe muda.
 * @returns {() => void}                   Agenda uma medida.
 */
export function watchBarFit(getBar, onChange) {
  let frame = null;
  const watched = new Set();
  const schedule = () => { frame ??= requestAnimationFrame(run); };
  const sizes = new ResizeObserver(schedule);
  const nodes = new MutationObserver(schedule);
  let chat = null;

  function run() {
    frame = null;
    const bar = getBar();
    // O Foundry pode redesenhar o chat: observa sempre os elementos que estão na tela agora.
    const now = document.getElementById("chat-notifications");
    if ( now !== chat ) {
      nodes.disconnect();
      chat = now;
      if ( chat ) nodes.observe(chat, { childList: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    }
    const targets = new Set([chat, ...(chat?.children ?? []), document.getElementById("sidebar"), bar?.parentElement].filter(Boolean));
    for ( const el of watched ) if ( !targets.has(el) ) { sizes.unobserve(el); watched.delete(el); }
    for ( const el of targets ) if ( !watched.has(el) ) { sizes.observe(el); watched.add(el); }
    if ( fitBar(bar) ) onChange();
  }

  window.addEventListener("resize", schedule);
  document.getElementById("sidebar")?.addEventListener("transitionend", schedule);
  for ( const hook of ["collapseSidebar", "changeSidebarTab", "renderChatLog", "renderSidebar", "renderChatInput", "clientSettingChanged"] ) Hooks.on(hook, schedule);
  return schedule;
}
