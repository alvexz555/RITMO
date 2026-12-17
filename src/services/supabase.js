/* RITMO · Supabase: conta, login (e-mail/Google) e sync na nuvem.
   Movido do monolito SEM alterar a lógica de auth/sync — só imports e
   chamadas cruzadas via runtime (save/renderAll/toast/go). */
import { $ } from '../utils/index.js';
import { state, setState, runtime } from '../core/context.js';
import { initialState } from '../storage/state.js';

const STORAGE_KEY = "ritmo_ggfit_single_v1";

/* =========================================================
   CONTA E LOGIN · FASE 1 · SUPABASE
   ---------------------------------------------------------
   PARA ATIVAR O LOGIN NA NUVEM:
   1. Crie um projeto em https://supabase.com
   2. Rode o arquivo supabase-schema.sql no SQL Editor
   3. Cole aqui a URL do projeto e a chave "anon public"
   Enquanto os valores abaixo forem os placeholders, o app
   continua funcionando em modo local (localStorage), sem
   bloquear o uso — o login só passa a exigir sessão depois
   que o Supabase estiver configurado.
========================================================= */
const SUPABASE_URL = "https://prmvvglgwwzhpokwlzef.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_sXPvN-_tTmHuMA5Eb8iMWQ_FcO641rl";
const supabaseConfigured = SUPABASE_URL && SUPABASE_URL !== "YOUR_SUPABASE_URL"
  && SUPABASE_ANON_KEY && SUPABASE_ANON_KEY !== "YOUR_SUPABASE_ANON_KEY";

let supabaseClient = null;
let currentUser = null;
let cloudSaveTimer = null;
let authMode = "login";
let recoveryMode = false;
let cloudSyncReadyForUser = null;
let cloudLoadPromise = null;
let cloudLoadUserId = null;
const CLOUD_OWNER_KEY = "ritmo_cloud_owner_v1";
const LOCAL_UPDATED_KEY = "ritmo_local_updated_at_v1";
const PENDING_AUTH_KEY = "ritmo_pending_auth_v1";
// Capturado antes de qualquer runtime.save() da inicialização: é este carimbo
// que diz se o progresso local já era mais novo que o da nuvem.
const INITIAL_LOCAL_UPDATED_AT = localStorage.getItem(LOCAL_UPDATED_KEY);

function authRedirectUrl(){
  return window.location.origin + window.location.pathname;
}
function googleIdentity(user){
  return !!user && Array.isArray(user.identities)
    && user.identities.some(identity => identity.provider === "google");
}
function setPendingAuth(type){
  try{
    sessionStorage.setItem(PENDING_AUTH_KEY, JSON.stringify({
      type, userId: currentUser ? currentUser.id : null, at: Date.now()
    }));
  }catch(e){}
}
function takePendingAuth(){
  try{
    const raw = sessionStorage.getItem(PENDING_AUTH_KEY);
    sessionStorage.removeItem(PENDING_AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  }catch(e){ return null; }
}
function backupLocalState(reason){
  try{
    const key = "ritmo_local_backup_" + reason + "_" + Date.now();
    localStorage.setItem(key, JSON.stringify({
      saved_at: new Date().toISOString(),
      owner: localStorage.getItem(CLOUD_OWNER_KEY),
      state
    }));
    return key;
  }catch(e){
    console.error("RITMO: não foi possível guardar backup local:", e);
    return null;
  }
}
function backupCloudState(userId, cloudRow){
  try{
    const key = "ritmo_cloud_backup_" + userId + "_" + Date.now();
    localStorage.setItem(key, JSON.stringify({
      saved_at: new Date().toISOString(),
      cloud_updated_at: cloudRow.updated_at || null,
      data: cloudRow.data
    }));
    return key;
  }catch(e){
    console.error("RITMO: não foi possível guardar backup da nuvem:", e);
    return null;
  }
}

function initSupabase(){
  if(!supabaseConfigured){
    console.info("RITMO: Supabase não configurado — modo local ativo.");
    return null;
  }
  if(!window.supabase){
    console.error("RITMO: biblioteca do Supabase não carregou (CDN).");
    return null;
  }
  supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: true,
      persistSession: true,
      autoRefreshToken: true
    }
  });
  return supabaseClient;
}

function authMessage(text, type){
  const el = $("authMessage");
  if(!el) return;
  el.textContent = text;
  el.className = "auth-message show " + (type || "error");
}

/* Os erros do Supabase vêm em inglês — traduz os mais comuns para
   pt-BR. Erros desconhecidos ganham uma mensagem genérica em pt-BR
   e o detalhe original vai para o console. */
function translateAuthError(error){
  if(!error) return "Não foi possível completar. Tente novamente.";
  const code = String((error.code || "")).toLowerCase();
  const msg = String((error.message || "")).toLowerCase();
  const raw = code + " " + msg;
  if(raw.includes("email_not_confirmed") || raw.includes("email not confirmed"))
    return "E-mail não confirmado. Abra sua caixa de entrada e clique no link de confirmação.";
  if(raw.includes("invalid_credentials") || raw.includes("invalid login credentials"))
    return "E-mail ou senha incorretos.";
  if(raw.includes("user_already_exists") || raw.includes("user already registered") || raw.includes("already registered"))
    return "Este e-mail já tem uma conta. Tente entrar com e-mail e senha.";
  if(raw.includes("identity_already_exists") || raw.includes("identity already exists"))
    return "Este e-mail já está cadastrado com outro login. Entre com e-mail e senha e vincule o Google na página Personagem.";
  if(raw.includes("identity_not_found"))
    return "Conta Google não vinculada. Entre com e-mail e senha e vincule o Google na página Personagem.";
  if(raw.includes("weak_password") || raw.includes("at least 6 characters") || raw.includes("password should be"))
    return "A senha precisa ter no mínimo 6 caracteres.";
  if(raw.includes("same_password") || raw.includes("should be different"))
    return "A nova senha precisa ser diferente da atual.";
  if(raw.includes("otp_expired") || raw.includes("expired") || raw.includes("invalid or has expired"))
    return "O link expirou ou já foi usado. Peça um novo e-mail.";
  if(raw.includes("access_denied") || raw.includes("cancelled") || raw.includes("canceled"))
    return "Login cancelado. Tente novamente.";
  if(raw.includes("provider is not enabled") || raw.includes("unsupported provider"))
    return "Login com Google ainda não ativado no Supabase. Ative o provedor Google e tente de novo.";
  if(raw.includes("email address") && raw.includes("invalid"))
    return "Confira o e-mail digitado.";
  if(raw.includes("too many requests") || raw.includes("rate limit"))
    return "Muitas tentativas. Espere alguns minutos e tente de novo.";
  if(raw.includes("user not found"))
    return "Não encontramos uma conta com esse e-mail.";
  if(raw.includes("unable to exchange external code") || raw.includes("exchange external code")){
    return "O Google não aceitou a troca de código. Confira o Client Secret no Supabase (Authentication → Providers → Google). (Erro: unexpected_failure — unable to exchange external code)";
  }
  console.warn("RITMO: erro de auth sem tradução:", error);
  const rawDetail = [error.code, error.message].filter(Boolean).join(" — ").trim().slice(0, 200);
  return rawDetail
    ? "Não foi possível completar. Tente novamente. (Erro: " + rawDetail + ")"
    : "Não foi possível completar. Tente novamente.";
}

/* Lê erros que voltam na URL depois do Google / e-mail (ex.:
   #error=...&error_code=identity_already_exists). A biblioteca
   do Supabase limpa o endereço depois de processar, então isso
   precisa ser lido ANTES de qualquer await. */
function readAuthUrlError(){
  try{
    const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const fromQuery = new URLSearchParams(window.location.search);
    const err = fromHash.get("error") || fromQuery.get("error");
    if(!err) return null;
    const decode = value => {
      let decoded = String(value || "").replace(/\+/g, " ");
      try{ decoded = decodeURIComponent(decoded); }catch(e){}
      return decoded;
    };
    return {
      code: decode(fromHash.get("error_code") || fromQuery.get("error_code") || err),
      message: decode(fromHash.get("error_description") || fromQuery.get("error_description") || err)
    };
  }catch(e){ return null; }
}

function setAuthMode(mode){
  authMode = mode;
  $("authModeLogin").classList.toggle("active", mode === "login");
  $("authModeSignup").classList.toggle("active", mode === "signup");
  $("authNameField").classList.toggle("hidden", mode !== "signup");
  $("authTitle").textContent = mode === "signup" ? "Criar sua conta" : "Entrar na sua conta";
  $("authSubtitle").textContent = mode === "signup"
    ? "Crie sua conta e leve sua jornada para qualquer dispositivo."
    : "Sua jornada continua de onde parou, em qualquer dispositivo.";
  $("authSubmit").textContent = mode === "signup" ? "Criar conta" : "Entrar";
  $("authPassword").setAttribute("autocomplete", mode === "signup" ? "new-password" : "current-password");
}

function showAuthScreen(show){
  const screen = $("authScreen");
  if(screen) screen.classList.toggle("hidden", !show);
  const root = $("appRoot");
  if(root) root.style.display = show ? "none" : "";
  const bottomNav = document.querySelector(".bottom-nav");
  if(bottomNav) bottomNav.style.display = show ? "none" : "";
}

function updateAccountUI(){
  const email = currentUser ? currentUser.email : null;
  const displayName = currentUser
    ? (currentUser.user_metadata && currentUser.user_metadata.display_name) || state.profile.name || "Jogador"
    : "—";
  $("accountEmail").textContent = email || "—";
  $("accountName").textContent = displayName;
  $("accountStatus").textContent = !supabaseConfigured
    ? "Sem login na nuvem"
    : (currentUser ? "Conectado · sincronizando na nuvem" : "Sem sessão");
  $("accountNote").textContent = !supabaseConfigured
    ? "Login na nuvem ainda não configurado. Seus dados estão salvos apenas neste dispositivo."
    : (currentUser
      ? "Sua conta está ativa. Seus dados são salvos na nuvem e também neste dispositivo."
      : "Seus dados estão salvos apenas neste dispositivo. Faça login para sincronizar sua jornada na nuvem.");
  $("accountLoginButton").classList.toggle("hidden", !!currentUser);
  $("accountLogoutButton").classList.toggle("hidden", !currentUser);
  const linkButton = $("accountLinkGoogleButton");
  const linked = googleIdentity(currentUser);
  linkButton.classList.toggle("hidden", !currentUser);
  linkButton.disabled = linked;
  linkButton.textContent = linked ? "Google vinculado" : "Vincular conta Google";
  $("accountLinkNote").classList.toggle("hidden", !currentUser);
  $("accountLinkNote").textContent = linked
    ? "O Google já está vinculado a esta conta. Você pode entrar com ele sem criar outra conta."
    : "Vincular o Google permite entrar com ele depois, usando esta mesma conta e o mesmo progresso.";
  $("sidebarAccount").textContent = !supabaseConfigured
    ? "Modo local · sem login na nuvem"
    : (currentUser ? "Conta: " + email : "Sem sessão · modo local");
  $("authOfflineNote").classList.toggle("hidden", supabaseConfigured);
}

/* Sincronização da nuvem: o localStorage continua sendo a fonte
   local imediata; a nuvem espelha o mesmo estado (tabela user_data).
   O envio é adiado (debounce) para não disparar a cada salvamento. */
function queueCloudSave(){
  if(!supabaseClient || !currentUser) return;
  // Nunca enviar antes de decidir, com segurança, qual estado pertence
  // a esta conta. Isso evita sobrescrever a nuvem durante o retorno
  // do Google ou ao trocar de conta no mesmo aparelho.
  if(cloudSyncReadyForUser !== currentUser.id) return;
  clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(syncStateToCloud, 2000);
}

async function syncStateToCloud(){
  if(!supabaseClient || !currentUser) return;
  if(cloudSyncReadyForUser !== currentUser.id) return;
  const userId = currentUser.id;
  const snapshot = structuredClone(state);
  try{
    const { error } = await supabaseClient
      .from("user_data")
      .upsert({ user_id: userId, data: snapshot, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if(error){
      console.error("RITMO: falha ao sincronizar na nuvem:", error.message);
      runtime.toast("Não foi possível sincronizar agora. Seu progresso continua salvo neste aparelho.");
    } else if(currentUser && currentUser.id === userId){
      localStorage.setItem(CLOUD_OWNER_KEY, userId);
      localStorage.setItem(LOCAL_UPDATED_KEY, new Date().toISOString());
    }
  }catch(error){
    console.error("RITMO: falha ao sincronizar na nuvem:", error);
    runtime.toast("Não foi possível sincronizar agora. Seu progresso continua salvo neste aparelho.");
  }
}

function localStateIsFresh(){
  const base = initialState();
  return state.xp === 0 && state.coins === 0 && state.hp === 100
    && state.history.length === 0 && state.reviews.length === 0
    && state.workouts.length === 0 && state.events.length === 0
    && JSON.stringify(state.missions.map(m => m.title)) === JSON.stringify(base.missions.map(m => m.title));
}

async function loadStateFromCloud(){
  if(!supabaseClient || !currentUser) return;
  const userId = currentUser.id;
  if(cloudLoadPromise && cloudLoadUserId === userId) return cloudLoadPromise;
  cloudLoadUserId = userId;
  cloudLoadPromise = (async () => {
    try{
      const { data, error } = await supabaseClient
        .from("user_data")
        .select("data, updated_at")
        .eq("user_id", userId)
        .maybeSingle();
      if(error){
        console.error("RITMO: falha ao carregar dados da nuvem:", error.message);
        runtime.toast("Não foi possível carregar a nuvem agora. Nada foi apagado neste aparelho.");
        return;
      }
      if(!currentUser || currentUser.id !== userId) return;

      const owner = localStorage.getItem(CLOUD_OWNER_KEY);
      const localUpdatedAt = Date.parse(INITIAL_LOCAL_UPDATED_AT || "");
      const hasCloud = !!(data && data.data && Array.isArray(data.data.missions));

      if(hasCloud){
        const cloudUpdatedAt = Date.parse(data.updated_at || "");
        const localIsNewer = owner === userId && Number.isFinite(localUpdatedAt)
          && Number.isFinite(cloudUpdatedAt) && localUpdatedAt > cloudUpdatedAt;
        if(localIsNewer){
          backupCloudState(userId, data);
          cloudSyncReadyForUser = userId;
          await syncStateToCloud();
        } else if(localStateIsFresh() || owner === userId || owner){
          // Conta conhecida, aparelho zerado ou troca de conta: a nuvem
          // desta conta prevalece, mas qualquer progresso local anterior
          // fica guardado em backup local antes da troca.
          if(!localStateIsFresh()) backupLocalState(owner && owner !== userId ? "outra-conta" : "antes-da-nuvem");
          setState(loadStateFromCloudData(data.data));
          localStorage.setItem(CLOUD_OWNER_KEY, userId);
          localStorage.setItem(LOCAL_UPDATED_KEY, data.updated_at || new Date().toISOString());
          cloudSyncReadyForUser = userId;
          runtime.syncDay && runtime.syncDay(); runtime.save(); runtime.renderAll();
          runtime.toast("Progresso sincronizado da nuvem.");
        } else {
          // Progresso local sem dono conhecido + progresso já existente
          // na conta: não sobrescrever nenhum dos dois silenciosamente.
          // O local fica em backup e a conta abre com os dados dela.
          backupLocalState("conflito-sem-dono");
          setState(loadStateFromCloudData(data.data));
          localStorage.setItem(CLOUD_OWNER_KEY, userId);
          localStorage.setItem(LOCAL_UPDATED_KEY, data.updated_at || new Date().toISOString());
          cloudSyncReadyForUser = userId;
          runtime.syncDay && runtime.syncDay(); runtime.save(); runtime.renderAll();
          runtime.toast("Progresso da conta carregado. O progresso deste aparelho foi guardado em backup local.");
        }
      } else {
        if(owner && owner !== userId && !localStateIsFresh()){
          // Conta nova em aparelho usado por outra conta: preservar o
          // progresso anterior em backup e começar esta conta zerada,
          // sem transferir dados entre usuários.
          backupLocalState("outra-conta");
          setState(initialState());
          runtime.syncDay && runtime.syncDay(); runtime.renderAll();
        }
        localStorage.setItem(CLOUD_OWNER_KEY, userId);
        cloudSyncReadyForUser = userId;
        runtime.save();
        await syncStateToCloud();
      }
    }catch(error){
      console.error("RITMO: falha ao carregar dados da nuvem:", error);
      runtime.toast("Não foi possível carregar a nuvem agora. Nada foi apagado neste aparelho.");
    } finally {
      if(cloudLoadUserId === userId){
        cloudLoadPromise = null;
        cloudLoadUserId = null;
      }
    }
  })();
  return cloudLoadPromise;
}

function loadStateFromCloudData(saved){
  const base = initialState();
  return {
    ...base, ...saved,
    profile: { ...base.profile, ...(saved.profile || {}) },
    day: { ...base.day, ...(saved.day || {}) },
    boss: { ...base.boss, ...(saved.boss || {}) },
    missions: Array.isArray(saved.missions) ? saved.missions : base.missions,
    workouts: Array.isArray(saved.workouts) ? saved.workouts : [],
    events: Array.isArray(saved.events) ? saved.events : [],
    transactions: Array.isArray(saved.transactions) ? saved.transactions : [],
    rewards: Array.isArray(saved.rewards) ? saved.rewards : base.rewards,
    purchases: Array.isArray(saved.purchases) ? saved.purchases : [],
    reviews: Array.isArray(saved.reviews) ? saved.reviews : [],
    history: Array.isArray(saved.history) ? saved.history : [],
    chat: Array.isArray(saved.chat) ? saved.chat : [],
    achievements: Array.isArray(saved.achievements) ? saved.achievements : []
  };
}

async function handleAuthSubmit(event){
  event.preventDefault();
  if(!supabaseClient){
    authMessage("Login na nuvem ainda não configurado. Preencha SUPABASE_URL e SUPABASE_ANON_KEY no código (veja o README).", "error");
    return;
  }
  const email = $("authEmail").value.trim();
  const password = $("authPassword").value;
  const displayName = $("authName").value.trim();
  const button = $("authSubmit");
  button.disabled = true;
  try{
    if(authMode === "signup"){
      if(password.length < 6) throw new Error("A senha precisa ter no mínimo 6 caracteres.");
      const { error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: authRedirectUrl(),
          data: { display_name: displayName || email.split("@")[0] }
        }
      });
      if(error) throw error;
      authMessage("Conta criada! Verifique seu e-mail para confirmar e depois entre com sua senha.", "success");
      setAuthMode("login");
    } else {
      const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if(error) throw error;
      // A sessão é aplicada pelo listener onAuthStateChange.
    }
  }catch(error){
    authMessage("Não foi possível completar: " + translateAuthError(error), "error");
  }finally{
    button.disabled = false;
  }
}

async function handleRecoverySubmit(event){
  event.preventDefault();
  if(!supabaseClient){
    authMessage("Login na nuvem ainda não configurado.", "error");
    return;
  }
  const p1 = $("authNewPassword").value;
  const p2 = $("authNewPasswordConfirm").value;
  if(p1.length < 6){
    authMessage("A senha precisa ter no mínimo 6 caracteres.", "error");
    return;
  }
  if(p1 !== p2){
    authMessage("As senhas não são iguais. Digite a nova senha de novo.", "error");
    return;
  }
  const button = $("authRecoverySubmit");
  button.disabled = true;
  try{
    const { error } = await supabaseClient.auth.updateUser({ password: p1 });
    if(error) throw error;
    authMessage("Senha alterada! Entre com sua nova senha.", "success");
    exitRecoveryMode();
  }catch(error){
    authMessage("Não foi possível alterar a senha: " + translateAuthError(error), "error");
  }finally{
    button.disabled = false;
  }
}

function enterRecoveryMode(){
  recoveryMode = true;
  showAuthScreen(true);
  $("authTitle").textContent = "Definir nova senha";
  $("authSubtitle").textContent = "Digite sua nova senha para recuperar o acesso.";
  $("authForm").classList.add("hidden");
  document.querySelector(".auth-toggle").classList.add("hidden");
  document.querySelector(".auth-divider").classList.add("hidden");
  $("authGoogle").classList.add("hidden");
  $("authForgot").classList.add("hidden");
  $("authRecoveryForm").classList.remove("hidden");
  $("authRecoveryBack").classList.remove("hidden");
}

function exitRecoveryMode(){
  recoveryMode = false;
  $("authForm").classList.remove("hidden");
  document.querySelector(".auth-toggle").classList.remove("hidden");
  document.querySelector(".auth-divider").classList.remove("hidden");
  $("authGoogle").classList.remove("hidden");
  $("authForgot").classList.remove("hidden");
  $("authRecoveryForm").classList.add("hidden");
  $("authRecoveryBack").classList.add("hidden");
  setAuthMode("login");
}

async function handleForgotPassword(){
  if(!supabaseClient){
    authMessage("Login na nuvem ainda não configurado. Preencha SUPABASE_URL e SUPABASE_ANON_KEY no código (veja o README).", "error");
    return;
  }
  const email = $("authEmail").value.trim();
  if(!email){
    authMessage("Digite seu e-mail no campo acima para receber o link de redefinição.", "error");
    return;
  }
  const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
    redirectTo: authRedirectUrl()
  });
  if(error){
    authMessage("Não foi possível enviar o e-mail: " + translateAuthError(error), "error");
  } else {
    authMessage("E-mail de redefinição enviado para " + email + ". Verifique sua caixa de entrada.", "success");
  }
}

async function handleGoogleLogin(){
  if(!supabaseConfigured || !supabaseClient){
    authMessage("Login com Google ainda não configurado. Ative o provedor Google no Supabase primeiro.", "error");
    return;
  }
  const button = $("authGoogle");
  button.disabled = true;
  setPendingAuth("login");
  const { error } = await supabaseClient.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: authRedirectUrl(),
      queryParams: { prompt: "select_account" }
    }
  });
  if(error){
    takePendingAuth();
    button.disabled = false;
    authMessage("Não foi possível abrir o login com Google: " + translateAuthError(error), "error");
  }
}

async function handleLinkGoogle(){
  if(!supabaseClient || !currentUser){
    runtime.toast("Entre com e-mail e senha primeiro para vincular o Google.");
    return;
  }
  if(googleIdentity(currentUser)){
    runtime.toast("O Google já está vinculado a esta conta.");
    updateAccountUI();
    return;
  }
  const button = $("accountLinkGoogleButton");
  button.disabled = true;
  try{
    // Confirma a sessão atual antes de vincular: linkIdentity precisa
    // do usuário já logado e nunca deve virar um login/conta nova.
    const { data, error: sessionError } = await supabaseClient.auth.getSession();
    if(sessionError) throw sessionError;
    if(!data.session || data.session.user.id !== currentUser.id){
      throw new Error("Sua sessão expirou. Entre novamente com e-mail e senha para vincular o Google.");
    }
    currentUser = data.session.user;
    if(googleIdentity(currentUser)){
      updateAccountUI();
      runtime.toast("O Google já está vinculado a esta conta.");
      return;
    }
    setPendingAuth("link");
    const { error } = await supabaseClient.auth.linkIdentity({
      provider: "google",
      options: {
        redirectTo: authRedirectUrl(),
        queryParams: { prompt: "select_account" }
      }
    });
    if(error) throw error;
  }catch(error){
    takePendingAuth();
    button.disabled = false;
    const message = "Não foi possível vincular o Google: " + translateAuthError(error);
    // Erro de vinculação não esconde o app nem derruba a sessão atual.
    runtime.toast(message);
    $("accountLinkNote").textContent = message + " Seu progresso continua nesta conta.";
  }
}

async function handleLogout(){
  clearTimeout(cloudSaveTimer);
  cloudSyncReadyForUser = null;
  if(supabaseClient){
    await supabaseClient.auth.signOut();
  }
  currentUser = null;
  updateAccountUI();
  showAuthScreen(true);
  runtime.toast("Você saiu da conta. Seus dados continuam neste dispositivo.");
}

function setupAuthUI(){
  setAuthMode("login");
  $("authModeLogin").addEventListener("click", () => setAuthMode("login"));
  $("authModeSignup").addEventListener("click", () => setAuthMode("signup"));
  $("authForm").addEventListener("submit", handleAuthSubmit);
  $("authRecoveryForm").addEventListener("submit", handleRecoverySubmit);
  $("authRecoveryBack").addEventListener("click", exitRecoveryMode);
  $("authGoogle").addEventListener("click", handleGoogleLogin);
  $("authForgot").addEventListener("click", handleForgotPassword);
  $("accountLoginButton").addEventListener("click", () => { showAuthScreen(true); runtime.go("home"); });
  $("accountLogoutButton").addEventListener("click", handleLogout);
  $("accountLinkGoogleButton").addEventListener("click", handleLinkGoogle);
  if(supabaseClient){
    supabaseClient.auth.onAuthStateChange((event, session) => {
      currentUser = session ? session.user : null;
      if(!currentUser) cloudSyncReadyForUser = null;
      updateAccountUI();
      if(event === "PASSWORD_RECOVERY"){
        enterRecoveryMode();
        return;
      }
      if(currentUser){
        if(recoveryMode){ enterRecoveryMode(); return; }
        showAuthScreen(false);
        // Não aguardar chamadas do Supabase dentro do callback de auth;
        // isso pode travar a inicialização da sessão em alguns navegadores.
        setTimeout(async () => {
          if(!currentUser) return;
          await loadStateFromCloud();
          updateAccountUI();
          runtime.renderAll();
        }, 0);
      }
    });
  }
}

async function bootAuth(){
  /* Ler ANTES de qualquer await: a biblioteca do Supabase limpa o
     endereço ao processar o retorno do Google / e-mail. */
  const urlError = readAuthUrlError();
  const pendingAuth = takePendingAuth();
  let urlIsRecovery = false;
  try{
    urlIsRecovery = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("type") === "recovery";
  }catch(e){}
  try{ initSupabase(); }catch(e){ console.error("RITMO: initSupabase falhou:", e); }
  try{ setupAuthUI(); }catch(e){ console.error("RITMO: setupAuthUI falhou:", e); }
  try{ updateAccountUI(); }catch(e){ console.error("RITMO: updateAccountUI falhou:", e); }
  if(!supabaseConfigured){
    showAuthScreen(false);
    return;
  }
  try{
    // Com flowType PKCE + detectSessionInUrl, o supabase-js troca o
    // ?code=... pela sessão uma única vez durante a inicialização.
    // Não chamar exchangeCodeForSession de novo aqui: código e
    // verificador são de uso único e a troca duplicada pode falhar.
    const { data, error } = await supabaseClient.auth.getSession();
    if(error) throw error;
    currentUser = data && data.session ? data.session.user : null;

    if(currentUser){
      // Atualiza identidades para confirmar vínculo Google sem criar
      // outra conta e sem tocar nos dados.
      const { data: userData } = await supabaseClient.auth.getUser();
      if(userData && userData.user && userData.user.id === currentUser.id){
        currentUser = userData.user;
      }
    }
    updateAccountUI();

    if(currentUser){
      if(urlIsRecovery || recoveryMode){
        enterRecoveryMode();
      } else {
        showAuthScreen(false);
        await loadStateFromCloud();
        updateAccountUI();
        runtime.renderAll();
        if(urlError){
          const message = translateAuthError(urlError);
          runtime.toast(message);
          $("accountLinkNote").textContent = message + " Seu progresso continua nesta conta.";
        } else if(pendingAuth && pendingAuth.type === "link"){
          if(pendingAuth.userId && pendingAuth.userId !== currentUser.id){
            runtime.toast("A vinculação retornou para outra conta. Nenhum dado foi transferido.");
          } else if(googleIdentity(currentUser)){
            runtime.toast("Google vinculado a esta conta. Seu progresso foi preservado.");
          } else {
            runtime.toast("O retorno do Google foi recebido, mas o vínculo ainda não aparece. Atualize a página para conferir.");
          }
        } else if(pendingAuth && pendingAuth.type === "login"){
          runtime.toast("Login com Google concluído.");
        }
      }
    } else {
      showAuthScreen(true);
      if(urlError) authMessage(translateAuthError(urlError), "error");
    }
    if(urlError || window.location.search.includes("code=")){
      window.history.replaceState({}, "", window.location.pathname);
    }
  }catch(error){
    console.error("RITMO: falha ao verificar sessão:", error);
    showAuthScreen(true);
    authMessage(urlError ? translateAuthError(urlError) : translateAuthError(error), "error");
  }
}

export { STORAGE_KEY, LOCAL_UPDATED_KEY, CLOUD_OWNER_KEY, supabaseConfigured,
  queueCloudSave, syncStateToCloud, bootAuth, handleLogout, setupAuthUI,
  showAuthScreen };
export function getCurrentUser(){ return currentUser; }
