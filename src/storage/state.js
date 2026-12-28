/* RITMO · estado inicial, carga local, save e toast (movido do monolito) */
import { $, uid, weekStart, DAY } from '../utils/index.js';
import { state, setState, runtime } from '../core/context.js';
import { STORAGE_KEY, LOCAL_UPDATED_KEY } from '../services/supabase.js';

function initialState(){
  return {
    version:1,
    createdAt:Date.now(),
    profile:{
      name:"Jogador",
      className:"Explorador",
      goal:"",
      rule:"Um passo de cada vez."
    },
    xp:0,
    coins:0,
    hp:100,
    disciplined:false,
    streak:0,
    bestStreak:0,
    lastActive:null,
    lastReview:null,
    day:{
      date:DAY(),
      started:false,
      closed:false,
      perfect:false,
      damage:0,
      heal:0
    },
    missions:[
      {id:uid(),title:"Beber água",type:"habit",difficulty:"easy",xp:10,icon:"💧",doneDates:[]},
      {id:uid(),title:"Movimentar o corpo",type:"daily",difficulty:"medium",xp:20,icon:"⚡",doneDates:[]},
      {id:uid(),title:"Organizar o dia",type:"daily",difficulty:"easy",xp:10,icon:"🧭",doneDates:[]}
    ],
    workouts:[],
    events:[],
    transactions:[],
    rewards:[
      {id:"rest",name:"Tempo livre especial",price:100,icon:"☕"},
      {id:"movie",name:"Noite de filme",price:150,icon:"🎬"},
      {id:"hobby",name:"Sessão de hobby",price:200,icon:"🎮"}
    ],
    purchases:[],
    reviews:[],
    history:[],
    chat:[],
    achievements:[],\n    attributeRace:{attributes:[],wins:[]},
    boss:{
      week:weekStart(),
      target:5,
      reward:100,
      claimed:false
    },
    secondChanceUsed:false
  };
}

function loadState(){
  try{
    const raw=localStorage.getItem(STORAGE_KEY);
    if(!raw)return initialState();
    const saved=JSON.parse(raw);
    const base=initialState();
    return {
      ...base,...saved,
      profile:{...base.profile,...saved.profile},
      day:{...base.day,...saved.day},
      boss:{...base.boss,...saved.boss},
      missions:Array.isArray(saved.missions)?saved.missions:base.missions,
      workouts:Array.isArray(saved.workouts)?saved.workouts:[],
      events:Array.isArray(saved.events)?saved.events:[],
      transactions:Array.isArray(saved.transactions)?saved.transactions:[],
      rewards:Array.isArray(saved.rewards)?saved.rewards:base.rewards,
      purchases:Array.isArray(saved.purchases)?saved.purchases:[],
      reviews:Array.isArray(saved.reviews)?saved.reviews:[],
      history:Array.isArray(saved.history)?saved.history:[],
      chat:Array.isArray(saved.chat)?saved.chat:[],
      achievements:Array.isArray(saved.achievements)?saved.achievements:[],\n      attributeRace:saved.attributeRace && typeof saved.attributeRace==="object" ? saved.attributeRace : {attributes:[],wins:[]}
    };
  }catch(error){
    console.error("Falha ao carregar dados:",error);
    return initialState();
  }
}

setState(loadState());


function save(){
  try{
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    localStorage.setItem(LOCAL_UPDATED_KEY,new Date().toISOString());
  }catch(error){
    console.error(error);
    toast("Não foi possível salvar. Verifique o espaço do navegador.");
  }
  // Fase 1 · Supabase: espelha o estado na nuvem (com atraso) quando há sessão.
  runtime.queueCloudSave && runtime.queueCloudSave();
}

function toast(message){
  const el=$("toast");
  el.textContent=message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer=setTimeout(()=>el.classList.remove("show"),2600);
}

export { initialState, loadState, save, toast };
