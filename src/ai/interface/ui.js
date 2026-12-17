/**
 * src/ai/interface/ui.js — Painel do Wattson AI na tela do companheiro.
 *
 * Mostra mecanismo/modelo ativos (ou modo básico por regras, sem
 * fingir IA), compatibilidade do aparelho, modelos compatíveis com
 * tamanho de download, autorização/cancelamento, progresso, seleção
 * automática/manual, armazenamento ocupado, substituição, memória
 * local (ver/apagar) e benchmark do modelo instalado.
 *
 * AI_ENABLED=false: painel nasce em modo básico e NADA baixa. O botão
 * "ativar para teste neste aparelho" é opt-in explícito do usuário
 * (localStorage), nunca ativação silenciosa de produção.
 */
import { $, esc } from '../../utils/index.js';
import { state, runtime } from '../../core/context.js';
import { save } from '../../storage/state.js';
import { runBenchmark } from '../benchmark/index.js';
import { getModel } from '../router/model_registry.js';

import { OPTIN_KEY } from './optin.js';

function fmtMB(mb) {
  if (mb == null) return '—';
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function initWattsonUI(wattson) {
  const panel = $('wattsonAiPanel');
  if (!panel) return;
  let downloadAbort = null;
  let generating = false;

  function confirmAsync(title, text) {
    return new Promise((resolve) => {
      runtime.confirm(title, text, () => resolve(true));
      // runtime.confirm só chama no confirmar; cancelar resolve false
      // pelo botão de fechar/cancelar do modal.
      const modal = $('confirmModal');
      const cancel = modal?.querySelector('.form-row .btn:not(.btn-primary)');
      const close = modal?.querySelector('.modal-head .btn');
      const onCancel = () => resolve(false);
      cancel?.addEventListener('click', onCancel, { once: true });
      close?.addEventListener('click', onCancel, { once: true });
    });
  }
  wattson.confirm = ({ tool, arguments: args, description }) => confirmAsync(
    'Wattson quer agir no RITMO',
    `${description ?? tool}\n${JSON.stringify(args ?? {})}`,
  );

  async function render() {
    const status = wattson.status();
    const hw = status.hardware ?? {};
    const compatible = wattson.compatibleModels();
    const recommended = wattson.recommend().recommendedModel;
    const mem = await wattson.memoryInfo();

    const modeLabel = !status.enabled
      ? 'Modo básico por regras · IA de modelo desligada (aguardando aprovação)'
      : status.basicMode
        ? 'Modo básico por regras · nenhum modelo instalado'
        : `${status.engine === 'ollama' ? 'Ollama local' : 'WebLLM/WebGPU'} · ${status.model?.name ?? ''}`;
    const subtitle = $('wattsonModeLabel');
    if (subtitle) subtitle.textContent = modeLabel;

    panel.innerHTML = `
      <div class="card-head"><h3>Wattson AI</h3><span class="chip">${status.basicMode ? 'MODO BÁSICO' : 'MODELO LOCAL'}</span></div>
      <p class="small muted">${esc(modeLabel)}</p>
      <div class="list-row"><span class="muted small">Aparelho</span><b>${hw.isMobile ? 'Celular' : 'Desktop'}${hw.platform ? ` · ${esc(hw.platform)}` : ''}</b></div>
      <div class="list-row"><span class="muted small">WebGPU</span><b>${hw.webgpu ? 'disponível' : 'não detectado'}</b></div>
      <div class="list-row"><span class="muted small">RAM aprox.</span><b>${hw.deviceMemoryGB ? `${hw.deviceMemoryGB} GB` : 'não informada pelo navegador'}</b></div>
      <div class="list-row"><span class="muted small">Armazenamento livre</span><b>${fmtMB(hw.storageAvailableMB)}</b></div>
      <div class="list-row"><span class="muted small">Ollama</span><b>${hw.ollamaAvailable == null ? 'não verificado' : hw.ollamaAvailable ? 'acessível (opcional)' : 'não acessível (não é requisito)'}</b></div>
      <div class="list-row"><span class="muted small">Modelo instalado</span><b>${status.installed ? `${esc(getModel(status.installed.modelId)?.name ?? status.installed.modelId)} · ${fmtMB(status.occupiedMB)}` : 'nenhum'}</b></div>
      <div class="list-row"><span class="muted small">Memória da conversa</span><b>${mem.available ? `${mem.historyCount} mensagens · ~${fmtMB(mem.approxBytes / 1048576)} (só neste aparelho)` : 'indisponível neste navegador'}</b></div>
      ${!status.enabled ? `
        <p class="small muted">A IA de modelo está desligada por padrão. Para testar neste aparelho, ative explicitamente — nada é baixado sem sua autorização.</p>
        <button class="btn btn-primary btn-block" id="aiOptInBtn">Ativar Wattson AI para teste neste aparelho</button>
      ` : `
        <label class="small muted">Seleção de modelo
          <select id="aiSelectionMode" class="input">
            <option value="auto" ${status.selectionMode === 'auto' ? 'selected' : ''}>Automática (recomendado: ${esc(recommended?.name ?? '—')})</option>
            <option value="manual" ${status.selectionMode === 'manual' ? 'selected' : ''}>Manual</option>
          </select>
        </label>
        <div id="aiModelList">
          ${compatible.length ? compatible.map((m) => `
            <div class="list-row">
              <span>${esc(m.name)} <span class="muted small">· ${m.engine === 'ollama' ? 'Ollama' : 'WebLLM'} · download ${fmtMB(m.downloadMB)}${m.id === recommended?.id ? ' · recomendado' : ''}${m.tagUnvalidated ? ' · tag a validar' : ''}</span></span>
              ${status.installed?.modelId === m.id
                ? '<span class="chip">INSTALADO</span>'
                : `<button class="btn btn-small" data-ai-install="${m.id}">${status.installed ? 'Substituir' : 'Baixar'}</button>`}
            </div>`).join('')
          : '<p class="small muted">Nenhum modelo compatível com este aparelho — o Wattson segue no modo básico por regras.</p>'}
        </div>
        <div id="aiDownloadBox" class="hidden">
          <p class="small" id="aiDownloadText">Baixando…</p>
          <div class="progress"><span id="aiDownloadBar" style="width:0%"></span></div>
          <button class="btn btn-ghost btn-block" id="aiDownloadCancel">Cancelar download</button>
        </div>
        <div class="form-row" style="margin-top:10px">
          ${status.installed ? '<button class="btn" id="aiBenchmarkBtn">Benchmark do modelo</button><button class="btn btn-danger" id="aiRemoveBtn">Remover modelo</button>' : ''}
          <button class="btn btn-ghost" id="aiClearMemoryBtn">Apagar memória da conversa</button>
        </div>
        <pre class="small muted" id="aiBenchmarkOut" style="white-space:pre-wrap"></pre>
      `}
    `;

    $('aiOptInBtn')?.addEventListener('click', () => {
      localStorage.setItem(OPTIN_KEY, '1');
      location.reload();
    });
    $('aiSelectionMode')?.addEventListener('change', async (e) => {
      await wattson.setSelectionMode(e.target.value, status.manualModelId);
      render();
    });
    panel.querySelectorAll('[data-ai-install]').forEach((btn) => {
      btn.addEventListener('click', () => installFlow(btn.dataset.aiInstall));
    });
    $('aiDownloadCancel')?.addEventListener('click', () => downloadAbort?.abort());
    $('aiRemoveBtn')?.addEventListener('click', async () => {
      const ok = await confirmAsync('Remover modelo?',
        'O modelo sai deste aparelho e o Wattson volta ao modo básico. A conversa não é apagada.');
      if (!ok) return;
      await wattson.removeModel({ authorized: true });
      render();
    });
    $('aiClearMemoryBtn')?.addEventListener('click', async () => {
      const ok = await confirmAsync('Apagar memória do Wattson?',
        'Apaga só o histórico local da conversa com a IA. Seu progresso, missões e microcoins não são tocados.');
      if (!ok) return;
      await wattson.clearMemory();
      state.chat = [];
      save(); runtime.renderChat();
      render();
    });
    $('aiBenchmarkBtn')?.addEventListener('click', benchmarkFlow);
  }

  wattson.onProgress = (p) => {
    const box = $('aiDownloadBox');
    if (!box) return;
    box.classList.remove('hidden');
    const pct = Math.round((p.progress ?? 0) * 100);
    const bar = $('aiDownloadBar');
    if (bar) bar.style.width = `${pct}%`;
    const text = $('aiDownloadText');
    if (text) text.textContent = p.text ?? `Baixando modelo… ${pct}%`;
  };

  async function installFlow(modelId) {
    const model = getModel(modelId);
    const status = wattson.status();
    const replacing = status.installed && status.installed.modelId !== modelId;
    const ok = await confirmAsync(
      replacing ? 'Substituir modelo?' : 'Baixar modelo?',
      `${model.name} · download de ${fmtMB(model.downloadMB)} via ${model.engine === 'ollama' ? 'Ollama local' : 'WebLLM'}. `
      + (replacing
        ? 'O modelo atual só é removido depois que o novo baixar e validar. '
        : 'Fica só neste aparelho, um único modelo principal. ')
      + 'Depois do download, funciona offline.',
    );
    if (!ok) return;
    downloadAbort = new AbortController();
    try {
      await wattson.installModel(modelId, { authorized: true, signal: downloadAbort.signal });
      runtime.toast?.('Modelo instalado e validado.');
    } catch (error) {
      runtime.toast?.(`Download não concluído: ${error.message}`);
    } finally {
      downloadAbort = null;
      render();
    }
  }

  async function benchmarkFlow() {
    const out = $('aiBenchmarkOut');
    const status = wattson.status();
    if (!status.installed || !out) return;
    out.textContent = 'Rodando benchmark (non-thinking) no modelo instalado…';
    try {
      const engine = wattson.engines[status.installed.engine];
      const result = await runBenchmark(engine, getModel(status.installed.modelId), {
        thinkingModes: [false],
      });
      out.textContent = JSON.stringify({
        desempenho: result.performance,
        inteligenciaOperacional: result.operational,
      }, null, 2);
    } catch (error) {
      out.textContent = `Benchmark falhou: ${error.message}`;
    }
  }

  // Chat: streaming na bolha, botão parar, modo básico transparente.
  const form = $('chatForm');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (generating) return;
    const input = $('chatInput');
    const message = input.value.trim();
    if (!message) return;
    input.value = '';
    state.chat.push({ role: 'user', text: message });
    state.chat = state.chat.slice(-50);
    save(); runtime.renderChat();

    generating = true;
    const stopBtn = $('chatStopBtn');
    stopBtn?.classList.remove('hidden');
    let streamed = '';
    const log = $('chatLog');
    const bubble = document.createElement('div');
    bubble.className = 'bubble bot';
    bubble.textContent = '…';
    log?.appendChild(bubble);
    try {
      const reply = await wattson.chat(message, {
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
      bubble.textContent = `Não consegui responder agora (${error.message}).`;
    } finally {
      generating = false;
      stopBtn?.classList.add('hidden');
      render();
    }
  });
  $('chatStopBtn')?.addEventListener('click', () => wattson.interrupt());

  wattson.init().then(render).catch(render);
  return { render };
}
