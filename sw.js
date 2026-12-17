/* RITMO — service worker (M5, PWA mínimo)
 *
 * Registro: feito pelo src/main.js (outro agente), algo como:
 *   if ("serviceWorker" in navigator) {
 *     window.addEventListener("load", () => navigator.serviceWorker.register("sw.js"));
 *   }
 * Este arquivo só define o comportamento; ele não se registra sozinho.
 *
 * Anti-versão-presa:
 *   - cache com nome versionado (ritmo-v6): ao publicar mudança no app shell,
 *     subir a versão — o activate apaga os caches antigos;
 *   - skipWaiting() + clients.claim(): a versão nova assume sem esperar
 *     todas as abas fecharem;
 *   - HTML é network-first: com rede, sempre vem o index.html mais novo.
 *
 * Estratégias:
 *   - navegação/HTML e assets do próprio domínio (CSS/JS/...):
 *     NETWORK-FIRST, fallback pro cache (offline). Cache-first aqui
 *     já serviu JS da versão anterior com HTML novo (painel do
 *     Wattson preso em "Carregando…" e chat sem handler no POCO):
 *     HTML e JS precisam vir da mesma versão quando há rede;
 *   - resto (outra origem, ex.: CDN e API do Supabase, e métodos != GET):
 *     direto pra rede, sem cache — dado de conta nunca fica no SW.
 */
"use strict";

const CACHE_NAME = "ritmo-v6";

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
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))
    );
    await self.clients.claim();
    /* Aba aberta com JS da versão anterior: quem recarrega uma vez é
       o main.js novo ao ouvir controllerchange (client.navigate aqui
       no activate congela a página em Chromium real — testado). */
  })());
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

  // Network-first pros assets do domínio: com rede, JS/CSS sempre da
  // versão publicada (coerentes com o HTML); sem rede, cache offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })
        .then((cached) => cached || Response.error()))
  );
});
