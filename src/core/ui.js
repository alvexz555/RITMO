/* RITMO · navegação, modal de confirmação, renderização, backup e
   configurações (movido do monolito). Importa os módulos para renderizar;
   os módulos chamam render* via runtime (sem ciclo). */
import { DAY, $, uid, esc, dateLabel, weekStart, clamp } from '../utils/index.js';
import { state, setState, confirmCallback, setConfirmCallback, runtime } from './context.js';
import { initialState, save, toast } from '../storage/state.js';
import { STORAGE_KEY } from '../services/supabase.js';
import { syncDay, levelData, rankName } from './progressao.js';
import { isDone } from '../modules/missoes.js';
import { fitLibrary, renderFitLibrary, workoutsThisWeek, workoutNames } from '../modules/ggfit.js';
import { walletBalance } from '../modules/financas.js';
import { dailyMissions, achievementList, checkAchievements } from '../modules/revisao.js';
import { renderAttributeRace } from '../modules/attribute-race.js';

/* =========================================================
   NAVEGAÇÃO
========================================================= */

const pageNames={
  home:"Painel de hoje",
  missions:"Missões",
  workout:"GG FIT",
  agenda:"Agenda",
  progress:"Progressão",
  finance:"Finanças",
  shop:"Loja",
  character:"Personagem",
  companion:"Wattson",
  review:"Revisão diária",\n  attributes:"Atributos"
};

function go(page){
  if(!pageNames[page])return;
  toggleMobileNav(false);
  /* Lembra a tela nesta aba: se a página recarregar (auth, SW, memória
     do celular), volta pra onde o usuário estava, não pra home. */
  try{ sessionStorage.setItem("ritmo-last-page", page); }catch(e){}

  document.querySelectorAll(".view").forEach(v=>v.classList.remove("active"));
  $("page-"+page).classList.add("active");

  document.querySelectorAll("[data-page]").forEach(b=>{
    b.classList.toggle("active",b.dataset.page===page);
  });

  $("topTitle").textContent=pageNames[page];
  window.scrollTo({top:0,behavior:"smooth"});
  renderAll();
}

/* Menu do celular (botão ☰): abre/fecha o painel com todas as páginas. */
function toggleMobileNav(force){
  const sheet=$("mobileNavSheet"),backdrop=$("mobileNavBackdrop");
  if(!sheet||!backdrop)return;
  const open=typeof force==="boolean"?force:!sheet.classList.contains("open");
  sheet.classList.toggle("open",open);
  backdrop.classList.toggle("open",open);
}

document.querySelectorAll("[data-page]").forEach(button=>{
  button.addEventListener("click",()=>go(button.dataset.page));
});

/* =========================================================
   MODAL DE CONFIRMAÇÃO
========================================================= */

function confirm(title,text,callback){
  $("confirmTitle").textContent=title;
  $("confirmText").textContent=text;
  setConfirmCallback(callback);
  $("confirmModal").classList.add("open");
}

function closeModal(){
  $("confirmModal").classList.remove("open");
  setConfirmCallback(null);
}

$("confirmAction").addEventListener("click",()=>{
  const callback=confirmCallback;
  closeModal();
  if(callback)callback();
});

$("confirmModal").addEventListener("click",e=>{
  if(e.target===$("confirmModal"))closeModal();
});

/* =========================================================
   RENDERIZAÇÃO
========================================================= */

function renderHeader(){
  const level=levelData();
  $("topXP").textContent=state.xp+" XP";
  $("topCoins").textContent=walletBalance()+" MC";
  $("topHP").textContent=state.hp+" HP";
  $("todayDate").textContent=new Intl.DateTimeFormat("pt-BR",{
    weekday:"long",day:"numeric",month:"long",year:"numeric"
  }).format(new Date());

  $("homeName").textContent=state.profile.name;
  $("homeAvatar").textContent=state.profile.name.charAt(0).toUpperCase()||"P";
  $("homeRank").textContent=rankName(level.level).toUpperCase();
  $("homeLevel").textContent=`Nível ${level.level} · ${state.profile.className}`;
  $("xpLabel").textContent=`${level.progress} / ${level.needed} XP`;
  $("xpBar").style.width=(level.progress/level.needed*100)+"%";

  $("homeHP").textContent=state.hp;
  $("hpText").textContent=state.hp+" / 100 HP";
  $("hpBar").style.width=state.hp+"%";
  $("homeCoins").textContent=walletBalance();
}

function missionHTML(m){
  const done=isDone(m);
  return `<div class="mission-row">
    <div class="mission-icon">${esc(m.icon||"◈")}</div>
    <div class="mission-info">
      <strong>${esc(m.title)}</strong>
      <small>${esc(m.type)} · ${m.xp} XP · ${esc(m.difficulty)}</small>
    </div>
    <div class="mission-actions">
      ${done
        ? `<span class="done-tag">✓ Feita</span><button class="btn btn-small" onclick="undoMission('${m.id}')">↶</button>`
        : `<button class="btn btn-primary btn-small" onclick="completeMission('${m.id}')">Concluir</button>`}
      <button class="btn btn-small btn-danger" onclick="deleteMission('${m.id}')">×</button>
    </div>
  </div>`;
}

function renderMissions(){
  const filter=$("missionFilter").value;
  const missions=state.missions.filter(m=>filter==="all"||m.type===filter);
  $("missionList").innerHTML=missions.length
    ?missions.map(missionHTML).join("")
    :'<div class="empty">Nenhuma missão nesta categoria.</div>';

  const all=state.missions.filter(m=>m.type!=="task");
  const done=all.filter(m=>isDone(m)).length;
  $("missionDone").textContent=done;
  $("missionPending").textContent=all.length-done;
}

function renderHome(){
  const missions=state.missions.filter(m=>m.type!=="task");
  const done=missions.filter(m=>isDone(m)).length;
  $("homeMissionCount").textContent=`${done}/${missions.length}`;
  $("homeMissions").innerHTML=missions.length
    ?missions.slice(0,5).map(missionHTML).join("")
    :'<div class="empty">Crie sua primeira missão.</div>';

  $("summaryMissions").textContent=done;
  $("summaryWorkouts").textContent=state.workouts.filter(w=>w.date===DAY()).length;

  const count=workoutsThisWeek().length;
  $("bossProgress").textContent=`${Math.min(count,state.boss.target)}/${state.boss.target} treinos`;
  $("bossBar").style.width=Math.min(100,count/state.boss.target*100)+"%";
  $("dailyMessage").textContent=done===missions.length&&missions.length
    ?"Missões do dia concluídas. Excelente organização."
    :"Escolha uma missão e avance um passo.";
  if(state.boss.claimed){
    $("bossName").textContent="Guardião derrotado";
    $("bossDescription").textContent="Você conquistou a recompensa semanal.";
  }else{
    $("bossName").textContent="Guardião da Constância";
    $("bossDescription").textContent=`Conclua ${state.boss.target} treinos nesta semana.`;
  }
}

function renderAgenda(){
  const list=[...state.events].sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));
  $("upcomingEvents").innerHTML=list.length?list.map(event=>`
    <div class="list-row">
      <div class="event-date"><b>${event.date.slice(8,10)}</b><small>${event.date.slice(5,7)}</small></div>
      <div style="flex:1;min-width:0"><strong class="small">${esc(event.title)}</strong><div class="muted small">${dateLabel(event.date)} ${event.time?"· "+esc(event.time):""}</div>${event.note?`<div class="muted small">${esc(event.note)}</div>`:""}</div>
      <button class="btn btn-small btn-danger" onclick="deleteEvent('${event.id}')">×</button>
    </div>`).join(""):'<div class="empty">Sua agenda está livre.</div>';
}

function renderWorkouts(){
  const weekly=workoutsThisWeek();
  const totalMinutes=state.workouts.reduce((n,w)=>n+w.minutes,0);
  $("weeklyWorkouts").textContent=weekly.length;
  $("weeklyWorkoutBar").style.width=Math.min(100,weekly.length/5*100)+"%";
  $("totalWorkoutMinutes").textContent=totalMinutes+" min";

  const list=[...state.workouts].reverse().slice(0,20);
  $("workoutHistory").innerHTML=list.length?list.map(w=>`
    <div class="list-row">
      <div style="flex:1"><strong class="small">${esc(w.name||workoutNames[w.type]||w.type)}</strong><div class="muted small">${dateLabel(w.date)} · ${w.minutes} min · ${esc(w.intensity)}</div></div>
      <span class="chip">+${w.xp} XP</span>
    </div>`).join(""):'<div class="empty">Nenhum treino registrado.</div>';
}

function renderFinance(){
  $("walletBalance").textContent=walletBalance().toLocaleString("pt-BR")+" ◈";
  const list=[...state.transactions].reverse().slice(0,20);
  $("transactionHistory").innerHTML=list.length?list.map(t=>`
    <div class="list-row">
      <div style="flex:1"><strong class="small">${esc(t.title)}</strong><div class="muted small">${dateLabel(t.date)}</div></div>
      <b class="${t.type==="in"?"accent":"red"}">${t.type==="in"?"+":"−"}${t.value}</b>
      ${!t.system?`<button class="btn btn-small btn-danger" onclick="deleteTransaction('${t.id}')">×</button>`:""}
    </div>`).join(""):'<div class="empty">Nenhuma movimentação.</div>';
}

function renderShop(){
  $("shopGrid").innerHTML=state.rewards.map(r=>`
    <div class="card shop-item">
      <span class="shop-icon">${esc(r.icon||"🎁")}</span>
      <strong>${esc(r.name)}</strong>
      <p>Recompensa definida por você.</p>
      <span class="gold small"><b>${r.price} ◈</b></span>
      <button class="btn btn-primary" onclick="buyReward('${r.id}')">Resgatar</button>
    </div>`).join("");
}

function renderCharacter(){
  const level=levelData();
  $("characterAvatar").textContent=state.profile.name.charAt(0).toUpperCase()||"P";
  $("characterName").textContent=state.profile.name;
  $("characterClass").textContent=state.profile.className;
  $("characterRank").textContent=rankName(level.level).toUpperCase();
  $("profileName").value=state.profile.name;
  $("profileClass").value=state.profile.className;
  $("profileGoal").value=state.profile.goal||"";
  $("profileRule").value=state.profile.rule||"";
}

function renderProgress(){
  const level=levelData();
  $("progressLevel").textContent=level.level;
  $("progressXP").textContent=state.xp.toLocaleString("pt-BR");
  $("perfectDays").textContent=state.reviews.filter(r=>r.perfect).length;
  $("statMissions").textContent=state.history.filter(h=>h.type==="mission").length;
  $("statWorkouts").textContent=state.workouts.length;
  $("statReviews").textContent=state.reviews.length;
  $("statStreak").textContent=state.bestStreak+" dias";

  $("achievements").innerHTML=achievementList.map(a=>{
    const unlocked=state.achievements.includes(a.id);
    return `<div class="list-row">
      <span style="font-size:1.35rem">${unlocked?a.icon:"🔒"}</span>
      <div style="flex:1"><strong class="small">${esc(a.name)}</strong><div class="muted small">${esc(a.description)}</div></div>
      <span class="chip">${unlocked?"Desbloqueada":"Bloqueada"}</span>
    </div>`;
  }).join("");

  const history=state.history.slice(0,20);
  $("activityHistory").innerHTML=history.length?history.map(h=>`
    <div class="list-row">
      <div style="flex:1"><strong class="small">${esc(h.text)}</strong><div class="muted small">${dateLabel(h.date)}</div></div>
      <span class="chip">${h.type==="xp"||h.type==="mission"?"XP":h.type==="workout"?"TREINO":h.type.toUpperCase()}</span>
    </div>`).join(""):'<div class="empty">Sua jornada começa agora.</div>';
}

function renderChat(){
  const log=$("chatLog");
  const messages=state.chat.slice(-40);
  log.innerHTML=messages.length?messages.map(m=>
    `<div class="bubble ${m.role==="user"?"user":"bot"}">${esc(m.text)}</div>`
  ).join(""):'<div class="bubble bot">Estou por aqui. Qual é a próxima missão que precisamos tirar do papel?</div>';
  log.scrollTop=log.scrollHeight;
}

function renderReview(){
  const missions=dailyMissions();
  const done=missions.filter(m=>isDone(m)).length;
  const pending=missions.length-done;

  $("reviewHP").textContent=state.hp;
  $("reviewHPBar").style.width=state.hp+"%";
  $("reviewStatus").textContent=state.day.closed?"Fechado":state.day.started?"Em andamento":"Não iniciado";

  $("reviewMissionList").innerHTML=missions.length?missions.map(m=>`
    <div class="mission-row">
      <div class="mission-icon">${esc(m.icon||"◈")}</div>
      <div class="mission-info"><strong>${esc(m.title)}</strong><small>${esc(m.type)}</small></div>
      <span class="${isDone(m)?"done-tag":"muted small"}">${isDone(m)?"✓ Concluída":"Pendente"}</span>
    </div>`).join(""):'<div class="empty">Crie missões para revisar seu dia.</div>';

  $("reviewButton").disabled=state.day.closed;
  $("reviewButton").textContent=state.day.closed?"Dia já revisado":state.day.started?"Fechar dia":"Iniciar dia";

  if(state.day.closed){
    $("reviewExplanation").textContent=
      `Resultado: ${done}/${missions.length} missões. Dano: ${state.day.damage} HP. Recuperação: ${state.day.heal} HP. XP preservado.`;
  }else if(state.day.started){
    $("reviewExplanation").textContent=
      `${pending} missão(ões) pendente(s). O fechamento é definitivo para hoje.`;
  }else{
    $("reviewExplanation").textContent=
      "Inicie o dia para habilitar o fechamento. O modo disciplinado é opcional.";
  }
}

function renderAll(){
  syncDay();
  checkAchievements();
  renderHeader();
  renderHome();
  renderMissions();
  renderWorkouts();
  renderFitLibrary();
  renderAgenda();
  renderFinance();
  renderShop();
  renderCharacter();
  renderProgress();
  renderChat();
  renderReview();
  renderAttributeRace();
  $("disciplineToggle").checked=state.disciplined;
}

/* =========================================================
   BACKUP E RESTAURAÇÃO
========================================================= */

function exportData(){
  const blob=new Blob([JSON.stringify(state,null,2)],{type:"application/json"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=url;
  a.download="ritmo-ggfit-backup-"+DAY()+".json";
  a.click();
  URL.revokeObjectURL(url);
  toast("Backup exportado.");
}

function importData(file){
  if(!file)return;
  const reader=new FileReader();
  reader.onload=()=>{
    try{
      const imported=JSON.parse(reader.result);
      if(!imported||typeof imported!=="object"||!Array.isArray(imported.missions)){
        throw new Error("Arquivo inválido");
      }
      confirm("Restaurar backup?","Os dados atuais serão substituídos pelos dados do arquivo.",()=>{
        setState(imported);
        syncDay();save();renderAll();
        toast("Backup restaurado.");
      });
    }catch(error){
      toast("Não foi possível ler esse backup.");
    }
  };
  reader.readAsText(file);
}

function resetData(){
  confirm("Apagar todos os dados?","Esta ação não pode ser desfeita. Exporte um backup antes, se quiser preservar seu progresso.",()=>{
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LOCAL_UPDATED_KEY);
    setState(initialState());
    save();renderAll();go("home");
    toast("Dados reiniciados.");
  });
}

/* =========================================================
   ATALHOS DE CONFIGURAÇÃO
========================================================= */

function addSettings(){
  const main=document.querySelector(".main");
  if(!main)return;
  const footer=main.querySelector(":scope > .footer-note");
  const box=document.createElement("div");
  box.className="card";
  box.style.marginTop="15px";
  box.innerHTML=`
    <h3>Dados e segurança</h3>
    <p class="small muted">Exporte uma cópia dos seus dados antes de trocar de navegador ou dispositivo.</p>
    <div class="form-row">
      <button class="btn" id="exportButton">Exportar backup</button>
      <label class="btn" style="text-align:center;cursor:pointer">Importar backup<input id="importFile" type="file" accept="application/json" hidden></label>
    </div>
    <button class="btn btn-danger btn-block" style="margin-top:10px" id="resetButton">Reiniciar todos os dados</button>
  `;
  if(footer){ main.insertBefore(box,footer); }
  else { main.appendChild(box); }
  $("exportButton").addEventListener("click",exportData);
  $("importFile").addEventListener("change",e=>importData(e.target.files[0]));
  $("resetButton").addEventListener("click",resetData);
}

export { pageNames, go, toggleMobileNav, confirm, closeModal, renderHeader,
  renderMissions, renderHome, renderAgenda, renderWorkouts, renderFinance,
  renderShop, renderCharacter, renderProgress, renderChat, renderReview,
  renderAll, exportData, importData, resetData, addSettings };
