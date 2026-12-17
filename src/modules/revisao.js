/* RITMO · personagem, revisão diária e conquistas (movido do monolito) */
import { DAY, $, uid, clamp } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save, toast } from '../storage/state.js';
import { addXP, addCoins, syncDay, levelData } from '../core/progressao.js';
import { isDone } from './missoes.js';

/* =========================================================
   PERSONAGEM
========================================================= */

$("profileForm").addEventListener("submit",e=>{
  e.preventDefault();
  state.profile={
    name:$("profileName").value.trim().slice(0,24)||"Jogador",
    className:$("profileClass").value.trim().slice(0,32)||"Explorador",
    goal:$("profileGoal").value.trim().slice(0,120),
    rule:$("profileRule").value.trim().slice(0,120)
  };
  save();runtime.renderAll();toast("Personagem atualizado.");
});

/* =========================================================
   REVISÃO DIÁRIA
========================================================= */

function dailyMissions(){
  return state.missions.filter(m=>m.type!=="task");
}

function reviewDay(){
  syncDay();

  if(!state.day.started){
    state.day.started=true;
    save();runtime.renderAll();toast("Dia iniciado. Boa jornada.");
    return;
  }

  if(state.day.closed){
    toast("Este dia já foi revisado.");
    return;
  }

  const missions=dailyMissions();
  const pending=missions.filter(m=>!isDone(m));
  const done=missions.length-pending.length;
  const perfect=missions.length>0&&pending.length===0;

  let damage=0;
  if(state.disciplined){
    damage=pending.reduce((sum,m)=>{
      const values={easy:5,medium:10,hard:15};
      return sum+(values[m.difficulty]||5);
    },0);
  }

  const heal=perfect?20:0;
  const oldHP=state.hp;
  state.hp=clamp(state.hp-damage+heal,0,100);

  state.day.closed=true;
  state.day.perfect=perfect;
  state.day.damage=damage;
  state.day.heal=heal;

  if(perfect){
    state.streak++;
    state.bestStreak=Math.max(state.bestStreak,state.streak);
    state.achievements.push("perfect:"+DAY());
  }else{
    state.streak=0;
  }

  const review={
    id:uid(),
    date:DAY(),
    done,
    total:missions.length,
    pending:pending.map(m=>m.id),
    damage,heal,
    hpBefore:oldHP,
    hpAfter:state.hp,
    disciplined:state.disciplined,
    perfect
  };

  state.reviews.push(review);
  state.lastReview=DAY();

  state.history.unshift({
    id:uid(),date:DAY(),type:"review",
    text:perfect?"Dia perfeito":"Revisão diária",
    value:done+"/"+missions.length
  });

  save();runtime.renderAll();

  if(damage>0){
    toast(`Dia fechado. −${damage} HP. XP preservado.`);
  }else if(heal>0){
    toast("Dia perfeito! +20 HP.");
  }else{
    toast("Dia revisado. Vida preservada.");
  }
}

$("reviewButton").addEventListener("click",reviewDay);

function useSecondChance(){
  if(state.secondChanceUsed){
    toast("Segunda chance já utilizada hoje.");
    return;
  }
  if(state.day.closed){
    toast("A revisão do dia já foi fechada.");
    return;
  }
  state.secondChanceUsed=true;
  state.hp=clamp(state.hp+15,0,100);
  save();runtime.renderAll();toast("Segunda chance: +15 HP.");
}

/* =========================================================
   CONQUISTAS
========================================================= */

const achievementList=[
  {id:"first_mission",name:"Primeiro passo",description:"Conclua sua primeira missão.",icon:"🌱",check:()=>state.history.some(h=>h.type==="mission")},
  {id:"first_workout",name:"Corpo em movimento",description:"Registre seu primeiro treino.",icon:"🏋️",check:()=>state.workouts.length>=1},
  {id:"level_5",name:"Em ascensão",description:"Alcance o nível 5.",icon:"🚀",check:()=>levelData().level>=5},
  {id:"ten_missions",name:"Constância",description:"Conclua 10 missões.",icon:"🔥",check:()=>state.history.filter(h=>h.type==="mission").length>=10},
  {id:"five_workouts",name:"Ritmo de treino",description:"Registre 5 treinos.",icon:"⚡",check:()=>state.workouts.length>=5},
  {id:"first_review",name:"Consciência",description:"Feche seu primeiro dia.",icon:"☑",check:()=>state.reviews.length>=1}
];

function checkAchievements(){
  for(const a of achievementList){
    if(a.check()&&!state.achievements.includes(a.id)){
      state.achievements.push(a.id);
      state.history.unshift({
        id:uid(),date:DAY(),type:"achievement",
        text:"Conquista: "+a.name,value:0
      });
    }
  }
}

export { dailyMissions, reviewDay, useSecondChance, achievementList, checkAchievements };
