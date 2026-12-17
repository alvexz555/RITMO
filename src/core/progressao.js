/* RITMO · virada do dia, XP, nível e microcoins (movido do monolito) */
import { DAY, clamp, uid, weekStart } from '../utils/index.js';
import { state, runtime } from './context.js';
import { save, toast } from '../storage/state.js';

/* =========================================================
   DATAS E VIRADA DO DIA
========================================================= */

function syncDay(){
  const today=DAY();

  if(state.day.date!==today){
    state.day={
      date:today,
      started:false,
      closed:false,
      perfect:false,
      damage:0,
      heal:0
    };
    state.secondChanceUsed=false;
  }

  const currentWeek=weekStart();
  if(state.boss.week!==currentWeek){
    state.boss={
      week:currentWeek,
      target:5,
      reward:100,
      claimed:false
    };
  }
  save();
}

/* =========================================================
   XP, NÍVEL E RECOMPENSAS
========================================================= */

function levelData(xp=state.xp){
  let level=1;
  let remaining=Math.max(0,xp);
  let needed=100;

  while(remaining>=needed){
    remaining-=needed;
    level++;
    needed=Math.floor(100+(level-1)*35);
  }

  return {level,progress:remaining,needed};
}

function rankName(level){
  if(level>=30)return "Lenda";
  if(level>=20)return "Mestre";
  if(level>=12)return "Veterano";
  if(level>=7)return "Estrategista";
  if(level>=3)return "Aventureiro";
  return "Novato";
}

function addXP(amount,reason="Missão concluída"){
  const before=levelData().level;
  state.xp+=Math.max(0,Math.floor(amount));
  const after=levelData().level;

  state.history.unshift({
    id:uid(),date:DAY(),type:"xp",
    text:reason,value:amount
  });

  if(after>before){
    state.hp=clamp(state.hp+10,0,100);
    toast(`Nível ${after}! +10 HP de bônus.`);
  }
  runtime.checkAchievements && runtime.checkAchievements();
  save();
}

function addCoins(amount,reason){
  const value=Math.floor(Number(amount));
  if(!Number.isFinite(value)||value<=0)return false;
  state.coins+=value;
  state.transactions.push({
    id:uid(),type:"in",title:reason||"Recompensa",
    value,date:DAY(),system:true
  });
  save();
  return true;
}

export { syncDay, levelData, rankName, addXP, addCoins };
