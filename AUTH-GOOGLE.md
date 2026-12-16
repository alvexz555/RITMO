# RITMO — Login e vinculação com Google

Auditoria e correções de autenticação realizadas em 2026-12-16.

## O que foi corrigido no código

- Cliente Supabase inicializado explicitamente com PKCE,
  `detectSessionInUrl`, sessão persistente e renovação automática.
- Removida a troca manual duplicada de `exchangeCodeForSession` no retorno
  do Google. O código PKCE e o verificador são de uso único; o
  `supabase-js` faz essa troca uma única vez na inicialização.
- `signInWithOAuth` e `linkIdentity` usam o mesmo retorno exato do app
  (`origin + pathname`) e `prompt=select_account`, para a pessoa escolher
  conscientemente a conta Google.
- Antes de vincular, o app confirma que a sessão atual continua válida e
  pertence ao mesmo usuário. Vincular nunca é tratado como login novo.
- Se o Google já estiver vinculado, a interface mostra
  **Google vinculado** e desabilita o botão.
- Erro ao vincular não esconde mais o aplicativo, não derruba a sessão e
  aparece em mensagem visível na área Conta.
- Erros retornados na URL após o Google são mostrados mesmo quando já
  existe sessão.
- A sincronização só envia dados depois de identificar com segurança a
  qual conta pertence o progresso local.
- Troca de conta no mesmo aparelho não transfere progresso entre usuários.
- Em conflito entre progresso local e nuvem, o lado substituído é guardado
  antes em backup no `localStorage` (`ritmo_local_backup_*` ou
  `ritmo_cloud_backup_*`).
- Cadastro por e-mail e recuperação de senha retornam para a URL exata
  do RITMO.

Nenhuma regra de economia foi alterada: XP, Microcoins, missões,
conquistas, histórico e progresso continuam no mesmo estado.

## Bloqueio externo encontrado em 2026-12-16

Ao clicar em **Continuar com Google** no site publicado, o navegador foi
para o endpoint de autorização do projeto Supabase, mas não chegou à tela
de contas do Google. O retorno foi:

- **Error code 526**
- **Invalid SSL certificate**

Isso acontece antes da autenticação com o Google e não é corrigido pelo
código do RITMO. Também não foi possível confirmar a configuração atual
pela Management API porque o token administrativo salvo retornou
`Invalid access token`.

## Configuração manual que precisa ser conferida

### Supabase

Projeto: `prmvvglgwwzhpokwlzef`

1. Confirmar que o projeto está ativo, não pausado, e sem erro de
   infraestrutura/SSL. Se estiver pausado, restaurar e aguardar ficar
   saudável.
2. **Authentication → Providers → Google**
   - Google ativado.
   - Client ID do cliente OAuth Web do Google Cloud.
   - Client Secret copiado novamente do mesmo cliente OAuth e salvo.
     Um secret incorreto quebra login e vinculação juntos na troca do
     código com o Google.
3. **Authentication → Providers / Settings**
   - **Allow manual linking** ativado. Ele foi ativado em 2026-12-06, mas
     deve ser reconfirmado porque a configuração atual não pôde ser lida.
4. **Authentication → URL Configuration**
   - Site URL: `https://alvexz555.github.io/RITMO/`
   - Redirect URLs, no mínimo:
     - `https://alvexz555.github.io/RITMO/`
     - URL local de teste, se for usada, por exemplo
       `http://127.0.0.1:8896/`

### Google Cloud

No cliente OAuth do tipo **Web application**:

- Authorized JavaScript origin:
  `https://alvexz555.github.io`
- Authorized redirect URI:
  `https://prmvvglgwwzhpokwlzef.supabase.co/auth/v1/callback`
- Se a tela de consentimento estiver em modo de teste, o e-mail usado no
  teste precisa estar na lista de usuários de teste.

Não colar Client Secret, service role ou token administrativo no chat,
no repositório ou em arquivos do projeto.

## Teste de aceitação depois da configuração externa

1. Entrar com e-mail e senha na conta existente.
2. Anotar XP, Microcoins, missões, conquistas e histórico.
3. Abrir **Personagem → Conta → Vincular conta Google**.
4. Escolher a conta Google desejada.
5. Confirmar que o RITMO volta para a mesma conta, mostra
   **Google vinculado** e mantém exatamente o mesmo progresso.
6. Sair da conta.
7. Entrar por **Continuar com Google** com a mesma conta Google.
8. Confirmar novamente o mesmo usuário e o mesmo progresso, sem conta
   duplicada e sem perda de dados.

Enquanto o endpoint do Supabase responder 526, os passos 3–8 não podem
ser concluídos de verdade, mesmo com o código corrigido.
