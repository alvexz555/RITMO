/* RITMO · GG FIT: biblioteca de treinos, registro e chefe semanal (movido do monolito) */
import { DAY, $, uid, esc, weekStart, clamp } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save, toast } from '../storage/state.js';
import { addXP, addCoins } from '../core/progressao.js';
import { isDone } from './missoes.js';

/* =========================================================
   TREINOS GG FIT
========================================================= */

const workoutNames={
  full:"Corpo inteiro",
  upper:"Membros superiores",
  lower:"Membros inferiores",
  core:"Abdômen e core",
  cardio:"Cardio",
  mobility:"Mobilidade"
};

/* =========================================================
   GG FIT · BIBLIOTECA DE TREINOS REAIS (em casa)
   Cada treino: categoria, nível, duração, equipamento,
   exercícios com séries x repetições/tempo, descanso e
   instrução curta de execução. Concluir usa registerWorkout
   (mesmo fluxo de XP, microcoins, missão, boss e histórico).
========================================================= */

const fitCategories=[
  {id:"all",name:"Todos"},
  {id:"full",name:"Corpo inteiro"},
  {id:"upper",name:"Superiores"},
  {id:"lower",name:"Inferiores"},
  {id:"core",name:"Core"},
  {id:"cardio",name:"Cardio"},
  {id:"mobility",name:"Mobilidade"}
];

const fitLibrary=[
  {id:"full-start",cat:"full",icon:"🌱",name:"Primeiro passo — corpo inteiro",level:"iniciante",minutes:20,intensity:"light",equipment:"Peso corporal",rest:"60s entre séries",
   desc:"Circuito leve pra criar o hábito: movimentos básicos, sem impacto.",
   exercises:[
     {name:"Agachamento na cadeira",dose:"3 séries × 10 repetições",how:"Sente e levante da cadeira sem usar as mãos; joelhos alinhados com os pés."},
     {name:"Flexão na parede",dose:"3 séries × 12 repetições",how:"Mãos na parede na altura do peito, corpo reto; dobre os cotovelos e empurre."},
     {name:"Ponte de glúteo",dose:"3 séries × 12 repetições",how:"Deitado, pés no chão; eleve o quadril apertando os glúteos por 1s no topo."},
     {name:"Marcha no lugar",dose:"2 séries × 1 minuto",how:"Eleve os joelhos alternados em ritmo confortável, balançando os braços."},
     {name:"Prancha nos joelhos",dose:"3 séries × 20 segundos",how:"Antebraços no chão, joelhos apoiados, barriga firme e costas retas."}
   ]},
  {id:"full-base",cat:"full",icon:"🔥",name:"Base forte — corpo inteiro",level:"intermediario",minutes:30,intensity:"normal",equipment:"Peso corporal + mochila com livros",rest:"45–60s entre séries",
   desc:"Força geral com progressão: empurrar, puxar, pernas e core no mesmo treino.",
   exercises:[
     {name:"Agachamento livre",dose:"4 séries × 15 repetições",how:"Pés na largura dos ombros, desça até as coxas ficarem paralelas ao chão."},
     {name:"Flexão de braço",dose:"4 séries × 10–12 repetições",how:"Corpo reto da cabeça aos pés; peito desce até perto do chão."},
     {name:"Remada com mochila",dose:"4 séries × 12 repetições",how:"Tronco inclinado, puxe a mochila até a barriga apertando as costas."},
     {name:"Afundo alternado",dose:"3 séries × 10 por perna",how:"Passo à frente, desça até o joelho de trás quase tocar o chão."},
     {name:"Prancha",dose:"3 séries × 40 segundos",how:"Antebraços e pontas dos pés no chão, corpo em linha reta."}
   ]},
  {id:"full-beast",cat:"full",icon:"🦁",name:"Modo fera — corpo inteiro avançado",level:"avancado",minutes:35,intensity:"strong",equipment:"Peso corporal",rest:"40s entre séries",
   desc:"Circuito intenso com explosão e força. Só pra quem já domina a base.",
   exercises:[
     {name:"Agachamento com salto",dose:"4 séries × 12 repetições",how:"Agache e salte estendendo o corpo; aterrisse suave, já agachando de novo."},
     {name:"Flexão diamante",dose:"4 séries × 12 repetições",how:"Mãos juntas sob o peito formando um diamante; cotovelos perto do corpo."},
     {name:"Afundo búlgaro",dose:"3 séries × 10 por perna",how:"Pé de trás apoiado no sofá/cadeira; desça reto, tronco firme."},
     {name:"Mountain climber",dose:"3 séries × 40 segundos",how:"Posição de prancha alta, joelhos alternados rápido em direção ao peito."},
     {name:"Burpee sem salto",dose:"3 séries × 10 repetições",how:"Desça, prancha, volte e levante; ritmo constante, sem prender a respiração."}
   ]},
  {id:"upper-push",cat:"upper",icon:"💪",name:"Empurrar — peito, ombro e tríceps",level:"iniciante",minutes:20,intensity:"normal",equipment:"Peso corporal + cadeira firme",rest:"60s entre séries",
   desc:"Progressão de flexões e mergulho na cadeira, do fácil ao desafiador.",
   exercises:[
     {name:"Flexão inclinada (mãos na cadeira)",dose:"3 séries × 12 repetições",how:"Mãos na cadeira, corpo reto; desça controlando até o peito aproximar."},
     {name:"Flexão de joelhos",dose:"3 séries × 10 repetições",how:"Joelhos no chão, quadril alinhado; empurre o chão pra longe."},
     {name:"Mergulho na cadeira",dose:"3 séries × 10 repetições",how:"Mãos na borda da cadeira atrás de você; desça dobrando os cotovelos."},
     {name:"Elevação lateral com garrafas",dose:"3 séries × 12 repetições",how:"Garrafas de água nas mãos; eleve os braços até a altura dos ombros."}
   ]},
  {id:"upper-pull",cat:"upper",icon:"🎒",name:"Puxar e braços — costas e bíceps",level:"intermediario",minutes:25,intensity:"normal",equipment:"Mochila com livros ou garrafas",rest:"60s entre séries",
   desc:"Costas e bíceps em casa usando peso improvisado, com técnica.",
   exercises:[
     {name:"Remada curvada com mochila",dose:"4 séries × 12 repetições",how:"Costas retas, tronco a 45°; puxe a mochila até o umbigo."},
     {name:"Remada unilateral apoiada",dose:"3 séries × 12 por lado",how:"Uma mão na cadeira, outra puxa a garrafa/mochila junto ao corpo."},
     {name:"Rosca bíceps com garrafas",dose:"3 séries × 14 repetições",how:"Cotovelos colados no corpo; suba e desça devagar, sem balançar."},
     {name:"Superman",dose:"3 séries × 12 repetições",how:"Deitado de bruços, eleve braços e pernas ao mesmo tempo por 2s."}
   ]},
  {id:"lower-base",cat:"lower",icon:"🦵",name:"Pernas firmes — base",level:"iniciante",minutes:20,intensity:"normal",equipment:"Peso corporal + parede/cadeira de apoio",rest:"60s entre séries",
   desc:"Agachamento, glúteo e panturrilha sem impacto e sem equipamento.",
   exercises:[
     {name:"Agachamento livre",dose:"3 séries × 12 repetições",how:"Desça empurrando o quadril pra trás, peso nos calcanhares."},
     {name:"Ponte de glúteo",dose:"3 séries × 15 repetições",how:"Eleve o quadril e segure 2s apertando os glúteos."},
     {name:"Elevação de panturrilha",dose:"3 séries × 15 repetições",how:"Suba nas pontas dos pés devagar e desça controlando."},
     {name:"Agachamento isométrico na parede",dose:"3 séries × 30 segundos",how:"Costas na parede, joelhos a 90°, como sentado numa cadeira invisível."}
   ]},
  {id:"lower-power",cat:"lower",icon:"⚡",name:"Pernas de aço — força e potência",level:"avancado",minutes:30,intensity:"strong",equipment:"Peso corporal + mochila (opcional)",rest:"60–90s entre séries",
   desc:"Unilateral, explosão e posterior: o treino de pernas mais puxado da casa.",
   exercises:[
     {name:"Afundo búlgaro",dose:"4 séries × 10 por perna",how:"Pé de trás no sofá; desça até a coxa da frente ficar paralela."},
     {name:"Agachamento com salto",dose:"4 séries × 12 repetições",how:"Exploda pra cima e aterrisse macio, absorvendo com as pernas."},
     {name:"Stiff unilateral",dose:"3 séries × 10 por perna",how:"Equilibre numa perna, incline o tronco com costas retas até sentir o posterior."},
     {name:"Ponte de glúteo unilateral",dose:"3 séries × 12 por perna",how:"Uma perna estendida; eleve o quadril sem girar o tronco."},
     {name:"Panturrilha unilateral",dose:"3 séries × 15 por perna",how:"Numa perna só, suba o mais alto que conseguir, devagar."}
   ]},
  {id:"core-base",cat:"core",icon:"🧱",name:"Core blindado — base",level:"iniciante",minutes:15,intensity:"light",equipment:"Peso corporal (tapete ou toalha)",rest:"45s entre séries",
   desc:"Abdômen e lombar protegidos: estabilidade antes de estética.",
   exercises:[
     {name:"Prancha",dose:"3 séries × 30 segundos",how:"Corpo reto, barriga firme; não deixe o quadril cair nem subir demais."},
     {name:"Dead bug",dose:"3 séries × 10 repetições",how:"Deitado, braço e perna opostos descem devagar sem arquear as costas."},
     {name:"Ponte de glúteo",dose:"3 séries × 12 repetições",how:"Quadril sobe apertando glúteo e abdômen juntos."},
     {name:"Bird dog",dose:"3 séries × 10 repetições",how:"De quatro apoios, estenda braço e perna opostos mantendo o tronco parado."}
   ]},
  {id:"core-fire",cat:"core",icon:"🔥",name:"Abdômen em chamas",level:"intermediario",minutes:18,intensity:"normal",equipment:"Peso corporal",rest:"40s entre séries",
   desc:"Circuito de core com rotação e controle, sem forçar o pescoço.",
   exercises:[
     {name:"Abdominal crunch",dose:"3 séries × 15 repetições",how:"Eleve só os ombros do chão, expirando; mãos leves atrás da cabeça."},
     {name:"Russian twist",dose:"3 séries × 20 toques",how:"Sentado, tronco inclinado; gire tocando as mãos no chão dos dois lados."},
     {name:"Elevação de pernas",dose:"3 séries × 12 repetições",how:"Pernas sobem juntas e descem sem tocar o chão, lombar colada no solo."},
     {name:"Prancha lateral",dose:"3 séries × 30s por lado",how:"Antebraço no chão, corpo alinhado; quadril alto o tempo todo."},
     {name:"Mountain climber lento",dose:"2 séries × 40 segundos",how:"Joelhos ao peito alternados com controle, quadril estável."}
   ]},
  {id:"cardio-light",cat:"cardio",icon:"🚶",name:"Cardio sem impacto",level:"iniciante",minutes:20,intensity:"light",equipment:"Peso corporal",rest:"30s entre blocos",
   desc:"Coração trabalhando sem pular: ideal pra apartamento e articulações.",
   exercises:[
     {name:"Marcha rápida no lugar",dose:"3 blocos × 2 minutos",how:"Ritmo firme, joelhos na altura do quadril se conseguir."},
     {name:"Step touch lateral",dose:"3 blocos × 1 minuto",how:"Passo pro lado e junte os pés, alternando; braços acompanham."},
     {name:"Agachamento com alcance",dose:"3 séries × 12 repetições",how:"Agache tocando o chão e levante estendendo os braços pra cima."},
     {name:"Polichinelo sem salto",dose:"3 blocos × 45 segundos",how:"Um pé de cada vez pro lado enquanto os braços sobem e descem."}
   ]},
  {id:"cardio-hiit",cat:"cardio",icon:"💨",name:"HIIT em casa — queima total",level:"avancado",minutes:18,intensity:"strong",equipment:"Peso corporal",rest:"30s entre exercícios, 1min entre voltas",
   desc:"Intervalado intenso: 40s forte, 20s respirando, 3 voltas no circuito.",
   exercises:[
     {name:"Polichinelo",dose:"3 voltas × 40 segundos",how:"Ritmo máximo com técnica: braços e pernas abrem juntos."},
     {name:"Mountain climber",dose:"3 voltas × 40 segundos",how:"Prancha alta, joelhos rápidos sem levantar o quadril."},
     {name:"Agachamento com salto",dose:"3 voltas × 40 segundos",how:"Salte e aterrisse agachando; se cansar, troque por agachamento rápido."},
     {name:"Corrida no lugar (joelhos altos)",dose:"3 voltas × 40 segundos",how:"Joelhos sobem rápido, tronco levemente inclinado pra frente."},
     {name:"Burpee",dose:"3 voltas × 8 repetições",how:"Chão, prancha, volta e salta; adapte sem salto se precisar."}
   ]},
  {id:"mobility-morning",cat:"mobility",icon:"🌅",name:"Mobilidade da manhã",level:"iniciante",minutes:12,intensity:"light",equipment:"Peso corporal",rest:"Sem descanso — fluxo contínuo",
   desc:"Acorda o corpo inteiro em 12 minutos, sem pressa e sem dor.",
   exercises:[
     {name:"Gato-vaca",dose:"2 séries × 10 repetições",how:"De quatro apoios, alterne arredondar e arquear as costas devagar."},
     {name:"Rotação torácica",dose:"2 séries × 8 por lado",how:"De quatro apoios, mão atrás da cabeça, gire o tronco abrindo o cotovelo."},
     {name:"Alongamento de posterior em pé",dose:"2 séries × 30s por perna",how:"Calcanhar à frente, incline o tronco reto até sentir a parte de trás da coxa."},
     {name:"Abertura de quadril 90/90",dose:"2 séries × 8 trocas",how:"Sentado, pernas dobradas a 90°; troque de lado girando os joelhos juntos."},
     {name:"Respiração profunda",dose:"1 minuto",how:"Inspire em 4s pelo nariz, expire em 6s pela boca, ombros soltos."}
   ]},
  {id:"mobility-hips",cat:"mobility",icon:"🧘",name:"Quadril e coluna livres",level:"intermediario",minutes:15,intensity:"light",equipment:"Peso corporal + almofada",rest:"Sem descanso — fluxo contínuo",
   desc:"Pra quem fica sentado o dia todo: quadril, lombar e ombros destravados.",
   exercises:[
     {name:"Pombo (pigeon) adaptado",dose:"2 séries × 45s por lado",how:"Perna da frente dobrada, de trás estendida; desça só até alongar sem dor."},
     {name:"Alongamento do flexor do quadril",dose:"2 séries × 40s por lado",how:"Afundo ajoelhado, empurre o quadril pra frente apertando o glúteo."},
     {name:"Cobra suave",dose:"2 séries × 30 segundos",how:"De bruços, empurre o tronco com os braços mantendo o quadril no chão."},
     {name:"Círculos de ombro e pescoço",dose:"2 séries × 10 por direção",how:"Movimentos lentos e amplos, sem forçar o pescoço."},
     {name:"Torção deitado",dose:"2 séries × 40s por lado",how:"Joelhos dobrados caem pra um lado, braços abertos, respire fundo."}
   ]},
  {id:"upper-arms",cat:"upper",icon:"🏋️",name:"Braços definidos em casa",level:"intermediario",minutes:22,intensity:"normal",equipment:"Garrafas de água ou mochila",rest:"45s entre séries",
   desc:"Bíceps, tríceps e ombros com peso improvisado e descanso curto.",
   exercises:[
     {name:"Rosca direta com garrafas",dose:"3 séries × 14 repetições",how:"Suba girando as palmas pra cima; desça em 3 segundos."},
     {name:"Tríceps francês com garrafa",dose:"3 séries × 12 repetições",how:"Garrafa atrás da cabeça com as duas mãos; estenda os cotovelos."},
     {name:"Desenvolvimento de ombros",dose:"3 séries × 12 repetições",how:"Garrafas na altura das orelhas; empurre pra cima sem arquear as costas."},
     {name:"Mergulho na cadeira",dose:"3 séries × 12 repetições",how:"Desça até os cotovelos a 90° e empurre de volta."},
     {name:"Rosca martelo",dose:"2 séries × 14 repetições",how:"Palmas viradas uma pra outra o tempo todo, sem balançar o tronco."}
   ]}
];

let fitFilter="all";
let fitOpenId=null;

function fitLevelLabel(level){
  return {iniciante:"Iniciante",intermediario:"Intermediário",avancado:"Avançado"}[level]||level;
}

function renderFitLibrary(){
  $("fitFilters").innerHTML=fitCategories.map(c=>
    `<button type="button" class="${fitFilter===c.id?"active":""}" onclick="setFitFilter('${c.id}')">${esc(c.name)}</button>`
  ).join("");
  const list=fitLibrary.filter(t=>fitFilter==="all"||t.cat===fitFilter);
  $("fitCount").textContent=list.length+" TREINOS";
  $("fitLibrary").innerHTML=list.map(t=>`
    <button type="button" class="card fit-card" onclick="openFitWorkout('${t.id}')">
      <span class="fit-icon">${t.icon}</span>
      <strong>${esc(t.name)}</strong>
      <p>${esc(t.desc)}</p>
      <span class="fit-meta">
        <span class="chip fit-level-${t.level}">${fitLevelLabel(t.level)}</span>
        <span class="chip">⏱ ${t.minutes} min</span>
        <span class="chip">${esc(workoutNames[t.cat]||t.cat)}</span>
        <span class="chip">${t.exercises.length} exercícios</span>
      </span>
    </button>`).join("");
}

function setFitFilter(id){
  fitFilter=id;
  runtime.renderFitLibrary();
}

function openFitWorkout(id){
  const t=fitLibrary.find(x=>x.id===id);
  if(!t)return;
  fitOpenId=id;
  const box=$("fitDetail");
  box.classList.remove("hidden");
  box.innerHTML=`
    <div class="fit-detail-head">
      <div>
        <span class="eyebrow">${esc(workoutNames[t.cat]||t.cat).toUpperCase()} · ${fitLevelLabel(t.level).toUpperCase()}</span>
        <h3 style="margin:6px 0 4px">${t.icon} ${esc(t.name)}</h3>
        <p class="small muted" style="margin:0">${esc(t.desc)}</p>
      </div>
      <button type="button" class="btn btn-ghost btn-small" onclick="closeFitWorkout()">✕ Fechar</button>
    </div>
    <div class="fit-meta" style="margin:14px 0">
      <span class="chip">⏱ ~${t.minutes} min</span>
      <span class="chip">🎒 ${esc(t.equipment)}</span>
      <span class="chip">😮‍💨 Descanso: ${esc(t.rest)}</span>
      <span class="chip">⭐ +${{light:15,normal:25,strong:35}[t.intensity]} XP ao concluir</span>
    </div>
    <div>
      ${t.exercises.map((e,i)=>`
        <div class="fit-exercise">
          <div class="fit-exercise-num">${i+1}</div>
          <div class="fit-exercise-info">
            <strong>${esc(e.name)}</strong>
            <div class="fit-dose">${esc(e.dose)}</div>
            <p>${esc(e.how)}</p>
          </div>
        </div>`).join("")}
    </div>
    <button type="button" class="btn btn-primary btn-block" style="margin-top:16px" onclick="completeFitWorkout('${t.id}')">✅ Concluir treino</button>
    <p class="small muted" style="margin:10px 0 0;text-align:center">Conclua só depois de fazer o treino — o registro conta pra meta semanal, missão do dia e chefe.</p>`;
  box.scrollIntoView({behavior:"smooth",block:"start"});
}

function closeFitWorkout(){
  fitOpenId=null;
  $("fitDetail").classList.add("hidden");
  $("fitDetail").innerHTML="";
}

function completeFitWorkout(id){
  const t=fitLibrary.find(x=>x.id===id);
  if(!t)return;
  registerWorkout({type:t.cat,intensity:t.intensity,minutes:t.minutes,name:t.name});
  closeFitWorkout();
}

function workoutsThisWeek(){
  const start=weekStart();
  return state.workouts.filter(w=>w.date>=start&&w.date<=DAY());
}

function registerWorkout(data){
  const xpByIntensity={light:15,normal:25,strong:35};
  const xp=xpByIntensity[data.intensity]||25;
  const workout={
    id:uid(),
    date:DAY(),
    type:data.type,
    name:data.name||workoutNames[data.type],
    intensity:data.intensity,
    minutes:data.minutes,
    xp
  };
  state.workouts.push(workout);
  addXP(xp,"Treino: "+workout.name);
  addCoins(Math.max(2,Math.floor(xp/5)),"Recompensa por treino");

  if(!state.missions.some(m=>m.id==="system-workout")){
    state.missions.push({
      id:"system-workout",
      title:"Concluir um treino",
      type:"daily",
      difficulty:"medium",
      xp:20,
      icon:"🏋️",
      doneDates:[]
    });
  }

  const mission=state.missions.find(m=>m.id==="system-workout");
  if(mission&&!isDone(mission)){
    mission.doneDates.push(DAY());
  }

  state.history.unshift({
    id:uid(),date:DAY(),type:"workout",
    text:workout.name,value:data.minutes
  });

  checkBoss();
  save();runtime.renderAll();
  toast(`Treino registrado! +${xp} XP`);
}

$("workoutForm").addEventListener("submit",e=>{
  e.preventDefault();
  const minutes=clamp(Number($("workoutMinutes").value)||1,1,240);
  registerWorkout({
    type:$("workoutType").value,
    intensity:$("workoutIntensity").value,
    minutes
  });
  e.target.reset();
  $("workoutMinutes").value=20;
});

/* =========================================================
   CHEFE SEMANAL
========================================================= */

function checkBoss(){
  const count=workoutsThisWeek().length;
  if(count>=state.boss.target&&!state.boss.claimed){
    state.boss.claimed=true;
    addCoins(state.boss.reward,"Chefe semanal derrotado");
    state.history.unshift({
      id:uid(),date:DAY(),type:"boss",
      text:"Chefe semanal derrotado",value:state.boss.reward
    });
    toast("Chefe semanal derrotado! Recompensa recebida.");
  }
}

export { workoutNames, fitCategories, fitLibrary, renderFitLibrary, setFitFilter,
  openFitWorkout, closeFitWorkout, completeFitWorkout, workoutsThisWeek,
  registerWorkout, checkBoss };
