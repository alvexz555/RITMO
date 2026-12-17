/* RITMO · assistente local por regras (modo básico do Wattson) e
   envio do chat. É o piso garantido: sem modelo instalado, sem
   WebGPU ou com a IA desligada, o Wattson responde por aqui —
   offline e sem download. O registro do envio mora AQUI, fora da
   IA, pra falha da IA nunca deixar o form sem handler. */
import { $ } from '../utils/index.js';
import { state, runtime } from '../core/context.js';
import { save } from '../storage/state.js';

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

export { localAnswer };

/**
 * Registra o envio do chat UMA vez, independente da IA.
 *
 * Causa raiz do bug "enviou, voltou pra tela inicial e não respondeu":
 * o handler morava dentro de initWattsonUI — se a criação/init da IA
 * falhasse (ou num build sem essa fiação), o form ficava sem
 * preventDefault e o submit padrão recarregava a página na home.
 * Agora o main registra isto ANTES de criar o Wattson, com fallback
 * pro modo básico: enviar nunca recarrega, nunca sai da tela e erro
 * vira bolha visível, nunca silêncio.
 *
 * @param {(message:string, opts:{onToken:(t:string)=>void}) =>
 *   Promise<{content:string, mode?:string}>} sendFn
 */
let chatGenerating = false;
export function registerChatForm(sendFn, onDone) {
  const form = $('chatForm');
  if (!form || form.dataset.wired === '1') return false;
  form.dataset.wired = '1';
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (chatGenerating) return;
    const input = $('chatInput');
    const message = input?.value.trim();
    if (!message) return;
    input.value = '';
    const log = $('chatLog');
    const bubble = document.createElement('div');
    bubble.className = 'bubble bot';
    bubble.textContent = '…';
    try {
      state.chat.push({ role: 'user', text: message });
      state.chat = state.chat.slice(-50);
      save(); runtime.renderChat();
    } catch (error) {
      console.error('RITMO: falha ao registrar mensagem do chat:', error);
    }
    log?.appendChild(bubble);
    chatGenerating = true;
    const stopBtn = $('chatStopBtn');
    stopBtn?.classList.remove('hidden');
    let streamed = '';
    try {
      const reply = await sendFn(message, {
        onToken: (token) => {
          streamed += token;
          bubble.textContent = streamed;
          if (log) log.scrollTop = log.scrollHeight;
        },
      });
      const suffix = reply.mode === 'regras'
        ? '\n(modo básico por regras)'
        : reply.mode === 'interrompido' ? '\n(interrompido)' : '';
      const finalText = (reply.content || streamed || 'Sem resposta.') + suffix;
      state.chat.push({ role: 'bot', text: finalText });
      state.chat = state.chat.slice(-50);
      save(); runtime.renderChat();
    } catch (error) {
      console.error('RITMO: Wattson não respondeu:', error);
      bubble.textContent = `Não consegui responder agora (${error.message}). Tenta de novo?`;
      if (log) log.scrollTop = log.scrollHeight;
    } finally {
      chatGenerating = false;
      stopBtn?.classList.add('hidden');
      try { onDone?.(); } catch { /* painel é cosmético aqui */ }
    }
  });
  return true;
}
