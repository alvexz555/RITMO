/**
 * src/ai/engine/think.js — Remove raciocínio <think>...</think> do Qwen3.
 *
 * Responsabilidade:
 *   Garantir que o bloco de raciocínio interno nunca chegue à tela,
 *   nem no texto completo (stripThink) nem em streaming token a token
 *   (ThinkStreamFilter), mesmo quando a tag chega partida entre chunks
 *   (ex.: "<thi" num chunk e "nk>..." no seguinte).
 *
 * O que NÃO faz:
 *   Não interpreta o raciocínio, não resume e não decide thinking on/off
 *   (isso é opção do chat: thinking=false + "/no_think" nos motores).
 *   Só filtra a saída visível.
 */

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

/**
 * Remove todos os blocos <think>...</think> de um texto completo,
 * incluindo um bloco aberto sem fechamento no fim (geração cortada)
 * e tags de fechamento soltas.
 *
 * @param {unknown} text
 * @returns {string} texto visível, sem espaços das bordas
 */
export function stripThink(text) {
  return String(text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .replace(/<\/think>/gi, '')
    .trim();
}

/** Maior sufixo de `text` que é prefixo (incompleto) de alguma tag. */
function partialTagSuffixLength(text) {
  const lower = text.toLowerCase();
  let keep = 0;
  for (const tag of [OPEN_TAG, CLOSE_TAG]) {
    const max = Math.min(tag.length - 1, lower.length);
    for (let len = max; len > keep; len -= 1) {
      if (lower.endsWith(tag.slice(0, len))) {
        keep = len;
        break;
      }
    }
  }
  return keep;
}

/**
 * Filtro de streaming: recebe chunks crus e devolve só o texto visível.
 * Nunca vaza think parcial: enquanto uma tag pode estar se formando no
 * fim do buffer, esse pedaço fica retido até o próximo chunk/flush.
 *
 * Uso:
 *   const filter = new ThinkStreamFilter();
 *   onToken(filter.push(chunk)); // pode ser ''
 *   onToken(filter.flush());     // no fim da geração
 */
export class ThinkStreamFilter {
  #buffer = '';
  #inThink = false;

  /**
   * @param {unknown} chunk pedaço cru da geração
   * @returns {string} texto visível liberado por este chunk (pode ser '')
   */
  push(chunk) {
    this.#buffer += String(chunk ?? '');
    let visible = '';

    for (;;) {
      const lower = this.#buffer.toLowerCase();
      if (this.#inThink) {
        const closeAt = lower.indexOf(CLOSE_TAG);
        if (closeAt === -1) {
          // Descarta o raciocínio, mas retém um possível "</thi" parcial.
          const keep = partialTagSuffixLength(this.#buffer);
          this.#buffer = keep ? this.#buffer.slice(-keep) : '';
          break;
        }
        this.#buffer = this.#buffer.slice(closeAt + CLOSE_TAG.length);
        this.#inThink = false;
        continue;
      }

      const openAt = lower.indexOf(OPEN_TAG);
      const closeAt = lower.indexOf(CLOSE_TAG);
      const tagAt =
        openAt === -1 ? closeAt : closeAt === -1 ? openAt : Math.min(openAt, closeAt);
      if (tagAt === -1) {
        const keep = partialTagSuffixLength(this.#buffer);
        visible += keep ? this.#buffer.slice(0, -keep) : this.#buffer;
        this.#buffer = keep ? this.#buffer.slice(-keep) : '';
        break;
      }
      visible += this.#buffer.slice(0, tagAt);
      const isOpen = tagAt === openAt;
      this.#buffer = this.#buffer.slice(tagAt + (isOpen ? OPEN_TAG : CLOSE_TAG).length);
      // Fechamento solto fora de think: só some. Abertura: entra em think.
      this.#inThink = isOpen;
    }
    return visible;
  }

  /**
   * Encerra o stream e devolve o resto visível.
   * Resto dentro de think ou tag parcial no fim é descartado (nunca vaza).
   * @returns {string}
   */
  flush() {
    const rest = this.#buffer;
    this.#buffer = '';
    if (this.#inThink) {
      this.#inThink = false;
      return '';
    }
    const lower = rest.toLowerCase();
    if (OPEN_TAG.startsWith(lower) || CLOSE_TAG.startsWith(lower)) return '';
    return rest;
  }
}
