/* RITMO · missões (movido do monolito; criação virou createMission oficial) */
import { DAY, $, uid, clamp } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save, toast } from '../storage/state.js';
import { addXP, addCoins } from '../core/progressao.js';
import { awardAttributePoint } from './attribute-race.js';

/* =========================================================
   MISSÕES
========================================================= */

function isDone(mission,date=DAY()){
  return (mission.doneDates||[]).includes(date);
}

function completeMission(id){
  if(state.day.closed){
    toast("O dia já foi fechado. Não é possível alterar missões.");
    return;
  }

  const mission=state.missions.find(m=>m.id===id);
  if(!mission||isDone(mission))return;

  mission.doneDates=mission.doneDates||[];
  mission.doneDates.push(DAY());
  const attributeWon=awardAttributePoint(mission.attributeId, mission.title);

  const multiplier={
    easy:1,
    medium:1.5,
    hard:2
  }[mission.difficulty]||1;

  const reward=Math.round((mission.xp||10)*multiplier);
  addXP(reward,mission.title);
  addCoins(Math.max(1,Math.floor(reward/10)),"Microcoins: "+mission.title);

  state.history.unshift({
    id:uid(),date:DAY(),type:"mission",
    text:mission.title,value:reward
  });

  save();
  runtime.renderAll();
  toast(attributeWon ? `🏆 Missão concluída! +${reward} XP · atributo venceu!` : `Missão concluída! +${reward} XP`);
}

function undoMission(id){
  const mission=state.missions.find(m=>m.id===id);
  if(!mission||!isDone(mission))return;
  runtime.confirm("Desmarcar missão?","Isso não retira o XP já recebido. O registro de conclusão de hoje será removido.",()=>{
    mission.doneDates=mission.doneDates.filter(d=>d!==DAY());
    save();runtime.renderAll();toast("Conclusão desmarcada. XP preservado.");
  });
}

function deleteMission(id){
  runtime.confirm("Excluir missão?","A missão será removida da sua lista. O histórico de XP não será apagado.",()=>{
    state.missions=state.missions.filter(m=>m.id!==id);
    save();runtime.renderAll();toast("Missão removida.");
  });
}

/* Função oficial de criação (M3): usada pelo formulário e, depois, pela IA.
   Mesma regra que estava inline no handler. */
function createMission({title,type="daily",difficulty="medium",xp=20,attributeId=""}={}){
  title=String(title||"").trim();
  if(!title)return null;
  const icon={easy:"🌱",medium:"⚡",hard:"🔥"}[difficulty]||"⚡";
  const mission={
    id:uid(),title,type,difficulty,
    xp:clamp(Number(xp)||10,1,500),
    attributeId:String(attributeId||""),
    icon,doneDates:[]
  };
  state.missions.push(mission);
  save();runtime.renderAll();toast("Missão criada.");
  return mission;
}

$("missionForm").addEventListener("submit",e=>{
  e.preventDefault();
  const mission=createMission({
    title:$("missionTitle").value,
    type:$("missionType").value,
    difficulty:$("missionDifficulty").value,
    xp:$("missionXP").value,
    attributeId:$("missionAttribute").value
  });
  if(!mission)return;
  e.target.reset();$("missionXP").value=20;
});

$("missionFilter").addEventListener("change",()=>runtime.renderMissions());
$("disciplineToggle").addEventListener("change",e=>{
  state.disciplined=e.target.checked;
  save();runtime.renderAll();
  toast(state.disciplined?"Modo disciplinado ativado.":"Modo disciplinado desativado.");
});

export { isDone, completeMission, undoMission, deleteMission, createMission };
