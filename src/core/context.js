/* RITMO · contexto compartilhado (migração estrutural M2).
   No monolito, `state` era global. Aqui ele vive neste módulo e os demais
   importam { state } — live binding de ES modules: quando setState troca o
   objeto (login na nuvem, importar backup, reset), todos veem o novo objeto;
   mutações em propriedades são no mesmo objeto, como antes.
   Funções cruzadas (render/save/confirm...) são registradas em `runtime`
   na inicialização para evitar import circular render <-> módulos. */
export let state = null;
export function setState(novo){ state = novo; }
export let confirmCallback = null;
export function setConfirmCallback(fn){ confirmCallback = fn; }
export const runtime = {
  save: null, toast: null, renderAll: null, queueCloudSave: null,
  confirm: null, closeModal: null, go: null,
  renderMissions: null, renderAgenda: null, renderFinance: null,
  renderShop: null, renderChat: null, renderFitLibrary: null,
  checkAchievements: null,
};
