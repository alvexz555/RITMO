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
import { createWattson } from './ai/index.js';
import { initWattsonUI } from './ai/interface/ui.js';
import { createAppHandlers } from './ai/interface/app-handlers.js';
import { localAnswer } from './modules/chat.js';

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

// Handlers referenciados por onclick inline no HTML/JS renderizado:
Object.assign(window, {
  go, toggleMobileNav, closeModal,
  completeMission, undoMission, deleteMission,
  setFitFilter, openFitWorkout, closeFitWorkout, completeFitWorkout,
  deleteEvent, deleteTransaction, buyReward,
});

setupAuthUI();
/* Wattson AI: AI_ENABLED=false em produção — nasce em modo básico por
   regras, sem baixar/carregar modelo. Opt-in de teste é explícito no
   painel. Ferramentas só via Guard + confirmação + função oficial. */
const wattson = createWattson({
  getState: () => state,
  handlers: createAppHandlers(),
  answerFn: localAnswer,
});
initWattsonUI(wattson);

/* =========================================================
   INICIALIZAÇÃO
========================================================= */

try{
  syncDay();
  addSettings();
  renderAll();
  go("home");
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
  navigator.serviceWorker.register("./sw.js").catch(()=>{});
}
