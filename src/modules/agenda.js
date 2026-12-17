/* RITMO · agenda (movido do monolito; criação virou createEvent oficial) */
import { DAY, $, uid } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save, toast } from '../storage/state.js';

/* =========================================================
   AGENDA
========================================================= */

$("eventDate").value=DAY();

/* Função oficial de criação (M3): formulário e, depois, IA. Mesma regra. */
function createEvent({title,date,time="",note=""}={}){
  title=String(title||"").trim();
  if(!title||!date)return null;
  const event={id:uid(),title,date,time,note:String(note||"").trim()};
  state.events.push(event);
  save();runtime.renderAgenda();toast("Evento adicionado.");
  return event;
}

$("eventForm").addEventListener("submit",e=>{
  e.preventDefault();
  const event=createEvent({
    title:$("eventTitle").value,
    date:$("eventDate").value,
    time:$("eventTime").value,
    note:$("eventNote").value
  });
  if(!event)return;
  e.target.reset();$("eventDate").value=DAY();
});

function deleteEvent(id){
  state.events=state.events.filter(e=>e.id!==id);
  save();runtime.renderAgenda();toast("Evento removido.");
}

export { createEvent, deleteEvent };
