/* RITMO · assistente local atual (regex). É o fallback sem IA do plano
   Wattson AI; a camada src/ai/ nasce atrás de flag desligada. */
import { $ } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save } from '../storage/state.js';

/* =========================================================
   WATTSON LOCAL
========================================================= */

function localAnswer(message){
  const m=message.toLowerCase();

  if(/cansad|exaust|sem energia|sono/.test(m))
    return "Reduza o tamanho da missão. Faça a versão mínima e preserve a constância. Um dia difícil não precisa virar uma dívida.";

  if(/dinheiro|finan|microcoin|saldo/.test(m))
    return "Confira sua carteira na seção Finanças. XP representa evolução. Microcoins representam seu saldo dentro do jogo.";

  if(/treino|exerc|academ|along/.test(m))
    return "Abra o GG FIT, escolha uma intensidade adequada e registre o treino quando terminar. O importante é acompanhar o que foi realmente feito.";

  if(/agenda|tempo|organiza|prior/.test(m))
    return "Escolha uma prioridade, coloque um horário na Agenda e deixe o restante como opcional. Uma missão principal já é um começo.";

  if(/projeto|código|codigo|bug|desenvolv/.test(m))
    return "Quebre o projeto em uma entrega pequena e verificável. Primeiro faça funcionar, depois refine. Qual é o menor próximo passo?";

  if(/vida|hp|dano|disciplina/.test(m))
    return "Sua vida é calculada na revisão diária. O modo disciplinado é opcional. XP não é removido por missões pendentes.";

  return "Vamos transformar isso em uma próxima ação concreta. O que precisa estar concluído primeiro?";
}

$("chatForm").addEventListener("submit",e=>{
  e.preventDefault();
  const input=$("chatInput");
  const message=input.value.trim();
  if(!message)return;

  state.chat.push(
    {role:"user",text:message},
    {role:"bot",text:localAnswer(message)}
  );
  state.chat=state.chat.slice(-50);
  input.value="";
  save();runtime.renderChat();
});

export { localAnswer };
