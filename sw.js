/* RITMO — service worker (M5, PWA mínimo)
 *
 * Registro: feito pelo src/main.js (outro agente), algo como:
 *   if ("serviceWorker" in navigator) {
 *     window.addEventListener("load", () => navigator.serviceWorker.register("sw.js"));
 *   }
 * Este arquivo só define o comportamento; ele não se registra sozinho.
 *
 * Anti-versão-presa:
 *   - cache com nome versionado (ritmo-v1): ao publicar mudança no app shell,
 *     subir a versão (ritmo-v2, ...) — o activate apaga os caches antigos;
 *   - skipWaiting() + clients.claim(): a versão nova assume sem esperar
 *     todas as abas fecharem;
 *   - HTML é network-first: com rede, sempre vem o index.html mais novo.
 *
 * Estratégias:
 *   - navegação/HTML: network-first, fallback pro cache (offline);
 *   - assets do próprio domínio (CSS/JS/ícones/imagens/manifest):
 *     cache-first, preenchendo o cache no primeiro acesso;
 *   - resto (outra origem, ex.: CDN e API do Supabase, e métodos != GET):
 *     direto pra rede, sem cache — dado de conta nunca fica no SW.
 */
"use strict";

const CACHE_NAME = "ritmo-v1";

const APP_SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "assets/css/themes.css",
  "assets/css/base.css",
  "assets/css/layout.css",
  "assets/css/components.css",
  "src/main.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // Um por um, tolerando falha individual (ex.: src/main.js ainda não
      // existe numa etapa da migração): um 404 não pode derrubar a instalação.
      .then((cache) => Promise.allSettled(APP_SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // CDN/API: rede direta

  const isHtml = request.mode === "navigate"
    || (request.headers.get("accept") || "").includes("text/html");

  if (isHtml) {
    // Network-first: HTML novo sempre que houver rede; cache só offline.
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put("index.html", copy));
          return response;
        })
        .catch(() => caches.match("index.html", { ignoreSearch: true })
          .then((cached) => cached || caches.match("./", { ignoreSearch: true })))
    );
    return;
  }

  // Cache-first pros assets do app shell e demais arquivos do domínio.
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
