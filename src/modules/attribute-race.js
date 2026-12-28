/* RITMO · corrida dos atributos
   Atributos são criados pelo próprio usuário e começam em zero.
   Uma missão vinculada concede 1 ponto ao ser concluída.
*/
import { $, uid, esc } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save, toast } from '../storage/state.js';

const TARGET = 10;

function ensureRace(){
  if(!state.attributeRace || typeof state.attributeRace !== 'object' || Array.isArray(state.attributeRace)){
    state.attributeRace = { attributes: [], wins: [] };
  }
  if(!Array.isArray(state.attributeRace.attributes)) state.attributeRace.attributes = [];
  if(!Array.isArray(state.attributeRace.wins)) state.attributeRace.wins = [];
  return state.attributeRace;
}

function renderAttributeOptions(){
  const select = $('missionAttribute');
  if(!select) return;
  const current = select.value;
  const attrs = ensureRace().attributes;
  select.innerHTML = '<option value="">Nenhum</option>' + attrs.map(a =>
    '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>'
  ).join('');
  if(attrs.some(a=>a.id===current)) select.value=current;
}

function renderAttributeRace(){
  const root = $('attributeRaceList');
  if(!root) return;
  const race = ensureRace();
  renderAttributeOptions();
  if(!race.attributes.length){
    root.innerHTML = '<div class="empty">Nenhum atributo cadastrado. Crie o primeiro para começar sua corrida.</div>';
    return;
  }
  root.innerHTML = race.attributes.map(a => {
    const score = Math.max(0, Math.min(TARGET-1, Number(a.score)||0));
    return '<div class="list-row" style="display:block">'
      + '<div style="display:flex;justify-content:space-between;gap:10px"><strong>' + esc(a.name) + '</strong><b>' + score + '/' + TARGET + '</b></div>'
      + '<div class="progress" style="margin-top:8px"><span style="width:' + (score/TARGET*100) + '%"></span></div>'
      + '<small class="muted">Avanço registrado ao concluir missões vinculadas.</small></div>';
  }).join('');
  const wins = $('attributeRaceWins');
  if(wins) wins.innerHTML = race.wins.length
    ? race.wins.slice(0,5).map(w => '<div class="list-row"><span>' + esc(w.name) + '</span><small class="muted">' + new Date(w.date).toLocaleDateString('pt-BR') + ' · prêmio conquistado</small></div>').join('')
    : '<div class="empty">A primeira conquista ainda está em aberto.</div>';
}

function addAttribute(name, prize){
  name=String(name||'').trim().slice(0,32);
  if(!name){ toast('Digite um nome para o atributo.'); return; }
  const race=ensureRace();
  if(race.attributes.some(a=>a.name.toLocaleLowerCase('pt-BR')===name.toLocaleLowerCase('pt-BR'))){
    toast('Esse atributo já existe.'); return;
  }
  race.attributes.push({id:uid(),name,prize:String(prize||'').trim().slice(0,60),score:0});
  save(); renderAttributeRace(); toast('Atributo criado com 0 pontos.');
}

function awardAttributePoint(attributeId, missionTitle){
  if(!attributeId) return false;
  const race=ensureRace();
  const attribute=race.attributes.find(a=>a.id===attributeId);
  if(!attribute) return false;
  attribute.score=Math.max(0,Number(attribute.score)||0)+1;
  if(attribute.score>=TARGET){
    race.wins.unshift({id:uid(),name:attribute.name,prize:attribute.prize||'Prêmio pessoal',date:new Date().toISOString(),mission:missionTitle});
    attribute.score=0;
    state.history.unshift({id:uid(),date:new Date().toISOString().slice(0,10),type:'attribute',text:'Corrida vencida: '+attribute.name,value:TARGET});
    toast('🏆 ' + attribute.name + ' venceu! ' + (attribute.prize||'Prêmio pessoal') + ' · atributo reiniciado.');
  }
  save();
  renderAttributeRace();
  return true;
}

$('attributeForm')?.addEventListener('submit', e=>{
  e.preventDefault();
  const input=$('attributeName');
  addAttribute(input.value, $('attributePrize')?.value);
  input.value='';
  if($('attributePrize')) $('attributePrize').value='';
});

export { ensureRace, renderAttributeRace, addAttribute, awardAttributePoint };
