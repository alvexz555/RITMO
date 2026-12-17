/**
 * src/ai/interface/ui.js — Painel do Wattson AI na tela do companheiro.
 *
 * Caminho principal (pedido do Júnior): UM botão —
 * "Aprimorar a IA para o seu dispositivo". Um clique autoriza, o
 * sistema detecta as capacidades, escolhe sozinho o melhor modelo
 * padrão compatível e baixa/instala, sem mostrar lista nem pedir
 * escolha. O tamanho do download aparece logo abaixo do botão;
 * progresso e cancelar ficam visíveis durante o download.
 *
 * Lista de modelos, seleção manual, compatibilidade detalhada,
 * benchmark, remover modelo e apagar memória vivem recolhidos em
 * "Opções avançadas" — nunca é o caminho principal, e modelo
 * incompatível não aparece em lugar nenhum.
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

/** "download de ~1,1 GB" — tamanho simples, em pt-BR, sob o botão. */
function fmtDownload(mb) {
  return `download de ~${fmtMB(mb).replace('.', ',')}`;
}

export function initWattsonUI(wattson) {
  const panel = $('wattsonAiPanel');
  if (!panel) return;
  let downloadAbort = null;
  /* Estado do fluxo de um clique, fora do DOM: render() pode rodar
     no meio do download sem apagar progresso nem o erro. */
  const flow = {
    downloading: false,
    progress: null, // {progress: 0..1|null, text}
    error: null, // mensagem clara + tentar de novo
    needsSpace: false, // substituição sem espaço p/ os dois modelos
    advancedOpen: false,
  };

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

  /** Bloco principal: o botão único e seus estados. */
  function primaryBlock(status) {
    if (flow.downloading) {
      const pct = flow.progress?.progress != null
        ? Math.round(flow.progress.progress * 100)
        : null;
      return `
        <button class="btn btn-primary btn-block" id="aiImproveBtn" disabled>
          Baixando a IA para o seu dispositivo…${pct != null ? ` ${pct}%` : ''}
        </button>
        <div class="progress" style="margin-top:10px"><span id="aiDownloadBar" style="width:${pct ?? 0}%"></span></div>
        <p class="small muted" id="aiDownloadText">${esc(flow.progress?.text || 'Baixando… não feche o app.')}</p>
        <button class="btn btn-ghost btn-block" id="aiDownloadCancel">Cancelar download</button>
      `;
    }
    if (flow.needsSpace) {
      return `
        <p class="small">Não há espaço livre para baixar a IA nova mantendo a atual.
          Posso apagar o modelo atual antes — se o download falhar, o Wattson volta ao modo básico até baixar de novo.</p>
        <button class="btn btn-primary btn-block" id="aiImproveFreeSpaceBtn">Liberar espaço e baixar a IA</button>
        <button class="btn btn-ghost btn-block" id="aiImproveDismissBtn">Agora não</button>
      `;
    }
    const best = wattson.bestForDevice();
    if (!best.detected && status.ready) {
      return `
        <p class="small">Não consegui verificar a compatibilidade deste aparelho agora.
          O Wattson responde pelo modo básico por regras.</p>
        <button class="btn btn-primary btn-block" id="aiRedetectBtn">Tentar detectar de novo</button>
      `;
    }
    if (!best.detected) {
      return `
        <button class="btn btn-primary btn-block" id="aiImproveBtn" disabled>Detectando seu dispositivo…</button>
        <p class="small muted">Um instante: estou verificando o que este aparelho aguenta.</p>
      `;
    }
    if (!best.model) {
      return `
        <p class="small">Este aparelho não é compatível com um modelo de IA local.
          Sem problema: o Wattson continua respondendo pelo modo básico por regras.</p>
      `;
    }
    const installedModel = status.installed ? getModel(status.installed.modelId) : null;
    if (installedModel && installedModel.paramsB >= best.model.paramsB) {
      return `
        <button class="btn btn-primary btn-block" id="aiImproveBtn" disabled>✓ IA aprimorada para o seu dispositivo</button>
        <p class="small muted">Modelo local instalado neste aparelho · funciona offline, sem custo por mensagem.</p>
      `;
    }
    const updating = Boolean(installedModel);
    return `
      <button class="btn btn-primary btn-block" id="aiImproveBtn">
        ${updating ? 'Atualizar a IA para o seu dispositivo' : 'Aprimorar a IA para o seu dispositivo'}
      </button>
      <p class="small muted">${fmtDownload(best.model.downloadMB)} · use Wi-Fi · o sistema escolhe a melhor opção para este aparelho e, depois do download, funciona offline.${updating ? ' O modelo atual só sai depois que o novo baixar e validar.' : ''}</p>
    `;
  }

  async function render() {
    const status = wattson.status();
    const hw = status.hardware ?? {};
    const compatible = wattson.compatibleModels();
    const recommended = wattson.bestForDevice().model;
    /* Memória lenta/pendurada não segura o painel (nem o feedback do
       clique em "Aprimorar"): 600ms e segue com o que tiver. */
    const mem = await Promise.race([
      wattson.memoryInfo(),
      new Promise((resolve) => setTimeout(
        () => resolve({ available: false, historyCount: 0, approxBytes: 0 }), 600,
      )),
    ]);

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
      ${!status.enabled ? `
        <p class="small muted">A IA de modelo está desligada por padrão. Para testar neste aparelho, ative explicitamente — nada é baixado sem sua autorização.</p>
        <button class="btn btn-primary btn-block" id="aiOptInBtn">Ativar Wattson AI para teste neste aparelho</button>
      ` : `
        ${primaryBlock(status)}
        ${flow.error ? `
          <p class="small" id="aiImproveError">${esc(flow.error)}</p>
          <button class="btn btn-block" id="aiImproveRetryBtn">Tentar de novo</button>
        ` : ''}
        <details id="aiAdvanced" ${flow.advancedOpen ? 'open' : ''} style="margin-top:14px">
          <summary class="small muted" style="cursor:pointer">Opções avançadas</summary>
          <div style="margin-top:10px">
            <div class="list-row"><span class="muted small">Aparelho</span><b>${hw.isMobile ? 'Celular' : 'Desktop'}${hw.platform ? ` · ${esc(hw.platform)}` : ''}</b></div>
            <div class="list-row"><span class="muted small">WebGPU</span><b>${hw.webgpu ? 'disponível' : 'não detectado'}</b></div>
            <div class="list-row"><span class="muted small">RAM aprox.</span><b>${hw.deviceMemoryGB ? `${hw.deviceMemoryGB} GB` : 'não informada pelo navegador'}</b></div>
            <div class="list-row"><span class="muted small">Armazenamento livre</span><b>${fmtMB(hw.storageAvailableMB)}</b></div>
            <div class="list-row"><span class="muted small">Ollama</span><b>${hw.ollamaAvailable == null ? 'não verificado' : hw.ollamaAvailable ? 'acessível (opcional)' : 'não acessível (não é requisito)'}</b></div>
            <div class="list-row"><span class="muted small">Modelo instalado</span><b>${status.installed ? `${esc(getModel(status.installed.modelId)?.name ?? status.installed.modelId)} · ${fmtMB(status.occupiedMB)}` : 'nenhum'}</b></div>
            <div class="list-row"><span class="muted small">Memória da conversa</span><b>${mem.available ? `${mem.historyCount} mensagens · ~${fmtMB(mem.approxBytes / 1048576)} (só neste aparelho)` : 'indisponível neste navegador'}</b></div>
            <label class="small muted">Seleção de modelo
              <select id="aiSelectionMode" class="input">
                <option value="auto" ${status.selectionMode === 'auto' ? 'selected' : ''}>Automática (melhor p/ o aparelho: ${esc(recommended?.name ?? '—')})</option>
                <option value="manual" ${status.selectionMode === 'manual' ? 'selected' : ''}>Manual</option>
              </select>
            </label>
            <div id="aiModelList">
              ${compatible.length ? compatible.map((m) => `
                <div class="list-row">
                  <span>${esc(m.name)} <span class="muted small">· ${m.engine === 'ollama' ? 'Ollama' : 'WebLLM'} · download ${fmtMB(m.downloadMB)}${m.id === recommended?.id ? ' · melhor p/ o aparelho' : ''}${m.tagUnvalidated ? ' · tag a validar' : ''}</span></span>
                  ${status.installed?.modelId === m.id
                    ? '<span class="chip">INSTALADO</span>'
                    : `<button class="btn btn-small" data-ai-install="${m.id}" ${flow.downloading ? 'disabled' : ''}>${status.installed ? 'Substituir' : 'Baixar'}</button>`}
                </div>`).join('')
              : '<p class="small muted">Nenhum modelo compatível com este aparelho — o Wattson segue no modo básico por regras.</p>'}
            </div>
            <div class="form-row" style="margin-top:10px">
              ${status.installed ? '<button class="btn" id="aiBenchmarkBtn">Benchmark do modelo</button><button class="btn btn-danger" id="aiRemoveBtn">Remover modelo</button>' : ''}
              <button class="btn btn-ghost" id="aiClearMemoryBtn">Apagar memória da conversa</button>
            </div>
            <pre class="small muted" id="aiBenchmarkOut" style="white-space:pre-wrap"></pre>
          </div>
        </details>
      `}
    `;

    $('aiOptInBtn')?.addEventListener('click', () => {
      localStorage.setItem(OPTIN_KEY, '1');
      location.reload();
    });
    $('aiImproveBtn')?.addEventListener('click', () => improveFlow());
    $('aiRedetectBtn')?.addEventListener('click', async () => {
      flow.error = null;
      render();
      await wattson.redetect().catch(() => {});
      render();
    });
    $('aiImproveRetryBtn')?.addEventListener('click', () => improveFlow());
    $('aiImproveFreeSpaceBtn')?.addEventListener('click', () => improveFlow({ authorizedFreeSpace: true }));
    $('aiImproveDismissBtn')?.addEventListener('click', () => {
      flow.needsSpace = false;
      render();
    });
    $('aiDownloadCancel')?.addEventListener('click', () => downloadAbort?.abort());
    $('aiAdvanced')?.addEventListener('toggle', (e) => {
      flow.advancedOpen = e.target.open;
    });
    $('aiSelectionMode')?.addEventListener('change', async (e) => {
      await wattson.setSelectionMode(e.target.value, status.manualModelId);
      render();
    });
    panel.querySelectorAll('[data-ai-install]').forEach((btn) => {
      btn.addEventListener('click', () => installFlow(btn.dataset.aiInstall));
    });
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
    flow.progress = {
      progress: typeof p.progress === 'number' ? p.progress : flow.progress?.progress ?? null,
      text: p.text ?? flow.progress?.text ?? '',
    };
    const bar = $('aiDownloadBar');
    if (bar && flow.progress.progress != null) {
      bar.style.width = `${Math.round(flow.progress.progress * 100)}%`;
    }
    const text = $('aiDownloadText');
    if (text && flow.progress.text) text.textContent = flow.progress.text;
    const btn = $('aiImproveBtn');
    if (btn && flow.downloading && flow.progress.progress != null) {
      btn.textContent = `Baixando a IA para o seu dispositivo… ${Math.round(flow.progress.progress * 100)}%`;
    }
  };

  /**
   * Um clique: o clique É a autorização. Detecta, escolhe o melhor
   * modelo padrão compatível e baixa — sem lista, sem modal.
   * Erro/cancelamento viram mensagem clara com "tentar de novo";
   * o modo básico continua respondendo o tempo todo.
   */
  async function improveFlow({ authorizedFreeSpace = false } = {}) {
    if (flow.downloading) return;
    flow.error = null;
    flow.needsSpace = false;
    flow.downloading = true;
    flow.progress = { progress: null, text: 'Verificando seu dispositivo…' };
    downloadAbort = new AbortController();
    render();
    try {
      const result = await wattson.improveForDevice({
        signal: downloadAbort.signal,
        authorizedFreeSpace,
      });
      if (result?.needsSpaceAuthorization) {
        flow.needsSpace = true;
      } else if (result?.ok === false && result.reason === 'sem-modelo-compativel') {
        flow.error = 'Este aparelho não é compatível com um modelo de IA local. '
          + 'O Wattson continua no modo básico por regras.';
      } else if (result?.ok === false) {
        flow.error = `Não consegui instalar a IA agora${result.error ? `: ${result.error}` : ''}. `
          + 'Nada foi quebrado — o modo básico continua ativo.';
      } else {
        runtime.toast?.('IA aprimorada para o seu dispositivo.');
      }
    } catch (error) {
      flow.error = error?.name === 'AbortError' || /cancelad/i.test(error?.message ?? '')
        ? 'Download cancelado. Nada foi instalado e o modo básico continua ativo.'
        : `Não consegui baixar a IA agora: ${error.message}. O modo básico continua ativo.`;
    } finally {
      flow.downloading = false;
      flow.progress = null;
      downloadAbort = null;
      render();
    }
  }

  /** Caminho avançado/manual: confirma vendo modelo e tamanho. */
  async function installFlow(modelId) {
    if (flow.downloading) return;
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
    flow.error = null;
    flow.downloading = true;
    flow.progress = { progress: null, text: 'Baixando…' };
    downloadAbort = new AbortController();
    render();
    try {
      const result = await wattson.installModel(modelId, {
        authorized: true, signal: downloadAbort.signal,
      });
      if (result?.needsSpaceAuthorization) {
        flow.needsSpace = true;
      } else if (result?.ok === false) {
        flow.error = `Download não concluído${result.error ? `: ${result.error}` : ''}.`;
      } else {
        runtime.toast?.('Modelo instalado e validado.');
      }
    } catch (error) {
      flow.error = error?.name === 'AbortError' || /cancelad/i.test(error?.message ?? '')
        ? 'Download cancelado. Nada foi instalado e o modo básico continua ativo.'
        : `Download não concluído: ${error.message}`;
    } finally {
      flow.downloading = false;
      flow.progress = null;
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

  $('chatStopBtn')?.addEventListener('click', () => wattson.interrupt());

  /* Painel nunca fica preso em "Carregando compatibilidade…": se a
     init demorar/falhar, renderiza o estado atual (modo básico) em
     até 3s; quando a init terminar, renderiza de novo completo. */
  const renderSafe = () => Promise.resolve(render()).catch((error) => {
    console.error('RITMO: painel do Wattson AI falhou:', error);
    panel.innerHTML = '<div class="card-head"><h3>Wattson AI</h3>'
      + '<span class="chip">MODO BÁSICO</span></div>'
      + '<p class="small muted">Não consegui verificar a compatibilidade '
      + 'deste aparelho agora; o Wattson responde pelo modo básico por regras.</p>'
      + '<button class="btn btn-block" id="aiRedetectBtn">Tentar detectar de novo</button>';
    $('aiRedetectBtn')?.addEventListener('click', async () => {
      flow.error = null;
      await wattson.redetect().catch(() => {});
      renderSafe();
    });
  });
  Promise.race([
    wattson.init(),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]).then(renderSafe, renderSafe);
  wattson.init().then(renderSafe, renderSafe);
  return { render: renderSafe };
}
