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
  let lastMem = { available: false, historyCount: 0, approxBytes: 0 };
  let renderSeq = 0;
  /* Estado do fluxo de um clique, fora do DOM: render() pode rodar
     no meio do download sem apagar progresso nem o erro. Cada
     operação tem um id: cancelar marca o id e muda a tela NA HORA,
     sem esperar o fundo; conclusão tardia de operação cancelada ou
     substituída por um retry é ignorada e nunca vira "aprimorada". */
  const flow = {
    downloading: false,
    phase: null, // detect|download|validate|commit
    committing: false, // commit final: cancelar desabilitado
    operationSeq: 0,
    activeOperationId: null,
    cancelledOperationId: null,
    progress: null, // {progress: 0..1|null, text}
    error: null, // mensagem clara + tentar de novo
    needsSpace: false, // substituição sem espaço p/ os dois modelos
    advancedOpen: false,
  };

  const CANCELLED_MESSAGE = 'Download cancelado. Nada foi instalado e o modo básico continua ativo. '
    + 'Se o navegador ainda estiver terminando arquivos em segundo plano, eles serão descartados '
    + 'e não contam como modelo.';
  const CLEANUP_FAILED_MESSAGE = 'Download cancelado. Nada foi instalado e o modo básico continua ativo. '
    + 'Alguns arquivos temporários podem ter ficado neste aparelho, mas eles não contam como modelo '
    + 'e não bloqueiam tentar de novo.';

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
      const phaseLabel = flow.phase === 'validate'
        ? 'Validando a IA neste aparelho…'
        : flow.phase === 'commit'
          ? 'Finalizando instalação…'
          : flow.phase === 'detect'
            ? 'Verificando seu dispositivo…'
            : `Baixando a IA para o seu dispositivo…${pct != null ? ` ${pct}%` : ''}`;
      return `
        <button class="btn btn-primary btn-block" id="aiImproveBtn" disabled>
          ${phaseLabel}
        </button>
        <div class="progress" style="margin-top:10px"><span id="aiDownloadBar" style="width:${pct ?? 0}%"></span></div>
        <p class="small muted" id="aiDownloadText">${esc(flow.progress?.text || 'Baixando… não feche o app.')}</p>
        <button class="btn btn-ghost btn-block" id="aiDownloadCancel" ${flow.committing ? 'disabled' : ''}>${flow.committing ? 'Finalizando instalação…' : 'Cancelar download'}</button>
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

  async function render({ immediate = false } = {}) {
    const seq = ++renderSeq;
    const status = wattson.status();
    const hw = status.hardware ?? {};
    const compatible = wattson.compatibleModels();
    const recommended = wattson.bestForDevice().model;
    /* Memória lenta/pendurada não segura o painel (nem o feedback do
       clique em "Aprimorar"/"Cancelar"): render imediato usa o último
       retrato; o normal espera no máximo 600ms. Render antigo que
       termina depois de um mais novo é descartado. */
    let mem = lastMem;
    if (!immediate) {
      mem = await Promise.race([
        wattson.memoryInfo(),
        new Promise((resolve) => setTimeout(() => resolve(lastMem), 600)),
      ]);
      if (seq !== renderSeq) return;
      lastMem = mem;
    }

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
              <select id="aiSelectionMode" class="input" ${flow.downloading ? 'disabled' : ''}>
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
              ${status.installed ? `<button class="btn" id="aiBenchmarkBtn" ${flow.downloading ? 'disabled' : ''}>Benchmark do modelo</button><button class="btn btn-danger" id="aiRemoveBtn" ${flow.downloading ? 'disabled' : ''}>Remover modelo</button>` : ''}
              <button class="btn btn-ghost" id="aiClearMemoryBtn" ${flow.downloading ? 'disabled' : ''}>Apagar memória da conversa</button>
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
    $('aiDownloadCancel')?.addEventListener('click', cancelDownload);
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
      try {
        await wattson.removeModel({ authorized: true });
      } catch (error) {
        runtime.toast?.(error.message);
      }
      render();
    });
    $('aiClearMemoryBtn')?.addEventListener('click', async () => {
      const ok = await confirmAsync('Apagar memória do Wattson?',
        'Apaga só o histórico local da conversa com a IA. Seu progresso, missões e microcoins não são tocados.');
      if (!ok) return;
      try {
        await wattson.clearMemory();
        state.chat = [];
        save(); runtime.renderChat();
      } catch (error) {
        runtime.toast?.(error.message);
      }
      render();
    });
    $('aiBenchmarkBtn')?.addEventListener('click', benchmarkFlow);
  }

  function applyProgress(operationId, p) {
    /* Progresso de operação cancelada/substituída não volta pra tela. */
    if (operationId !== flow.activeOperationId
      || flow.cancelledOperationId === operationId || !flow.downloading) return;
    if (p.phase) flow.phase = p.phase;
    if (p.phase === 'commit') flow.committing = true;
    const phaseText = flow.phase === 'validate'
      ? 'Validando a IA neste aparelho…'
      : flow.phase === 'commit'
        ? 'Finalizando instalação…'
        : flow.phase === 'detect'
          ? 'Verificando seu dispositivo…'
          : null;
    flow.progress = {
      progress: typeof p.progress === 'number' ? p.progress : flow.progress?.progress ?? null,
      /* Nas fases detect/validate/commit o texto da fase manda: o
         progresso interno do motor ("Modelo pronto") não pode apagar
         o "Validando…" da tela. */
      text: (flow.phase && flow.phase !== 'download' ? phaseText : null)
        || p.text || phaseText || flow.progress?.text || '',
    };
    const bar = $('aiDownloadBar');
    if (bar && flow.progress.progress != null) {
      bar.style.width = `${Math.round(flow.progress.progress * 100)}%`;
    }
    const text = $('aiDownloadText');
    if (text && flow.progress.text) text.textContent = flow.progress.text;
    const btn = $('aiImproveBtn');
    if (btn) {
      btn.textContent = flow.phase === 'validate'
        ? 'Validando a IA neste aparelho…'
        : flow.phase === 'commit'
          ? 'Finalizando instalação…'
          : flow.phase === 'detect'
            ? 'Verificando seu dispositivo…'
            : flow.progress.progress != null
              ? `Baixando a IA para o seu dispositivo… ${Math.round(flow.progress.progress * 100)}%`
              : 'Baixando a IA para o seu dispositivo…';
    }
    if (flow.committing) {
      const cancel = $('aiDownloadCancel');
      if (cancel) {
        cancel.disabled = true;
        cancel.textContent = 'Finalizando instalação…';
      }
    }
  }

  /* Progresso global (carga p/ conversa) só vale sem operação ativa;
     download usa callback próprio amarrado ao id da operação. */
  wattson.onProgress = (p) => {
    if (flow.activeOperationId != null) applyProgress(flow.activeOperationId, p);
  };

  /**
   * Cancelar tem efeito IMEDIATO e visível: sai do estado "baixando",
   * mostra "Download cancelado" + "Tentar de novo" e aborta o fundo
   * (worker encerrado; sem worker, conclusão tardia é descartada e o
   * parcial limpo). Não espera download/validação/limpeza terminarem.
   */
  function cancelDownload() {
    if (!flow.downloading || flow.committing || !downloadAbort) return;
    flow.cancelledOperationId = flow.activeOperationId;
    flow.downloading = false;
    flow.phase = null;
    flow.progress = null;
    flow.needsSpace = false;
    flow.error = CANCELLED_MESSAGE;
    downloadAbort.abort();
    render({ immediate: true });
  }

  /**
   * Executa uma operação de download (um clique ou manual) com
   * cancelamento imediato: resultado/erro tardio de operação
   * cancelada ou substituída por retry é ignorado — nunca instala,
   * nunca vira "aprimorada", nunca apaga o estado do retry.
   */
  async function runDownloadFlow(start, { successToast, failurePrefix }) {
    if (flow.downloading) return;
    const operationId = ++flow.operationSeq;
    flow.activeOperationId = operationId;
    flow.cancelledOperationId = null;
    flow.error = null;
    flow.needsSpace = false;
    flow.downloading = true;
    flow.phase = 'detect';
    flow.committing = false;
    flow.progress = { progress: null, text: 'Verificando seu dispositivo…' };
    const controller = new AbortController();
    downloadAbort = controller;
    render({ immediate: true });
    const isCurrent = () => operationId === flow.activeOperationId
      && flow.cancelledOperationId !== operationId;
    try {
      const result = await start(controller.signal, (p) => applyProgress(operationId, p));
      if (!isCurrent()) return; // cancelado/retry: conclusão tardia ignorada
      if (result?.needsSpaceAuthorization) {
        flow.needsSpace = true;
      } else if (result?.ok === false && result.reason === 'sem-modelo-compativel') {
        flow.error = 'Este aparelho não é compatível com um modelo de IA local. '
          + 'O Wattson continua no modo básico por regras.';
      } else if (result?.ok === false) {
        flow.error = `${failurePrefix}${result.error ? `: ${result.error}` : ''}. `
          + 'Nada foi quebrado — o modo básico continua ativo.'
          + (result.cleanupFailed
            ? ' Alguns arquivos temporários podem ter ficado, mas não contam como modelo.'
            : '');
      } else {
        runtime.toast?.(successToast);
        if (result?.oldCleanupFailed) {
          flow.error = 'A IA nova foi instalada, mas não consegui apagar os arquivos '
            + 'do modelo anterior neste aparelho. Ele não é mais o modelo principal.';
        }
      }
    } catch (error) {
      const cancelled = flow.cancelledOperationId === operationId
        || error?.name === 'AbortError' || /cancelad/i.test(error?.message ?? '');
      if (cancelled) {
        /* A tela já mostrou o cancelamento no clique. Só atualiza se
           a limpeza do parcial falhou e nenhum retry tomou a tela. */
        if (error?.cleanupFailed && operationId === flow.activeOperationId
          && !flow.downloading) {
          flow.error = CLEANUP_FAILED_MESSAGE;
          render({ immediate: true });
        }
        return;
      }
      if (!isCurrent()) return;
      flow.error = `${failurePrefix}: ${error.message}. O modo básico continua ativo.`;
    } finally {
      if (isCurrent()) {
        flow.downloading = false;
        flow.phase = null;
        flow.committing = false;
        flow.progress = null;
        downloadAbort = null;
        render();
      }
      /* Cancelado: a UI já está no estado final desde o clique;
         o fundo terminando depois não mexe em nada. */
    }
  }

  /**
   * Um clique: o clique É a autorização. Detecta, escolhe o melhor
   * modelo padrão compatível e baixa — sem lista, sem modal.
   */
  function improveFlow({ authorizedFreeSpace = false } = {}) {
    return runDownloadFlow(
      (signal, onProgress) => wattson.improveForDevice({
        signal, authorizedFreeSpace, onProgress,
      }),
      {
        successToast: 'IA aprimorada para o seu dispositivo.',
        failurePrefix: 'Não consegui instalar a IA agora',
      },
    );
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
    return runDownloadFlow(
      (signal, onProgress) => wattson.installModel(modelId, {
        authorized: true, signal, onProgress,
      }),
      {
        successToast: 'Modelo instalado e validado.',
        failurePrefix: 'Download não concluído',
      },
    );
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
