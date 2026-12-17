/**
 * src/ai/router/model_manager.js — Gerenciador de modelo ÚNICO do Wattson AI.
 *
 * Responsabilidade:
 *   Garantir que exista no máximo UM modelo instalado por vez: instalar,
 *   substituir com segurança e remover, registrando o que está instalado
 *   na meta 'installedModel' da memória local da IA.
 *
 * Regras duras:
 *   - Sem `authorized: true` NADA é baixado/apagado: install/replace/
 *     removeInstalled lançam erro claro. Download é decisão do usuário.
 *   - Substituição segura: baixa o novo SEM apagar o atual, valida
 *     (load + chat curto non-thinking), e só então apaga o antigo e
 *     atualiza a meta. Validação falhou => apaga o novo, antigo e meta
 *     ficam intactos.
 *   - Sem espaço p/ os dois ao mesmo tempo, NÃO apaga o antigo por conta
 *     própria: retorna needsSpaceAuthorization. Só com
 *     authorizedFreeSpace:true ele apaga o antigo antes — e registra o
 *     risco no resultado (se a validação falhar, fica sem modelo).
 *   - `confirm`, se injetado, é uma trava ADICIONAL (pergunta antes de
 *     agir); ele nunca substitui o `authorized`.
 *
 * Dependências injetadas:
 *   memory: { getMeta(key), setMeta(key, value), deleteMeta(key) }
 *           (de src/ai/memory; pode ser sync ou async)
 *   engines: { webllm, ollama, regras } — cada motor com download(model,
 *           {signal, onProgress}), load, chat, unload, deleteModel(model)
 */
import * as registry from './model_registry.js';

const META_KEY = 'installedModel';

/** Resolve modelo (objeto do registry ou id) p/ objeto completo ou null. */
function resolveModel(model) {
  if (!model) return null;
  if (typeof model === 'string') return registry.getModel(model);
  return model.id ? { ...(registry.getModel(model.id) ?? {}), ...model } : model;
}

/**
 * Compatibilidade modelo × hardware. Prefere isModelCompatible do
 * model_registry quando existir; senão checagem local simples (RAM e
 * storage estimados do registry vs. retrato do hardware_detector).
 * @returns {{compatible: boolean|null, reasons: string[]}} null = sem dado
 */
function checkCompatibility(model, hardware) {
  if (typeof registry.isModelCompatible === 'function') {
    const result = registry.isModelCompatible(model, hardware);
    if (typeof result === 'boolean') return { compatible: result, reasons: [] };
    return {
      compatible: result?.compatible ?? result?.ok ?? null,
      reasons: result?.reasons ?? [],
    };
  }
  const reasons = [];
  let compatible = true;
  let known = false;
  const ramMB =
    typeof hardware?.deviceMemoryGB === 'number' ? hardware.deviceMemoryGB * 1024 : null;
  if (ramMB !== null && typeof model.ramMB === 'number') {
    known = true;
    if (model.ramMB > ramMB) {
      compatible = false;
      reasons.push(`RAM estimada ${model.ramMB} MB acima dos ~${Math.round(ramMB)} MB do aparelho`);
    }
  }
  if (typeof hardware?.storageAvailableMB === 'number' && typeof model.downloadMB === 'number') {
    known = true;
    if (model.downloadMB > hardware.storageAvailableMB) {
      compatible = false;
      reasons.push(
        `download de ~${model.downloadMB} MB acima dos ${hardware.storageAvailableMB} MB livres`,
      );
    }
  }
  return { compatible: known ? compatible : null, reasons };
}

export class ModelManager {
  /**
   * @param {object} deps
   * @param {{getMeta:Function,setMeta:Function,deleteMeta:Function}} deps.memory
   * @param {object} deps.engines mapa nome -> motor ({webllm, ollama, regras})
   * @param {(action:object)=>boolean|Promise<boolean>} [deps.confirm] trava extra
   * @param {(event:object)=>void} [deps.onProgress]
   * @param {()=>Date} [deps.now] relógio injetável (installedAt)
   */
  constructor({ memory, engines = {}, confirm = null, onProgress = null, now = null } = {}) {
    if (
      !memory ||
      typeof memory.getMeta !== 'function' ||
      typeof memory.setMeta !== 'function' ||
      typeof memory.deleteMeta !== 'function'
    ) {
      throw new Error('ModelManager: memory precisa de getMeta/setMeta/deleteMeta');
    }
    this.memory = memory;
    this.engines = engines;
    this.confirm = confirm;
    this.onProgress = onProgress;
    this.now = now ?? (() => new Date());
  }

  /** @returns {Promise<{modelId,engine,sizeMB,installedAt}|null>} */
  async getInstalled() {
    const meta = await this.memory.getMeta(META_KEY);
    if (!meta || typeof meta !== 'object' || !meta.modelId) return null;
    return {
      modelId: meta.modelId,
      engine: meta.engine ?? null,
      sizeMB: typeof meta.sizeMB === 'number' ? meta.sizeMB : 0,
      installedAt: meta.installedAt ?? null,
    };
  }

  /** Motor de um modelo (pelo campo engine), ou erro claro se ausente. */
  engineFor(model) {
    const name = model?.engine ?? null;
    const engine = name ? this.engines[name] : null;
    if (!engine) {
      throw new Error(`ModelManager: motor "${name ?? '?'}" não disponível neste aparelho`);
    }
    return { name, engine };
  }

  /**
   * Plano de instalação, sem baixar nada.
   * @returns {Promise<{model, engine, downloadMB, fitsStorage:boolean|null,
   *   needsReplacement:boolean, current:object|null, compatible:boolean|null,
   *   reasons:string[]}>} fitsStorage null = storage desconhecido
   */
  async planInstall(modelInput, hardware = {}) {
    const model = resolveModel(modelInput);
    if (!model?.id) throw new Error('ModelManager.planInstall: modelo inválido');
    const current = await this.getInstalled();
    const downloadMB = model.downloadMB ?? 0;
    const available = hardware?.storageAvailableMB;
    const { compatible, reasons } = checkCompatibility(model, hardware);
    return {
      model,
      engine: model.engine ?? null,
      downloadMB,
      fitsStorage: typeof available === 'number' ? available >= downloadMB : null,
      needsReplacement: Boolean(current && current.modelId !== model.id),
      current,
      compatible,
      reasons,
    };
  }

  /** @returns {Promise<{installed:object|null, occupiedMB:number}>} */
  async storageReport() {
    const installed = await this.getInstalled();
    return { installed, occupiedMB: installed?.sizeMB ?? 0 };
  }

  requireAuthorized(authorized, action) {
    if (authorized !== true) {
      throw new Error(
        `ModelManager.${action}: sem autorização do usuário — nada foi baixado nem apagado`,
      );
    }
  }

  async requireConfirm(action, detail) {
    if (!this.confirm) return;
    const ok = await this.confirm({ action, ...detail });
    if (!ok) throw new Error(`ModelManager.${action}: cancelado na confirmação`);
  }

  /**
   * Baixa + valida um modelo (sem tocar na meta nem em outro modelo).
   * Validação: load + chat curto 'Responda só: ok' em non-thinking.
   * @returns {Promise<{ok:true}|{ok:false, reason:string, error:string}>}
   */
  async downloadAndValidate(model, { signal } = {}) {
    const { name, engine } = this.engineFor(model);
    this.onProgress?.({ phase: 'download', modelId: model.id, engine: name });
    if (name !== 'regras') {
      if (typeof engine.download !== 'function') {
        throw new Error(`ModelManager: motor "${name}" não implementa download()`);
      }
      await engine.download(model, { signal, onProgress: this.onProgress ?? undefined });
    }
    this.onProgress?.({ phase: 'validate', modelId: model.id, engine: name });
    try {
      await engine.load(model);
      const reply = await engine.chat(
        [{ role: 'user', content: 'Responda só: ok' }],
        [],
        { thinking: false, signal },
      );
      if (!/\bok\b/i.test(String(reply?.content ?? ''))) {
        return {
          ok: false,
          reason: 'validacao-falhou',
          error: `resposta de validação inesperada: "${String(reply?.content ?? '').slice(0, 80)}"`,
        };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'validacao-falhou', error: String(error?.message ?? error) };
    } finally {
      if (typeof engine.unload === 'function') {
        try {
          await engine.unload();
        } catch {
          // limpeza: não mascara o resultado da validação
        }
      }
    }
  }

  /** Apaga os arquivos de um modelo pelo motor dele (best effort se sumiu). */
  async deleteModelFiles(modelId, engineName) {
    if (engineName === 'regras') return;
    const engine = this.engines[engineName];
    if (!engine || typeof engine.deleteModel !== 'function') return;
    await engine.deleteModel(resolveModel(modelId) ?? { id: modelId, engine: engineName });
  }

  async registerInstalled(model) {
    const meta = {
      modelId: model.id,
      engine: model.engine ?? null,
      sizeMB: model.downloadMB ?? 0,
      installedAt: this.now().toISOString(),
    };
    await this.memory.setMeta(META_KEY, meta);
    return meta;
  }

  /**
   * Instala um modelo. Se já houver OUTRO instalado, delega p/ replace
   * (modelo único). Sem authorized:true lança erro e não baixa nada.
   * @returns {Promise<object>} {ok, installed?|reason?, alreadyInstalled?}
   */
  async install(modelInput, { authorized, hardware = {}, signal, authorizedFreeSpace } = {}) {
    this.requireAuthorized(authorized, 'install');
    const model = resolveModel(modelInput);
    if (!model?.id) throw new Error('ModelManager.install: modelo inválido');
    const current = await this.getInstalled();
    if (current?.modelId === model.id) {
      return { ok: true, alreadyInstalled: true, installed: current };
    }
    if (current) {
      return this.replace(model, { authorized, hardware, signal, authorizedFreeSpace });
    }
    await this.requireConfirm('install', { model });
    const validation = await this.downloadAndValidate(model, { signal });
    if (!validation.ok) {
      await this.deleteModelFiles(model.id, model.engine).catch(() => {});
      return { ok: false, reason: validation.reason, error: validation.error, installed: null };
    }
    const installed = await this.registerInstalled(model);
    return { ok: true, installed };
  }

  /**
   * Substituição segura do modelo instalado (ver regras no topo).
   * Sem espaço p/ os dois e sem authorizedFreeSpace: retorna
   * {ok:false, needsSpaceAuthorization:true, ...} sem baixar nada.
   */
  async replace(
    modelInput,
    { authorized, hardware = {}, signal, authorizedFreeSpace = false } = {},
  ) {
    this.requireAuthorized(authorized, 'replace');
    const model = resolveModel(modelInput);
    if (!model?.id) throw new Error('ModelManager.replace: modelo inválido');
    const current = await this.getInstalled();
    if (!current) return this.install(model, { authorized, hardware, signal });
    if (current.modelId === model.id) {
      return { ok: true, alreadyInstalled: true, installed: current };
    }
    await this.requireConfirm('replace', { model, current });

    const downloadMB = model.downloadMB ?? 0;
    const available = hardware?.storageAvailableMB;
    const lacksSpace = typeof available === 'number' && available < downloadMB;
    if (lacksSpace && !authorizedFreeSpace) {
      return {
        ok: false,
        needsSpaceAuthorization: true,
        requiredMB: downloadMB,
        availableMB: available,
        current,
        model,
        message:
          `Sem espaço p/ baixar o novo (~${downloadMB} MB) mantendo o atual ` +
          `(${current.modelId}). Apagar o atual antes exige autorização explícita ` +
          '(authorizedFreeSpace) e deixa o app sem modelo se a validação falhar.',
      };
    }

    let freedSpaceFirst = false;
    if (lacksSpace && authorizedFreeSpace) {
      // Caminho de risco autorizado: apaga o antigo ANTES de validar o novo.
      await this.deleteModelFiles(current.modelId, current.engine);
      await this.memory.deleteMeta(META_KEY);
      freedSpaceFirst = true;
    }

    const validation = await this.downloadAndValidate(model, { signal });
    if (!validation.ok) {
      // Novo fora; antigo (se ainda existe) e meta intactos.
      await this.deleteModelFiles(model.id, model.engine).catch(() => {});
      return {
        ok: false,
        reason: validation.reason,
        error: validation.error,
        installed: freedSpaceFirst ? null : current,
        ...(freedSpaceFirst
          ? { risk: 'antigo-apagado-antes-da-validacao', freedSpaceFirst: true }
          : {}),
      };
    }

    if (!freedSpaceFirst) {
      // Só agora, com o novo validado, o antigo sai.
      await this.deleteModelFiles(current.modelId, current.engine);
    }
    const installed = await this.registerInstalled(model);
    return {
      ok: true,
      installed,
      replaced: current,
      ...(freedSpaceFirst
        ? { risk: 'antigo-apagado-antes-da-validacao', freedSpaceFirst: true }
        : {}),
    };
  }

  /** Remove o modelo instalado e a meta. Sem authorized:true, lança erro. */
  async removeInstalled({ authorized } = {}) {
    this.requireAuthorized(authorized, 'removeInstalled');
    const current = await this.getInstalled();
    if (!current) return { ok: true, removed: null };
    await this.requireConfirm('removeInstalled', { current });
    await this.deleteModelFiles(current.modelId, current.engine);
    await this.memory.deleteMeta(META_KEY);
    return { ok: true, removed: current };
  }
}
