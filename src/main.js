/* RITMO · ponto de entrada (migração estrutural).
   Registra as funções cruzadas em runtime, expõe os handlers usados pelo
   HTML inline (onclick) e inicializa igual ao monolito. */
import { state, runtime } from './core/context.js';
import { save, toast } from './storage/state.js';
import { syncDay } from './core/progressao.js';
import { completeMission, undoMission, deleteMission } from './modules/missoes.js';
import { setFitFilter, openFitWorkout, closeFitWorkout, completeFitWorkout, renderFitLibrary } from './modules/ggfit.js';
import { deleteEvent } from './modules/agenda.js';
import { deleteTransaction, buyReward } from './modules/financas.js';
import { useSecondChance, checkAchievements } from './modules/revisao.js';
import { go, toggleMobileNav, confirm, closeModal, renderAll, renderMissions,
  renderAgenda, renderFinance, renderShop, renderChat, exportData, resetData,
  addSettings } from './core/ui.js';
import { queueCloudSave, bootAuth, handleLogout, setupAuthUI, showAuthScreen,
  supabaseConfigured, syncStateToCloud, getCurrentUser } from './services/supabase.js';
import { localAnswer, registerChatForm } from './modules/chat.js';
import { renderAttributeRace } from './modules/attribute-race.js';

/* Marcador de versão: o HTML (network-first, sempre fresco) confere
   isto pra detectar JS velho servido do cache do SW anterior. */
window.__RITMO_BUILD = '20261217-wattson-cancelar';

runtime.save = save;
runtime.toast = toast;
runtime.renderAll = renderAll;
runtime.queueCloudSave = queueCloudSave;
runtime.confirm = confirm;
runtime.closeModal = closeModal;
runtime.go = go;
runtime.renderMissions = renderMissions;
runtime.renderAgenda = renderAgenda;
runtime.renderFinance = renderFinance;
runtime.renderShop = renderShop;
runtime.renderChat = renderChat;
runtime.renderFitLibrary = renderFitLibrary;
runtime.syncDay = syncDay;
runtime.checkAchievements = checkAchievements;
runtime.renderAttributeRace = renderAttributeRace;

// Handlers referenciados por onclick inline no HTML/JS renderizado:
Object.assign(window, {
  go, toggleMobileNav, closeModal,
  completeMission, undoMission, deleteMission,
  setFitFilter, openFitWorkout, closeFitWorkout, completeFitWorkout,
  deleteEvent, deleteTransaction, buyReward,
});

setupAuthUI();
/* Chat primeiro, IA depois: o envio é registrado antes de criar o
   Wattson e delega pra ele quando existe; sem IA (falha de init ou
   modo básico), responde pelas regras. Enviar nunca recarrega a
   página nem sai da tela — era o bug "voltou pra tela inicial". */
let wattson = null;
let wattsonUI = null;
registerChatForm(
  async (message, opts) => {
    /* Modo básico responde NA HORA pelas regras, sem esperar init,
       detecção de hardware ou IndexedDB da IA: no POCO, delegar pro
       Wattson ainda inicializando (painel em "Carregando
       compatibilidade…") deixava a bolha em "…" pra sempre quando
       qualquer sonda/IDB pendurava. Só delega com modelo instalado
       e IA pronta — aí sim o caminho de modelo é o escolhido. */
    const basic = !wattson || !wattson.ready || wattson.status().basicMode;
    if (basic) return { content: localAnswer(message), mode: 'regras' };
    return wattson.chat(message, opts);
  },
  () => wattsonUI?.render(),
);
/* Wattson AI: AI_ENABLED=false em produção — nasce em modo básico por
   regras, sem baixar/carregar modelo. Opt-in de teste é explícito no
   painel. Ferramentas só via Guard + confirmação + função oficial.
   Import dinâmico em segundo plano: se qualquer módulo da IA falhar
   ao carregar, o app e o chat (modo básico) seguem de pé. */
(async () => {
  try {
    const [{ createWattson: makeWattson }, { initWattsonUI: mountWattsonUI },
      { createAppHandlers: makeAppHandlers }] = await Promise.all([
      import('./ai/index.js'),
      import('./ai/interface/ui.js'),
      import('./ai/interface/app-handlers.js'),
    ]);
    wattson = makeWattson({
      getState: () => state,
      handlers: makeAppHandlers(),
      answerFn: localAnswer,
    });
    wattsonUI = mountWattsonUI(wattson);
    if (window.RITMO) window.RITMO.wattson = wattson;
  } catch (e) {
    console.error('RITMO: Wattson AI não inicializou; chat segue no modo básico:', e);
    wattson = null;
    const panel = document.getElementById('wattsonAiPanel');
    if (panel) {
      panel.innerHTML = '<div class="card-head"><h3>Wattson AI</h3><span class="chip">MODO BÁSICO</span></div>'
        + '<p class="small muted">A IA de modelo não inicializou neste aparelho; '
        + 'o Wattson responde pelo modo básico por regras.</p>';
    }
  }
})();

/* =========================================================
   INICIALIZAÇÃO
========================================================= */

try{
  syncDay();
  addSettings();
  renderAll();
  /* Restaura a tela da aba após reload; abertura nova começa na home.
     go() valida o nome — valor estranho cai fora e fica na home. */
  let lastPage = null;
  try{ lastPage = sessionStorage.getItem("ritmo-last-page"); }catch(e){}
  go(lastPage || "home");
  if(!document.querySelector(".view.active")) go("home");
}catch(e){
  console.error("RITMO: erro na inicialização do app:", e);
}
/* Fase 1 · Supabase: verifica a sessão e mostra a tela de login
   quando configurado e sem sessão. Sem credenciais, o app segue
   em modo local e a tela de login fica oculta. */
bootAuth();
/* Segurança: se a verificação de sessão travar ou falhar em
   silêncio, a tela de login aparece mesmo assim após 3s — mas
   nunca enquanto a troca do código do Google ainda está rolando. */
setTimeout(() => {
  try{
    const hasCode = new URLSearchParams(window.location.search).get("code");
    if(supabaseConfigured && !getCurrentUser() && !hasCode) showAuthScreen(true);
  }catch(e){ console.error("RITMO: fallback de login falhou:", e); }
}, 3000);

window.RITMO={
  getState:()=>structuredClone(state),
  exportData,
  resetData,
  useSecondChance,
  go,
  getUser:()=>getCurrentUser(),
  logout:handleLogout,
  syncToCloud:syncStateToCloud,
  wattson
};
// PWA (M5): registra o service worker do app shell, se disponível.
if ("serviceWorker" in navigator && document.querySelector('script[type="module"]')) { // build HTML único não tem sw.js
  /* updateViaCache none + update(): sem isso o navegador pode demorar
     a perceber SW novo (cache HTTP/throttle) e a aba segue com JS da
     versão anterior. SW novo ativa e limpa o cache velho. */
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    /* SW novo assumiu com a aba aberta em JS velho: recarrega UMA vez
       pra HTML+JS ficarem coerentes (progresso/tela são restaurados
       no boot). Primeira instalação não recarrega ninguém. */
    if (!hadController) return;
    try {
      if (sessionStorage.getItem("ritmo-sw-reloaded")) return;
      sessionStorage.setItem("ritmo-sw-reloaded", "1");
    } catch (e) { /* sem sessionStorage, recarrega mesmo assim */ }
    location.reload();
  });
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
    .then((reg) => reg.update())
    .catch(()=>{});
}
